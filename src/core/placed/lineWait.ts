import type { LoadDemand, LoadRun } from "@shared/load";
import type { ComputerResourcesView } from "@shared/resources";
import type { TypedWake } from "../orchestrator/wakes";
import { pressureBlocksAdmission, resourceCapacity } from "./resourceCapacity";

export const LINE_WAIT_BOUND_MS = 30 * 60_000;
const ONCE_PREFIX = "line-wait:";

type Computer = { computerId: string | null; label: string };
type TaskRun = LoadRun & { key: string; taskState: "open" | "finished" | "unknown" };
export type LineWaitFacts = Computer & {
  kind: "line-wait";
  run: TaskRun & { ageMs: number };
  running: TaskRun[];
  destinations: (Computer & { room: LoadDemand })[];
  moveDestinations?: Computer[];
};

/** One notice per waiting hold, regardless of how often the resource feed rereads it. */
export class LineWait {
  private readonly told: Set<string>;
  private readonly pending = new Set<string>();

  constructor(
    private readonly options: {
      task: (taskId: string) => Pick<TaskRun, "key" | "taskState"> | undefined;
      takesWork: (computerId: string) => boolean;
      moveDestinations: (taskId: string, computers: Computer[]) => Promise<Computer[]>;
      notify: (wake: TypedWake) => unknown;
      heard: (prefix: string) => string[];
    },
  ) {
    this.told = new Set(options.heard(ONCE_PREFIX));
  }

  observe(view: ComputerResourcesView): void {
    const ready = view.computers.flatMap(({ computerId, label, load, reading }) => {
      if (load?.status !== "fresh" || load.runs.length > 0) return [];
      if (computerId !== null && !this.options.takesWork(computerId)) return [];
      if (reading.status !== "fresh" || pressureBlocksAdmission(reading.observation.memory))
        return [];
      const room = resourceCapacity(reading);
      return room ? [{ computerId, label, room }] : [];
    });
    const keyed = (run: LoadRun): TaskRun => ({
      ...run,
      ...(this.options.task(run.taskId) ?? { key: run.taskId, taskState: "unknown" }),
    });
    for (const { computerId, label, load } of view.computers) {
      if (load?.status !== "fresh") continue;
      let running: TaskRun[] | undefined;
      for (const run of load.runs) {
        const { ageMs } = run;
        if (run.state !== "waiting" || ageMs === undefined || ageMs < LINE_WAIT_BOUND_MS) continue;
        const once = `${ONCE_PREFIX}${computerId ?? "home"}:${run.id}`;
        if (this.told.has(once) || this.pending.has(once)) continue;
        running ??= load.runs.filter((other) => other.state === "running").map(keyed);
        const destinations = ready.filter(
          (other) =>
            other.computerId !== computerId &&
            other.room.cpu >= run.demand.cpu &&
            other.room.memoryBytes >= run.demand.memoryBytes,
        );
        this.queue(once, {
          kind: "line-wait",
          computerId,
          label,
          run: { ...keyed(run), ageMs },
          running,
          destinations,
        });
      }
    }
  }

  private queue(once: string, facts: LineWaitFacts): void {
    const notify = (moveDestinations: Computer[]) => {
      this.pending.delete(once);
      this.told.add(once);
      this.options.notify({ facts: { ...facts, moveDestinations }, once });
    };
    if (facts.destinations.length === 0) {
      notify([]);
      return;
    }
    this.pending.add(once);
    void this.options
      .moveDestinations(facts.run.taskId, facts.destinations)
      .then(notify, () => notify([]));
  }
}
