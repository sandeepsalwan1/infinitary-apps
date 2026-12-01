import { afterEach, expect, it } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  scriptedClaudeFactory,
  scriptedClaudeQuery,
  scriptedRecordsFlushed,
} from "../../../tests/helpers/scriptedClaudeQuery";
import { fseventsdSampler } from "../placed/fseventsdReading";

afterEach(scriptedRecordsFlushed);

// The approved file change service plan reopens Infinitary's Claude connection at the next turn.
it("finishes the current Claude turn before replacing its attachment after fseventsd restarts", async () => {
  const first = {
    pid: 4487,
    started: Date.parse("2026-11-23T20:00:00Z"),
    footprintBytes: 75 * 1024 ** 3,
    compressedBytes: 63 * 1024 ** 3,
    cpuPercent: 51,
  };
  await fseventsdSampler(async () => first)();
  const replacement = {
    pid: 3385,
    started: Date.parse("2026-12-01T18:11:29Z"),
    footprintBytes: 3_538_944,
    compressedBytes: 0,
    cpuPercent: 11,
  };
  let inputReceived: () => void = () => {};
  const active = new Promise<void>((resolve) => {
    inputReceived = resolve;
  });
  function finish(emit: (message: unknown) => void) {
    emit({ type: "result", subtype: "success", is_error: false, result: "Done." });
    emit({ type: "system", subtype: "session_state_changed", state: "idle" });
  }
  const claude = scriptedClaudeQuery({
    onInput: (message, emit) => {
      emit({ type: "system", subtype: "session_state_changed", state: "running" });
      emit({ type: "user", isReplay: true, uuid: message.uuid, message: message.message });
      if (message.message.content === "Read the project.") inputReceived();
      else finish(emit);
    },
  });
  const session = await scriptedClaudeFactory({
    configDir: scratchDir("infinitary-claude-file-events-"),
    query: claude.factory,
  }).open(codingSpec({ binding: { backend: "claude", accountId: "claude" }, cwd: "/worktree" }));
  const turn = session.prompt("Read the project.");
  try {
    await active;
    const old = claude.harness();
    await fseventsdSampler(async () => replacement)();
    expect(claude.attachments).toEqual([old]);
    expect(old.closed()).toBe(false);
    expect(old.interrupts()).toBe(0);
    finish(old.emit);
    await turn;
    await session.prompt("Keep working.");
    expect(claude.attachments).toHaveLength(2);
    expect(old.closed()).toBe(true);
    expect(claude.harness().inputs[0]?.message.content).toBe("Keep working.");
    await session.prompt("Summarize the work.");
    expect(claude.attachments).toHaveLength(2);
  } finally {
    for (const attachment of claude.attachments) attachment.end();
    await turn.catch(() => {});
    session.dispose();
    await session.closed();
  }
});
