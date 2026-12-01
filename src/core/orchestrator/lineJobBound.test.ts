import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { endTurn, fakeCrewTimersEachTest } from "../../../tests/helpers/crewHarness";
import { idleLadderHarness } from "../../../tests/helpers/idleLadderHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ComputerLoads } from "../placed/computerLoads";
import { LoadLine } from "../placed/loadLine";
import { processesFromPs } from "../placed/processResources";

fakeCrewTimersEachTest();

describe("the heavy-run job bound approved in INF-7916 part 2", () => {
  const { clock, hostClock, stopped } = idleLadderHarness();

  it("keeps an idle task moving only until its fresh line run has been in the line for two hours", async () => {
    const computer = { id: "work-computer", label: "Work computer" };
    // The process identity is a recorded Mac reading, as in loadLine.test.ts.
    const processes = processesFromPs("  119 1 119 0:01.46 6320 Tue Oct 27 11:03:36 2026") ?? [];
    const line = new LoadLine({
      stateFile: join(scratchDir("line-job-bound-"), "holds.json"),
      now: hostClock,
      wallClock: hostClock,
      processes: async () => processes,
      groupExists: () => true,
    });
    const loads = new ComputerLoads({
      local: line,
      now: hostClock,
      overrides: () => [],
      work: {
        ask: async () => line.snapshot(),
        inReach: () => true,
        takesCurrentWork: () => true,
        onWorkDevice: () => () => {},
      },
    });
    try {
      const readJob = (taskId: string) => loads.oldestLineJob(taskId, computer, hostClock());
      const { taskId, at, ops, crewmate, sorts, idleSince } = await stopped({
        hasRunningJobs: (id) => loads.hasTask(id, computer.id),
        oldestLineJob: readJob,
      });
      const wakeLines = () => ops.filter((op) => op.includes("Nothing stopped the run."));
      clock.now = idleSince;
      const hold = await line.forTask(taskId).claim({
        pid: 119,
        demand: { cpu: 4, memoryBytes: 8 * 1024 ** 3 },
      });
      expect(readJob(taskId)).toBeUndefined();
      await loads.refresh(computer.id);
      clock.now = idleSince + 60_000;
      expect(readJob(taskId)).toBeUndefined();

      clock.now = idleSince + 7_199_999;
      await loads.refresh(computer.id);
      await at(7_199_999);
      const sortsBeforeBound = sorts.filter(
        ({ rule }) => rule === "idle-nudge" || rule === "job-bound",
      );
      expect(sortsBeforeBound).toEqual([]);
      expect(wakeLines()).toEqual([]);

      clock.now++;
      await loads.refresh(computer.id);
      await at(7_200_000);
      expect(wakeLines()).toEqual([
        `[fm-op] Task ${taskId} "Job": heavy run on Work computer is still waiting after 2h in its line. It no longer counts as the task moving, so the idle ladder now watches the task. Nothing stopped the run.`,
      ]);
      expect(sorts.some(({ rule }) => rule === "idle-nudge")).toBe(true);
      expect(line.snapshot().runs).toMatchObject([{ id: hold.id, state: "waiting" }]);
      await endTurn(crewmate, taskId);
      clock.now += 100;
      line.observe(
        {
          status: "sampled",
          epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
          sequence: 1,
          sampleMs: 2000,
          cpu: { logicalCpus: 14, idleFraction: 0.8 },
          memory: {
            totalBytes: 24 * 1024 ** 3,
            freeBytes: 16 * 1024 ** 3,
            availableBytes: 16 * 1024 ** 3,
            memoryPressure: "normal",
          },
        },
        processes,
      );
      expect(line.snapshot().runs).toMatchObject([{ id: hold.id, state: "running" }]);
      await loads.refresh(computer.id);
      await at(7_200_100);
      expect(wakeLines()).toHaveLength(1);
      const evidence = process.env.INFINITARY_LINE_WAIT_EVIDENCE;
      if (evidence) {
        writeFileSync(
          join(evidence, "line-job-bound.json"),
          JSON.stringify(
            {
              beforeBound: sortsBeforeBound,
              afterBound: sorts,
              wake: wakeLines(),
              lineAfterWake: line.snapshot(),
            },
            null,
            2,
          ),
        );
      }
    } finally {
      loads.dispose();
      line.dispose();
    }
  });
});
