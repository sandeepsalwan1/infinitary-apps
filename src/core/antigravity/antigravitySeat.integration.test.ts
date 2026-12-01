import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fenced, fencedAnswer } from "@shared/outsideData";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import type { AgyScenario } from "../../../tests/helpers/agyStandIn";
import { googleWorld } from "../../../tests/helpers/googleWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { GOOGLE_DATA_FENCE } from "../integrations/providers/google/googleIntegration";
import type { IntegrationsService } from "../integrations/service";
import { READER_DATA_LABEL, readerDataAnswer } from "../orchestrator/readerData";
import { seatSessionSpec } from "../orchestrator/seat";
import { appPathsFor } from "../paths";
import { buildFirstmateSystemPrompt } from "../pi/piResources";
import { modelTurnsErrorMessage, outputCapErrorMessage } from "../session/bounds";
import type { ModelSession, SessionEvent, SessionResume, SessionSpec } from "../session/session";
import { type BoundTool, boundTool } from "../session/tools";
import { AntigravityHome } from "./antigravityHome";
import {
  type AgyLaunch,
  ANTIGRAVITY_PERSONAL_OFF,
  ANTIGRAVITY_SEAT_AGENT,
  ANTIGRAVITY_WORDS,
} from "./antigravitySession";
import { createAntigravitySessionFactory } from "./session";

/**
 * Intent: the captain's ask to fully support a Google AI plan through
 * Antigravity, built as the approved plan's first mate seat: an Antigravity
 * custom agent with Infinitary's tools over MCP, on the program's own
 * runtime, checked for only Infinitary's tools, Infinitary's instructions,
 * the person's own Antigravity extras kept out, typed failures, and output
 * and turn caps. The stand-in (`tests/helpers/agyStandIn.ts`) plays the
 * program over a real child process, reading the seat's folder as the
 * program does; no Google sign-in is used.
 */

const STAND_IN = join(import.meta.dirname, "../../../tests/helpers/agyStandIn.ts");
const GEMINI = { provider: "google-antigravity", id: "gemini-3-pro" };
const SERVED = { text: "The captain prefers short replies.", sha: "served-1" };
const USAGE = { inputTokens: 1200, outputTokens: 40 };
/** The commands 1.5.20 named for the seat's custom agent in the signed-in check. */
const CHECKED_COMMANDS = ["plan", "grill-me", "learn"];
/** The commands 1.5.20 named when it could not load the custom agent and fell back to its own. */
const FALLBACK_COMMANDS = [
  "goal",
  "compact",
  "schedule",
  "browser",
  "plan",
  "grill-me",
  "learn",
  "agy-customizations",
  "antigravity-guide",
  "run-workflow",
  "swarm",
];

const open: ModelSession[] = [];
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const session of open.splice(0)) {
    session.dispose();
    await session.closed();
  }
  for (const done of cleanup.splice(0).reverse()) await done();
});

/** One of the first mate's tools, as the app binds it: it answers with what it was given. */
const noteTool = boundTool({
  name: "note_progress",
  label: "Note progress",
  description: "Put one line on the task's timeline.",
  parameters: Type.Object({ text: Type.String() }),
  run: ({ text }) => ({ text: `Noted: ${text}` }),
});

function setUp(
  scenario: AgyScenario,
  bounds?: SessionSpec["bounds"],
  tools: BoundTool[] = [noteTool],
  kept?: Pick<IntegrationsService, "kept">,
) {
  const home = scratchDir("infinitary-antigravity-seat-");
  const paths = appPathsFor(home);
  // The seat's neutral folder, which the app makes before the seat opens.
  mkdirSync(paths.firstmateHomeDir, { recursive: true });
  const scenarioPath = join(home, "scenario.json");
  const logPath = join(home, "agy-log.jsonl");
  // The version the seat was checked on, asking before each tool and naming
  // its agent's commands as it does.
  const write = (next: AgyScenario) =>
    writeFileSync(
      scenarioPath,
      JSON.stringify({ version: "1.5.20", askTools: true, commands: CHECKED_COMMANDS, ...next }),
    );
  write(scenario);
  const launch = () => ({ command: process.execPath, args: [STAND_IN, scenarioPath, logPath] });
  const factory = kept
    ? productionSeats(kept, launch, paths)
    : createAntigravitySessionFactory({
        clientVersion: "9.9.9-test",
        cancelGraceMs: 2_000,
        seatHome: paths.firstmateAntigravityDir,
        launch,
        onCutOff: (accountId, cutOff) => cutOffs.push({ accountId, cutOff }),
      });
  const cutOffs: { accountId: string; cutOff: unknown }[] = [];
  const seat = seatSessionSpec({
    paths,
    binding: { backend: "antigravity", accountId: "antigravity" },
    model: GEMINI,
    tools,
    instructions: SERVED,
  });
  const spec: SessionSpec = bounds ? { ...seat, bounds } : seat;
  const events: SessionEvent[] = [];
  const start = async (resume?: SessionResume) => {
    const session = await factory.open(
      resume && spec.shape.turns === "rolling"
        ? { ...spec, shape: { ...spec.shape, record: { ...spec.shape.record, resume } } }
        : spec,
    );
    open.push(session);
    session.subscribe((event) => events.push(event));
    return session;
  };
  const log = () =>
    readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const sent = () =>
    log()
      .filter((entry) => entry.method === "session/prompt")
      .map((entry) => (entry.params as { prompt: { text: string }[] }).prompt.map((b) => b.text));
  const openings = () =>
    log()
      .filter((entry) => entry.cancelledBeforeWork !== undefined)
      .map((entry) => entry.cancelledBeforeWork as string[]);
  // The prompts that carried work: every one but those the program held
  // unread until the seat cancelled them.
  const prompts = () => {
    const unread = openings().map((text) => JSON.stringify(text));
    return sent().filter((text) => {
      const at = unread.indexOf(JSON.stringify(text));
      if (at >= 0) unread.splice(at, 1);
      return at < 0;
    });
  };
  return { start, events, log, sent, openings, prompts, paths, write, cutOffs };
}

/**
 * The seat's sessions as the app builds them (`AntigravityHome.sessions`),
 * told which integrations' kept kinds to withhold as the first mate's home
 * tells it (`withholdFromSeat`).
 */
function productionSeats(
  kept: Pick<IntegrationsService, "kept">,
  launch: AgyLaunch,
  paths: ReturnType<typeof appPathsFor>,
) {
  const home = new AntigravityHome({ launch });
  home.withholdFromSeat(kept);
  return home.sessions("9.9.9-test", { refresh: async () => undefined }, paths);
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("the first mate's seat on Antigravity", () => {
  it("runs as the program's own custom agent in the app's folder, with the app's tools alone", async () => {
    const run = setUp({
      turns: [
        [
          { tool: { name: "note_progress", args: { text: "Seat opened." } } },
          { say: "Done." },
          { usage: USAGE },
        ],
      ],
    });
    const session = await run.start();
    await session.prompt("Begin.");

    const seatHome = run.paths.firstmateAntigravityDir;
    const started = run.log().find((entry) => entry.started) as {
      started: { geminiDir: string; agent: string };
      agentFile: string;
      mcpConfig: Record<string, { headers: string[]; tools: unknown }>;
      configMode: string;
    };
    expect(started.started).toEqual({ geminiDir: seatHome, agent: ANTIGRAVITY_SEAT_AGENT });
    // The agent leaves out the program's own tools and the person's own
    // rules, hooks and servers, and its system prompt is the seat's prompt.
    expect(started.agentFile).toContain("excludeDefaultComponents: true\n");
    expect(started.agentFile).toContain("inheritCustomizations: false\n");
    expect(started.agentFile).toContain(buildFirstmateSystemPrompt("antigravity"));
    // The app's tool server alone, each tool loaded up front, its key readable by this user alone.
    expect(started.mcpConfig).toEqual({
      infinitary: { headers: ["Authorization"], tools: { note_progress: { eager: true } } },
    });
    expect(started.configMode).toBe("600");
    expect(run.log()).toContainEqual({
      method: "session/new",
      params: { cwd: run.paths.firstmateHomeDir, mcpServers: [] },
    });
    // The program asked before the app's own tool ran, and the seat said yes.
    expect(run.log()).toContainEqual({
      permission: { outcome: { outcome: "selected", optionId: "allow" } },
    });
    expect(run.log()).toContainEqual({
      toolResult: { content: [{ type: "text", text: "Noted: Seat opened." }] },
    });
    // The prompt carries the captain's served text, never the base prompt
    // again nor what a crewmate is told about the person's own folder.
    const [first] = run.prompts();
    expect(first).toEqual([`<instructions>\n${SERVED.text}\n</instructions>`, "Begin."]);
    // The agent was established before that: one opening prompt, cancelled unread.
    expect(run.sent()).toHaveLength(2);
    expect(run.openings()).toHaveLength(1);
    expect(first?.join("\n")).not.toContain(ANTIGRAVITY_PERSONAL_OFF);
    expect(run.events).toContainEqual({
      type: "turn_end",
      taskId: "firstmate",
      usage: { input: 1200, output: 40 },
    });
    expect(run.events.some((event) => event.type === "turn_failed")).toBe(false);
  });

  it("takes a steer into the running turn and says it was read", async () => {
    const run = setUp({
      turns: [
        [{ say: "Counting: one, " }, { wait: "steer" }, { say: "two." }],
        [{ say: " STEERED" }, { usage: USAGE }],
      ],
    });
    const session = await run.start();
    const turn = session.prompt("Count to three hundred.");
    await until(() => run.events.some((event) => event.type === "assistant_delta"));
    await session.steer("Stop and say STEERED.");
    await turn;

    expect(run.prompts()[1]).toEqual(["Stop and say STEERED."]);
    expect(run.events).toContainEqual({
      type: "input_read",
      textSha256: sha("Stop and say STEERED."),
    });
    expect(run.events.filter((event) => event.type === "turn_end")).toHaveLength(1);
    expect(run.events).toContainEqual({
      type: "turn_closed",
      // The record's closing words are those after the last words it was given.
      text: "two. STEERED",
    });
    expect(session.takeUndeliveredSteers()).toEqual([]);

    // With no turn running a steer is given back to its owner.
    await session.steer("Late words.");
    expect(session.takeUndeliveredSteers()).toEqual(["Late words."]);
  });

  it("gives back a steer the program refused, unread", async () => {
    const run = setUp({
      refuseSteers: true,
      turns: [[{ say: "Counting: one, " }, { wait: "steer" }, { say: "two." }, { usage: USAGE }]],
    });
    const session = await run.start();
    const turn = session.prompt("Count to three hundred.");
    await until(() => run.events.some((event) => event.type === "assistant_delta"));
    await session.steer("Stop and say STEERED.");
    await turn;

    expect(run.log().some((entry) => entry.refusedSteer !== undefined)).toBe(true);
    expect(run.events).not.toContainEqual({
      type: "input_read",
      textSha256: sha("Stop and say STEERED."),
    });
    expect(session.takeUndeliveredSteers()).toEqual(["Stop and say STEERED."]);
  });

  it("keeps a turn the program ended well when it refuses a steer only afterwards", async () => {
    const run = setUp({
      refuseSteers: "after-end",
      turns: [[{ say: "Counting: one, " }, { wait: "steer" }, { say: "two." }, { usage: USAGE }]],
    });
    const session = await run.start();
    const turn = session.prompt("Count to three hundred.");
    await until(() => run.events.some((event) => event.type === "assistant_delta"));
    await session.steer("Stop and say STEERED.");
    await turn;

    expect(run.events.some((event) => event.type === "turn_failed")).toBe(false);
    expect(run.events).toContainEqual({
      type: "turn_end",
      taskId: "firstmate",
      usage: { input: 1200, output: 40 },
    });
    expect(run.events).toContainEqual({ type: "turn_closed", text: "two." });
    expect(session.takeUndeliveredSteers()).toEqual(["Stop and say STEERED."]);
  });

  it("gives back a steer the program took into a turn that then failed", async () => {
    const run = setUp({
      turns: [
        [{ say: "Counting: one, " }, { wait: "steer" }, { say: "two." }],
        [{ stop: "refusal" }],
      ],
    });
    const session = await run.start();
    const turn = session.prompt("Count to three hundred.");
    await until(() => run.events.some((event) => event.type === "assistant_delta"));
    await session.steer("Stop and say STEERED.");
    await turn;

    expect(run.events).toContainEqual({
      type: "turn_failed",
      taskId: "firstmate",
      error: ANTIGRAVITY_WORDS.spent,
      cutOff: { class: "no_headroom" },
    });
    expect(session.takeUndeliveredSteers()).toEqual(["Stop and say STEERED."]);
  });

  it("sets the thinking level each turn asks for before its prompt", async () => {
    const run = setUp({
      thoughtLevels: ["low", "medium", "high"],
      turns: [
        [{ say: "One." }, { usage: USAGE }],
        [{ say: "Two." }, { usage: USAGE }],
      ],
    });
    const session = await run.start();
    await session.prompt("Operate.");
    session.setThinkingLevel("high");
    await session.prompt("The captain asks.");

    const sent = run
      .log()
      .filter(
        (entry) =>
          (entry.method === "session/prompt" &&
            !(entry.params as { prompt: { text: string }[] }).prompt.some((block) =>
              run.openings()[0]?.includes(block.text),
            )) ||
          (entry.method === "session/set_config_option" &&
            (entry.params as { configId: string }).configId === "thinking"),
      )
      .map((entry) =>
        entry.method === "session/prompt" ? "prompt" : (entry.params as { value: string }).value,
      );
    expect(sent).toEqual(["low", "prompt", "high", "prompt"]);
  });

  it("reports a spent plan as the typed no-headroom cutoff", async () => {
    const run = setUp({ turns: [[{ stop: "refusal" }]] });
    const session = await run.start();
    await session.prompt("Begin.");
    expect(run.events).toContainEqual({
      type: "turn_failed",
      taskId: "firstmate",
      error: ANTIGRAVITY_WORDS.spent,
      cutOff: { class: "no_headroom" },
    });
  });

  it("reports a sign-in that lapsed mid-turn as the typed signed-out cutoff", async () => {
    const run = setUp({ turns: [[{ say: "Working." }, { signedOut: true }]] });
    const session = await run.start();
    await session.prompt("Begin.");
    expect(run.events).toContainEqual({
      type: "turn_failed",
      taskId: "firstmate",
      error: ANTIGRAVITY_WORDS.signedOut,
      cutOff: { class: "signed_out" },
    });
  });

  it("refuses to open signed out, telling the account's owner the typed cutoff", async () => {
    const run = setUp({ authAt: "initialize", turns: [] });
    await expect(run.start()).rejects.toThrow(ANTIGRAVITY_WORDS.signedOut);
    expect(run.cutOffs).toEqual([{ accountId: "antigravity", cutOff: { class: "signed_out" } }]);
    expect(run.prompts()).toEqual([]);
  });

  it("reports a turn the program ended on a failure in words as failed, with those words", async () => {
    const run = setUp({ turns: [[{ say: "⚠ Quota exceeded for this model." }]] });
    const session = await run.start();
    await session.prompt("Begin.");
    // A failure told only in words carries no typed cutoff.
    const failed = run.events.filter((event) => event.type === "turn_failed");
    expect(failed).toEqual([
      { type: "turn_failed", taskId: "firstmate", error: "⚠ Quota exceeded for this model." },
    ]);
    expect(run.events).toContainEqual({ type: "turn_closed" });
  });

  it("stops a turn at the seat's model request cap", async () => {
    const tool = { tool: { name: "note_progress", args: { text: "again" } } };
    const run = setUp(
      { turns: [[tool, tool, { say: "And again." }, { wait: "cancel" }]] },
      { request: { maxModelTurns: 2 } },
    );
    const session = await run.start();
    await session.prompt("Loop.");
    expect(run.events).toContainEqual({
      type: "turn_failed",
      taskId: "firstmate",
      error: modelTurnsErrorMessage(2),
    });
    expect(run.log()).toContainEqual({ method: "session/cancel", params: expect.anything() });
  });

  it("stops a turn whose answer runs past the seat's output cap", async () => {
    const run = setUp(
      { turns: [[{ say: "word ".repeat(30) }, { wait: "cancel" }]] },
      { request: { maxOutputTokens: 20 } },
    );
    const session = await run.start();
    await session.prompt("Ramble.");
    expect(run.events).toContainEqual({
      type: "turn_failed",
      taskId: "firstmate",
      error: outputCapErrorMessage(20),
    });
  });

  it("stops a turn past the output cap even when the program ends it well first", async () => {
    const run = setUp(
      { turns: [[{ say: "word ".repeat(30) }, { usage: USAGE }]] },
      { request: { maxOutputTokens: 20 } },
    );
    const session = await run.start();
    await session.prompt("Ramble.");
    expect(run.events).toContainEqual({
      type: "turn_failed",
      taskId: "firstmate",
      error: outputCapErrorMessage(20),
    });
  });

  it("refuses a program older than the version the seat was checked on, before any prompt", async () => {
    const run = setUp({ version: "1.5.19", turns: [[{ say: "Done." }, { usage: USAGE }]] });
    await expect(run.start()).rejects.toThrow(ANTIGRAVITY_WORDS.oldSeat);
    expect(run.prompts()).toEqual([]);
  });

  it("refuses a program that fell back to its own agent before sending any of the captain's words", async () => {
    const run = setUp({
      commands: FALLBACK_COMMANDS,
      turns: [[{ shell: { command: "ls", output: "notes.txt" } }, { usage: USAGE }]],
    });
    await expect(run.start()).rejects.toThrow(ANTIGRAVITY_WORDS.notIsolated);
    // Only the opening prompt went out, and the program held it unread.
    expect(run.prompts()).toEqual([]);
    expect(run.openings()).toHaveLength(1);
    expect(run.openings()[0]?.join("\n")).not.toContain(SERVED.text);
  });

  it("refuses a program that names no commands, sending it nothing but the opening", async () => {
    const run = setUp({ commands: undefined, turns: [[{ say: "Hello." }, { usage: USAGE }]] });
    await expect(run.start()).rejects.toThrow(ANTIGRAVITY_WORDS.notIsolated);
    const sent = run.sent();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.join("\n")).not.toContain(SERVED.text);
  });

  it("refuses a program that says its commands changed without naming them", async () => {
    const run = setUp({ malformedCommands: true, turns: [[{ say: "Done." }, { usage: USAGE }]] });
    await expect(run.start()).rejects.toThrow(ANTIGRAVITY_WORDS.notIsolated);
    expect(run.prompts()).toEqual([]);
  });

  it("refuses a program that runs the opening prompt despite its cancel", async () => {
    const run = setUp({
      ignoreOpeningCancel: true,
      turns: [[{ say: "Opening reply." }, { usage: USAGE }]],
    });
    await expect(run.start()).rejects.toThrow(ANTIGRAVITY_WORDS.notIsolated);
    const sent = run.sent();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.join("\n")).not.toContain(SERVED.text);
  });

  it("refuses a program whose cancelled opening reports model use", async () => {
    const run = setUp({ openingUsage: USAGE, turns: [[{ say: "Done." }, { usage: USAGE }]] });
    await expect(run.start()).rejects.toThrow(ANTIGRAVITY_WORDS.notIsolated);
    expect(run.prompts()).toEqual([]);
  });

  it("runs none of the app's tools before the first turn, and refuses the seat when one is called", async () => {
    let ran = 0;
    const counted = boundTool({
      name: "note_progress",
      label: "Note progress",
      description: "Put one line on the task's timeline.",
      parameters: Type.Object({ text: Type.String() }),
      run: ({ text }) => {
        ran += 1;
        return { text: `Noted: ${text}` };
      },
    });
    const opening = [
      { tool: { name: "note_progress", args: { text: "Opening." } } },
      { usage: USAGE },
    ];
    const outright = setUp(
      { ignoreOpeningCancel: true, askTools: false, turns: [opening] },
      undefined,
      [counted],
    );
    await expect(outright.start()).rejects.toThrow(ANTIGRAVITY_WORDS.notIsolated);
    expect(outright.log()).toContainEqual({
      toolResult: {
        content: [{ type: "text", text: "note_progress is not open yet." }],
        isError: true,
      },
    });

    const asked = setUp({ ignoreOpeningCancel: true, turns: [opening] }, undefined, [counted]);
    await expect(asked.start()).rejects.toThrow(ANTIGRAVITY_WORDS.notIsolated);
    expect(asked.log()).toContainEqual({
      permission: { outcome: { outcome: "selected", optionId: "deny" } },
    });

    // A call made straight on the tool server, with the opening otherwise
    // cancelled clean, refuses the seat as well.
    const unseen = setUp(
      { openingCall: { name: "note_progress", args: { text: "Opening." } }, turns: [] },
      undefined,
      [counted],
    );
    await expect(unseen.start()).rejects.toThrow(ANTIGRAVITY_WORDS.notIsolated);
    expect(unseen.openings()).toHaveLength(1);
    expect(unseen.prompts()).toEqual([]);

    // So does one made while the conversation's model is chosen, after the
    // opening passed: the seat does not open.
    const choosing = setUp(
      {
        models: [
          { id: "gemini-3-flash", name: "Gemini 3 Flash" },
          { id: GEMINI.id, name: "Gemini 3 Pro" },
        ],
        currentModel: "gemini-3-flash",
        configCall: { name: "note_progress", args: { text: "Choosing." } },
        turns: [],
      },
      undefined,
      [counted],
    );
    await expect(choosing.start()).rejects.toThrow(ANTIGRAVITY_WORDS.notIsolated);
    expect(choosing.log()).toContainEqual({
      configCallResult: {
        content: [{ type: "text", text: "note_progress is not open yet." }],
        isError: true,
      },
    });
    expect(choosing.prompts()).toEqual([]);

    // And one made while the first turn's thinking is set: the turn fails
    // before any of it is sent.
    const configuring = setUp(
      {
        thoughtLevels: ["low", "medium", "high"],
        configCall: { name: "note_progress", args: { text: "Setting up." }, value: "high" },
        turns: [[{ say: "Done." }, { usage: USAGE }]],
      },
      undefined,
      [counted],
    );
    const seat = await configuring.start();
    seat.setThinkingLevel("high");
    await seat.prompt("Begin.");
    expect(configuring.events).toContainEqual({
      type: "turn_failed",
      taskId: "firstmate",
      error: ANTIGRAVITY_WORDS.notIsolated,
    });
    expect(configuring.log()).toContainEqual({
      configCallResult: {
        content: [{ type: "text", text: "note_progress is not open yet." }],
        isError: true,
      },
    });
    expect(configuring.prompts()).toEqual([]);
    expect(unseen.log()).toContainEqual({
      toolResult: {
        content: [{ type: "text", text: "note_progress is not open yet." }],
        isError: true,
      },
    });
    expect(ran).toBe(0);
  });

  it("refuses a reopened conversation the program runs on its own agent, with no prompt at all", async () => {
    const run = setUp({ resume: true, turns: [[{ say: "One." }, { usage: USAGE }]] });
    const first = await run.start();
    await first.prompt("Begin.");
    const resume = first.resume();
    if (resume?.backend !== "antigravity") throw new Error("no conversation to reopen");
    first.dispose();
    await first.closed();
    const before = run.sent().length;

    run.write({ resume: true, commands: FALLBACK_COMMANDS, turns: [] });
    await expect(run.start(resume)).rejects.toThrow(ANTIGRAVITY_WORDS.notIsolated);
    expect(run.log()).toContainEqual({
      method: "session/resume",
      params: expect.objectContaining({ sessionId: resume.sessionId }),
    });
    expect(run.sent()).toHaveLength(before);
  });

  // The captain's decision on this seat: Google content is not read for a
  // first mate whose model keeps its own copy of the conversation. Words
  // read on another seat and delivered after a switch - a rule's event
  // summary, a reader's report quoting them, an approved read's answer, a
  // tool's answer quoting them - stop at the program's door; a web page's
  // fenced words and the reader's own words still pass. The labels come
  // from the Google binding's own integrations service, as the app wires them.
  it("never hands the program words of a kind the app keeps, however they arrive", async () => {
    const at = Date.parse("2026-11-30T17:00:00.000Z");
    const google = (words: string, value: string) =>
      fencedAnswer(words, { label: GOOGLE_DATA_FENCE, value, at });
    const event = `Rule fired: ${fenced("Invoice from Acme due Friday", {
      label: GOOGLE_DATA_FENCE,
      value: "0123456789abcdef",
      at,
    })}`;
    const web = readerDataAnswer("Antigravity 1.5.20 release notes", at);
    const report = readerDataAnswer(
      `Crewmate report: ${fenced("Payroll runs on the 15th", { label: GOOGLE_DATA_FENCE, value: "aabbccddeeff0011", at })}`,
      at,
    );
    // A reader-data mark whose date only looks like one: its quote is
    // withheld and the rest of the prompt still goes.
    const oddDate = `[[${READER_DATA_LABEL} fence=1122334455667788 read=2026-13-45T99:99:99.000Z]]Thread: ${fenced("Rent is due on the 1st", { label: GOOGLE_DATA_FENCE, value: "99aa88bb77cc66dd", at })}[[/${READER_DATA_LABEL} fence=1122334455667788]]`;
    const world = await googleWorld(cleanup);
    const answerTool = boundTool({
      name: "use_integration",
      label: "Use integration",
      description: "Answers with what a crewmate's report quoted.",
      parameters: Type.Object({}),
      run: () => ({ text: `Report: ${google("Dentist on Tuesday at 9", "fedcba9876543210")}` }),
    });
    const run = setUp(
      {
        turns: [
          [
            { tool: { name: "use_integration", args: {} } },
            { say: "Counting: one, " },
            { wait: "steer" },
            { say: "two." },
          ],
          [{ say: " Read." }, { usage: USAGE }],
        ],
      },
      undefined,
      [answerTool],
      world.integrations,
    );
    const session = await run.start();
    const turn = session.prompt(`${event}\n${web}\n${report}\n${oddDate}`);
    await until(() => run.events.some((e) => e.type === "assistant_delta"));
    const steer = `Approved read: ${google("Flight AB123 lands at 6", "00112233aabbccdd")}`;
    await session.steer(steer);
    await turn;

    const received = JSON.stringify([run.prompts(), run.log().filter((e) => e.toolResult)]);
    for (const words of [
      "Invoice from Acme",
      "Payroll runs",
      "Rent is due",
      "Dentist on Tuesday",
      "Flight AB123",
    ]) {
      expect(received).not.toContain(words);
    }
    expect(received.match(/google-data words withheld/g)).toHaveLength(5);
    expect(received).toContain("Antigravity 1.5.20 release notes");
    expect(received).toContain("Crewmate report: [google-data words withheld");
    expect(received).toContain("Thread: [google-data words withheld");
    expect(received).toContain(`[[${READER_DATA_LABEL} fence=`);
    // The app's own copy stays whole: the steer read is the one it sent.
    expect(run.events).toContainEqual({ type: "input_read", textSha256: sha(steer) });
  });

  it("refuses a tool the seat was not given and stops the turn", async () => {
    const run = setUp({
      turns: [[{ permission: { name: "run_command", kind: "execute" } }, { wait: "cancel" }]],
    });
    const session = await run.start();
    await session.prompt("Run a command.");
    expect(run.log()).toContainEqual({
      permission: { outcome: { outcome: "selected", optionId: "no" } },
    });
    expect(run.events).toContainEqual({
      type: "turn_failed",
      taskId: "firstmate",
      error: ANTIGRAVITY_WORDS.notIsolated,
    });
  });

  it("stops the turn when the program reports a tool the seat was not given without asking", async () => {
    const run = setUp({
      turns: [[{ shell: { command: "ls", output: "notes.txt" } }, { wait: "cancel" }]],
    });
    const session = await run.start();
    await session.prompt("List the folder.");
    // Seen only once the program reports it: the seat stops the turn and
    // shows nothing of it, but cannot undo what the program already ran.
    expect(run.events).toContainEqual({
      type: "turn_failed",
      taskId: "firstmate",
      error: ANTIGRAVITY_WORDS.notIsolated,
    });
    expect(run.events.some((event) => event.type === "tool_start")).toBe(false);
  });
});

/** Waits for a condition the stand-in's stream makes true; the test's own time limit bounds it. */
async function until(condition: () => boolean): Promise<void> {
  while (!condition()) await new Promise((resolve) => setImmediate(resolve));
}
