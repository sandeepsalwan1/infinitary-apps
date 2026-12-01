import type { FmEvent } from "@shared/events";
import { said, saidLine } from "@shared/i18n/said";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import type { ComputerResourcesView } from "@shared/resources";
import type { TaskMoves } from "../orchestrator/taskMoves";
import type { TypedWake } from "../orchestrator/wakes";
import type { InboxStore } from "../storage/inboxStore";
import type { LeftBehindHere } from "../tasks/leftBehind";
import type { TaskService } from "../tasks/taskService";
import type { ComputerResources } from "./computerResources";
import { type DiskComputerSample, DiskWarning } from "./diskWarning";
import { finishedTask, LineBlocked, leftBehindReader } from "./leftBehindNotices";
import { LineWait } from "./lineWait";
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
    moves: Pick<TaskMoves, "readMoveOptions">;
    work: Pick<WorkDevices, "ask" | "inReach" | "takesCurrentWork">;
    /** Queues a first mate wake; answers null when nothing new was queued. */
    notify: (wake: TypedWake) => unknown;
    inbox: Pick<InboxStore, "wokenNames" | "recordOnce">;
    broadcast: (event: FmEvent) => void;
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
  const lineBlocked = new LineBlocked({ finished, leftBehind, notify: options.notify });
  const lineWait = new LineWait({
    task: (id) => {
      const task = tasks.get(id);
      return (
        task && {
          key: task.key || task.id,
          taskState: task.status === "done" || task.status === "dropped" ? "finished" : "open",
        }
      );
    },
    snapshot: () => feed.computerResourceFeed.snapshot(),
    takesWork: (id) => options.work.inReach(id) && options.work.takesCurrentWork(id),
    moveDestinations: async (taskId, computers) => {
      const idOf = (computerId: string | null) => computerId ?? RUNS_ON_THIS_MAC;
      const move = await options.moves.readMoveOptions(
        taskId,
        new Set(computers.map(({ computerId }) => idOf(computerId))),
      );
      if (!move.ok) return [];
      const eligible = new Set(
        move.destinations.filter(({ unavailable }) => !unavailable).map(({ id }) => id),
      );
      return computers.flatMap(({ computerId, label }) =>
        eligible.has(idOf(computerId)) ? [{ computerId, label }] : [],
      );
    },
    notify: options.notify,
    heard,
  });
  const observe = (view: ComputerResourcesView): void => {
    resourcePressure.observe(view);
    lineBlocked.observe(view);
    lineWait.observe(view);
    diskWarning.observe(view);
  };
  feed.attachPressure(observe, (sample) => diskWarning.observeDisks([sample], false));
  observe(now);
}
