import type { FmEvent } from "@shared/events";
import { said, saidLine } from "@shared/i18n/said";
import { type ComputerResourcesView, FSEVENTSD_NOTICE_BYTES } from "@shared/resources";
import type { TypedWake } from "../orchestrator/wakes";
import type { InboxStore } from "../storage/inboxStore";
import type { LeftBehindHere } from "../tasks/leftBehind";
import type { TaskService } from "../tasks/taskService";
import type { ComputerResources } from "./computerResources";
import { type DiskComputerSample, DiskWarning } from "./diskWarning";
import { finishedTask, LineBlocked, leftBehindReader } from "./leftBehindNotices";
import { recordedPressureLeftovers, resolveClearedLeftovers } from "./pressureLeftovers";
import { ResourcePressure } from "./resourcePressure";
import type { WorkDevices } from "./workDevices";

/**
 * Resource notices share the home's feed, independently of work admission.
 */
export function attachComputerNotices(
  feed: {
    attachPressure: (
      observe: (view: ComputerResourcesView) => void,
      disk: (sample: DiskComputerSample) => void,
    ) => void;
    computerResourceFeed: { snapshot: () => ComputerResourcesView };
    computerResources: Pick<ComputerResources, "acknowledgeDisk">;
  },
  options: {
    tasks: Pick<TaskService, "get" | "resolve" | "leftoverNotes" | "resolveLeftoverNote">;
    here: Pick<LeftBehindHere, "list">;
    work: Pick<WorkDevices, "ask" | "inReach" | "takesCurrentWork">;
    /** Queues a first mate wake; answers null when nothing new was queued. */
    notify: (wake: TypedWake) => unknown;
    inbox: Pick<InboxStore, "wokenNames" | "recordOnce">;
    broadcast: (event: FmEvent) => void;
    observeDaemon?: (view: ComputerResourcesView) => void;
    onHomeMac?: (computerId: string) => boolean;
  },
): void {
  const { tasks, inbox } = options;
  const now = feed.computerResourceFeed.snapshot();
  const heard = (prefix: string) => inbox.wokenNames("", prefix);
  const finished = finishedTask((id) => tasks.get(id));
  const leftBehind = leftBehindReader({
    here: options.here,
    work: options.work,
    finished,
    resolve: (computerId, kept) => resolveClearedLeftovers(tasks, computerId, kept),
  });
  const resourcePressure = new ResourcePressure({
    taskKey: (id) => tasks.resolve(id)?.key ?? id,
    leftovers: (computerId) => recordedPressureLeftovers(tasks, computerId),
    leftBehind,
    notify: options.notify,
    heard,
    activity: (fact) =>
      options.broadcast({
        type: "firstmate_note",
        text: fact.text,
        ...(fact.pressure === "normal" ? {} : { tone: "warn" as const }),
      }),
  });
  const diskWarning = new DiskWarning({
    acknowledge: (id, receipt) => feed.computerResources.acknowledgeDisk(id, receipt),
    notify: options.notify,
    heard,
    remember: (name) => inbox.recordOnce("", name),
    openTask: (id) => {
      const task = tasks.get(id);
      return task?.status === "open" || task?.status === "active";
    },
    activity: ({ label, filling }) =>
      options.broadcast({
        type: "firstmate_note",
        ...saidLine(said(filling ? "feedDiskFilling" : "feedDiskLow", { computer: label })),
        tone: "warn",
      }),
  });
  const fseventsdPrefix = "fseventsd-high-footprint:";
  const heardDaemon = new Set(heard(fseventsdPrefix));
  const lineBlocked = new LineBlocked({ finished, leftBehind, notify: options.notify });
  const observe = (view: ComputerResourcesView): void => {
    const home = view.computers.find(({ computerId }) => computerId === null);
    const homeHasDaemon = home?.reading.status === "fresh" && home.reading.observation.fseventsd;
    const fallback = homeHasDaemon
      ? undefined
      : view.computers.find(
          ({ computerId, reading }) =>
            computerId !== null &&
            options.onHomeMac?.(computerId) &&
            reading.status === "fresh" &&
            reading.observation.fseventsd,
        );
    const computers = view.computers.filter(({ computerId }) =>
      computerId === null ? !fallback : !options.onHomeMac?.(computerId),
    );
    if (fallback)
      computers.push({ ...fallback, computerId: null, label: home?.label ?? fallback.label });
    options.observeDaemon?.({ computers });
    for (const { computerId, label, reading } of computers) {
      if (reading.status !== "fresh") continue;
      const {
        fseventsd: daemon,
        memory: { swapUsedBytes },
      } = reading.observation;
      if (!daemon || daemon.footprintBytes <= FSEVENTSD_NOTICE_BYTES) continue;
      const once = `${fseventsdPrefix}${computerId ?? "home"}:${daemon.pid}:${daemon.started}`;
      if (heardDaemon.has(once)) continue;
      options.notify({
        once,
        facts: { kind: "fseventsd-high-footprint", computerId, label, daemon, swapUsedBytes },
      });
      heardDaemon.add(once);
    }
    resourcePressure.observe(view);
    lineBlocked.observe(view);
    diskWarning.observe(view);
  };
  feed.attachPressure(observe, (sample) => diskWarning.observeDisks([sample], false));
  observe(now);
}
