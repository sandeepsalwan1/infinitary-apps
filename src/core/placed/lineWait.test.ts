import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LoadRun } from "@shared/load";
import type { ComputerResourcesView } from "@shared/resources";
import { expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { renderWake } from "../orchestrator/wakes";
import { openDatabase } from "../storage/db";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { LineWait } from "./lineWait";
import { LoadLine } from "./loadLine";
import { processesFromPs } from "./processResources";

const GIB = 1024 ** 3;
const WAIT = 30 * 60_000;
const ASK = { pid: 119, demand: { cpu: 4, memoryBytes: 8 * GIB } };
const HOME = { computerId: null, label: "This computer" };
const reading = {
  status: "fresh",
  ageMs: 0,
  memoryUsedBytes: 8 * GIB,
  observation: {
    epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
    sequence: 1,
    status: "sampled",
    sampleMs: 2000,
    cpu: { logicalCpus: 14, idleFraction: 0.8 },
    memory: {
      totalBytes: 24 * GIB,
      freeBytes: 16 * GIB,
      availableBytes: 16 * GIB,
      memoryPressure: "normal",
    },
  },
} as const;

// INF-7916 part 2 / INF-7904 step 4b. The process rows use the recorded Mac
// identities from loadLine.test.ts; the real line owns their admission and ages.
it("queues only a fresh waiting hold at thirty minutes and remembers it after restart", async () => {
  const dir = scratchDir("line-wait-");
  const clock = { now: Date.parse("2026-11-30T05:59:00Z") };
  const now = () => clock.now;
  const processes =
    processesFromPs(`  118 1 118 1:17.87 45040 Tue Oct 27 11:03:36 2026
  119 1 119 0:01.46 6320 Tue Oct 27 11:03:36 2026`) ?? [];
  const readLine = () =>
    new LoadLine({
      stateFile: join(dir, "holds.json"),
      now,
      wallClock: now,
      processes: async () => processes,
      groupExists: () => true,
    });
  const line = readLine();
  const row = (runs: LoadRun[], status: "fresh" | "unknown" = "fresh") => ({
    ...HOME,
    reading,
    load: { status, runs },
  });
  const room = (computerId: string) => ({
    computerId,
    label: computerId,
    reading,
    load: { status: "fresh" as const, runs: [] },
  });
  const records = new Map([
    ["479823ee", { key: "INF-7904", taskState: "open" as const }],
    ["c0ffee01", { key: "INF-2413", taskState: "finished" as const }],
  ]);
  let db = openDatabase(dir);
  let inbox = new InboxStore(db, { now });
  const attempts: unknown[] = [];
  const watcher = () => {
    let latest: ComputerResourcesView = { computers: [] };
    const watch = new LineWait({
      snapshot: () => latest,
      task: (id) => records.get(id),
      takesWork: (id) => id !== "incompatible",
      moveDestinations: async (_task, computers) =>
        computers.filter(({ computerId }) => computerId !== "no-account"),
      notify: (wake) => attempts.push(inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, "scheduled")),
      heard: (prefix) => inbox.wokenNames("", prefix),
    });
    return {
      observe(view: ComputerResourcesView) {
        latest = view;
        watch.observe(view);
      },
    };
  };
  let reopened: LoadLine | undefined;
  try {
    await line.forTask("c0ffee01").claim({ pid: 118, demand: ASK.demand });
    clock.now += 1_000;
    line.observe(reading.observation, processes, now());
    const waiting = await line.forTask("479823ee").claim({
      ...ASK,
      demand: { ...ASK.demand, cpu: 8 },
    });
    const watch = watcher();
    const view = (load: ReturnType<typeof row>): ComputerResourcesView => ({
      computers: [
        load,
        room("Work computer"),
        room("incompatible"),
        room("no-account"),
        {
          ...room("under-pressure"),
          reading: {
            ...reading,
            observation: {
              ...reading.observation,
              memory: { ...reading.observation.memory, memoryPressure: "warning" },
            },
          },
        },
        { ...room("unread"), reading: { status: "unknown", reason: "stale" } },
        { ...room("stale line"), load: { status: "unknown", runs: [] } },
        {
          ...room("busy"),
          load: { status: "fresh", runs: load.load.runs.filter((run) => run.state === "running") },
        },
        { ...room("small"), reading: { ...reading, memoryUsedBytes: 20 * GIB } },
      ],
    });
    const joined = now();
    clock.now = joined + WAIT - 1;
    watch.observe(view(row(line.snapshot().runs)));
    expect(attempts).toEqual([]);
    const belowBound = attempts.length;
    clock.now++;
    const current = line.snapshot().runs;
    watch.observe(view(row(current, "unknown")));
    expect(attempts).toEqual([]);
    const staleAtBound = attempts.length;
    watch.observe(view(row(current)));
    await Promise.resolve();
    const [message] = inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!message) throw new Error("No line-wait wake reached the inbox");
    expect(message.facts).toMatchObject({
      kind: "line-wait",
      computerId: null,
      label: "This computer",
      run: {
        id: waiting.id,
        key: "INF-7904",
        ageMs: 1_800_000,
        ahead: 0,
        reason: "unavailable",
        demand: { cpu: 8, memoryBytes: 8 * GIB },
      },
      running: [
        {
          key: "INF-2413",
          taskState: "finished",
          demand: ASK.demand,
          ageMs: 1_801_000,
          runningMs: 1_800_000,
        },
      ],
      destinations: [{ computerId: "Work computer" }, { computerId: "no-account" }],
      moveDestinations: [{ computerId: "Work computer" }],
    });
    expect(inbox.wokenNames("", "line-wait:")).toEqual([`line-wait:home:${waiting.id}`]);
    inbox.markDelivered([message.id]);
    inbox.ack([message.id]);
    watch.observe(view(row(current)));
    line.dispose();
    db.close();
    db = openDatabase(dir);
    inbox = new InboxStore(db, { now });
    reopened = readLine();
    watcher().observe({ computers: [row(reopened.snapshot().runs)] });
    expect(attempts).toEqual([message.id]);
    const afterRestart = inbox.allFor(FIRSTMATE_RECIPIENT);
    expect(afterRestart).toEqual([]);

    // A different computer has its own hold namespace and knows of no destination.
    watcher().observe({ computers: [{ ...row(current), computerId: "work-computer" }] });
    const [withoutRoom] = inbox.allFor(FIRSTMATE_RECIPIENT);
    expect(withoutRoom?.facts).toMatchObject({ kind: "line-wait", destinations: [] });
    if (!withoutRoom) throw new Error("No wake reached the inbox for the second computer");
    const noMoveBrief = renderWake(withoutRoom);
    expect(JSON.parse(noMoveBrief.split("\nFacts: ")[1] ?? "null").sourceRoom).toEqual({
      cpu: 8.96,
      memoryBytes: 14_602_888_806,
    });
    expect(noMoveBrief).toContain(
      "Show no card unless a run holding the line looks stuck; then name that run without stopping it.",
    );
    const evidence = process.env.INFINITARY_LINE_WAIT_EVIDENCE;
    if (evidence) {
      writeFileSync(
        join(evidence, "line-wait.json"),
        JSON.stringify(
          {
            belowBound,
            staleAtBound,
            onceNamesAfterRestart: inbox.wokenNames("", "line-wait:"),
            afterRestart,
            withRoom: renderWake(message),
            withoutRoom: renderWake(withoutRoom),
          },
          null,
          2,
        ),
      );
    }
  } finally {
    line.dispose();
    reopened?.dispose();
    if (db.open) db.close();
  }
});

// INF-7916 part 2: an offer is for a run still waiting and room still available
// when the move check answers, not when it began.
it.each(["source starts", "destination fills", "destination goes stale"] as const)(
  "rechecks the line after move preflight when the %s",
  async (change) => {
    const dir = scratchDir("line-wait-preflight-");
    let now = Date.parse("2026-11-30T05:59:00Z");
    const rows = processesFromPs("  119 1 119 0:01.46 6320 Tue Oct 27 11:03:36 2026") ?? [];
    const line = new LoadLine({
      stateFile: join(dir, "holds.json"),
      now: () => now,
      wallClock: () => now,
      processes: async () => rows,
      groupExists: () => true,
    });
    const destination = { computerId: "desktop-builder", label: "Desktop builder" };
    const check = deferred<(typeof destination)[]>();
    const notify = vi.fn();
    try {
      const claim = await line.forTask("479823ee").claim(ASK);
      now += WAIT;
      const view = (
        destinationRuns: LoadRun[] = [],
        fresh = true,
        sourceRuns = line.snapshot().runs,
      ): ComputerResourcesView => ({
        computers: [
          { ...HOME, reading, load: { status: "fresh", runs: sourceRuns } },
          {
            ...destination,
            reading: fresh ? reading : { status: "unknown", reason: "stale" },
            load: { status: "fresh", runs: destinationRuns },
          },
        ],
      });
      const waiting = line.snapshot().runs;
      let latest = view();
      const watch = new LineWait({
        task: () => undefined,
        takesWork: () => true,
        moveDestinations: () => check.promise,
        snapshot: () => latest,
        notify,
        heard: () => [],
      });
      watch.observe(latest);
      expect(notify).not.toHaveBeenCalled();
      if (change !== "destination goes stale") line.observe(reading.observation, rows, now);
      const running = line.snapshot().runs;
      latest =
        change === "destination fills"
          ? view(running, true, waiting)
          : view([], change !== "destination goes stale");
      check.resolve([destination]);
      await check.promise;
      watch.observe(latest);
      expect(notify).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          once: `line-wait:home:${claim.id}`,
          facts: expect.objectContaining({
            run: expect.objectContaining({ id: claim.id, state: "waiting", ageMs: WAIT }),
            destinations: [],
            moveDestinations: [],
          }),
        }),
      );
      if (change === "source starts") {
        expect(notify.mock.calls[0]?.[0].facts).not.toHaveProperty("sourceRoom");
      }
    } finally {
      line.dispose();
    }
  },
);
