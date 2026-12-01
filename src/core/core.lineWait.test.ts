import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { mockModelsJson } from "../../tests/e2e/mockModels";
import { startMockProvider } from "../../tests/e2e/mockProvider";
import { latestServedTurn } from "../../tests/e2e/providerRequest";
import { fakeHost, waitFor } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { type Core, startCore } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";
import * as processResources from "./placed/processResources";
import { InboxStore } from "./storage/inboxStore";
import { seedTask } from "./tasks/seedTask";

// INF-7916 part 2: use the home feed, persisted inbox, real first-mate
// delivery and supervisor; stand in only for system sampling and the model.
it("serves one heavy-run wait and bounds the same hold by join time after admission", async () => {
  const dir = scratchDir("home-line-wait-");
  const provider = await startMockProvider();
  const clock = { now: Date.parse("2026-11-30T05:59:00Z") };
  const clockSpy = vi.spyOn(Date, "now").mockImplementation(() => clock.now);
  const rows =
    processResources.processesFromPs("  119 1 119 0:01.46 6320 Tue Oct 27 11:03:36 2026") ?? [];
  const processSpy = vi.spyOn(processResources, "readProcesses").mockResolvedValue(rows);
  const kill = process.kill.bind(process);
  const groupSpy = vi
    .spyOn(process, "kill")
    .mockImplementation((pid, signal) => (pid === -119 && signal === 0 ? true : kill(pid, signal)));
  const off = process.env.PI_OFFLINE;
  process.env.PI_OFFLINE = "1";
  mkdirSync(join(dir, "auth"), { recursive: true });
  writeFileSync(join(dir, "auth", "models.json"), mockModelsJson(provider.port));
  let core: Core | undefined;
  const boot = async () => {
    const home = await startCore(fakeHost(dir).host);
    home.services.ticker.stop();
    vi.spyOn(home.services.computerResources, "refresh").mockResolvedValue({
      status: "unknown",
      reason: "missing",
    });
    return home;
  };
  const segments = (word: string) =>
    Array.from(
      new Set(
        provider.requestBodies().flatMap(
          (body) =>
            latestServedTurn(body)
              ?.segments.filter((part) => part.body.includes(word))
              .map((part) => part.body) ?? [],
        ),
      ),
    );
  const onceNames = (ref: string, prefix: string) => {
    const db = new Database(join(dir, "firstmate.db"), { readonly: true });
    try {
      return new InboxStore(db).wokenNames(ref, prefix);
    } finally {
      db.close();
    }
  };
  try {
    core = await boot();
    const task = seedTask(core.services.tasks, {
      id: "479823ee",
      title: "Run the desktop checks",
      status: "idle",
      startPolicy: "on-request",
      sessionFile: join(dir, "desktop-checks.jsonl"),
    });
    const claim = await core.services.loadLine
      .forTask(task.id)
      .claim({ pid: 119, demand: { cpu: 4, memoryBytes: 8 * 1024 ** 3 } });
    const joinedAt = clock.now;
    const bound = 2 * 60 * 60_000;
    const wait = 30 * 60_000;
    clock.now = joinedAt + wait - 1;
    await core.services.computerResourceFeed.readCurrent();
    expect(onceNames("", "line-wait:")).toEqual([]);
    clock.now++;
    await core.services.computerResourceFeed.readCurrent();
    await vi.waitFor(
      () => expect(onceNames("", "line-wait:")).toEqual([`line-wait:home:${claim.id}`]),
      { timeout: 8_000, interval: 20 },
    );
    // Advance the seat clock only after the feed has queued the wake.
    clock.now += 5_000;
    core.services.firstmate.pokeInbox();
    await waitFor(() => segments("has waited 30 minutes").length === 1, 20_000);
    expect(segments("has waited 30 minutes")[0]).toContain(
      "Show no card unless a run holding the line looks stuck",
    );
    await waitFor(() => !core?.services.firstmate.isBusy(), 20_000);
    await core.dispose();
    core = await boot();
    await core.services.computerResourceFeed.readCurrent();
    expect(core.services.loadLine.snapshot().runs).toMatchObject([
      { id: claim.id, state: "waiting" },
    ]);

    clock.now = joinedAt + 90 * 60_000;
    const admittedAt = clock.now;
    core.services.loadLine.observe(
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
      rows,
    );
    expect(core.services.loadLine.snapshot().runs).toMatchObject([
      { id: claim.id, state: "running" },
    ]);
    expect(core.services.tasks.get(task.id)).toMatchObject({ status: "active", activity: "idle" });
    clock.now = joinedAt + bound - 1;
    expect(core.services.supervisor.waits.witnesses(task.id, clock.now).jobsRunning).toBe(true);
    core.services.supervisor.watch.reconcileIdle(clock.now);
    expect(onceNames(task.id, "job-bound:")).toEqual([]);
    clock.now++;
    expect(core.services.supervisor.waits.witnesses(task.id, clock.now)).toMatchObject({
      jobsRunning: false,
      deliverable: false,
    });
    core.services.supervisor.watch.reconcileIdle(clock.now);
    expect(onceNames(task.id, "job-bound:")).toEqual([`job-bound:load:home:${claim.id}`]);
    clock.now += 5_000;
    const lineAfterAdmission = core.services.loadLine.snapshot();
    expect(lineAfterAdmission.runs).toMatchObject([
      { id: claim.id, state: "running", ageMs: 7_205_000, runningMs: 1_805_000 },
    ]);
    core.services.firstmate.pokeInbox();
    await waitFor(() => segments("Nothing stopped the run.").length === 1, 20_000);
    expect(segments("Nothing stopped the run.")[0]).toContain("is running after 2h in its line");
    const evidence = process.env.INFINITARY_LINE_WAIT_EVIDENCE;
    if (evidence)
      writeFileSync(
        join(evidence, "home-line-wake.json"),
        JSON.stringify(
          {
            wait: segments("has waited 30 minutes"),
            bound: segments("Nothing stopped the run."),
            lineAfterAdmission,
            elapsedSinceAdmission: clock.now - admittedAt,
          },
          null,
          2,
        ),
      );
  } finally {
    await core?.dispose();
    await catalogRefreshesSettled();
    await provider.close();
    groupSpy.mockRestore();
    processSpy.mockRestore();
    clockSpy.mockRestore();
    if (off === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = off;
  }
}, 60_000);
