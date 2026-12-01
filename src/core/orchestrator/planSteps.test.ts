/**
 * A plan's steps for the captain (INF-7250 finding 3, which the captain chose
 * to start: "i assume this just means every user step is its own task, with
 * the right dependency chain setup?"; docs/required-actions.md, "A plan's
 * steps"). The plan card declares each step only the captain can do; the
 * plan keeps it and starts nothing, whatever the captain chose, and the first
 * mate's start_plan makes each its own task with its own card, once.
 */
import { cardNavigationParts } from "@shared/cardParts";
import { inLanguage } from "@shared/i18n/current";
import { wordSaidMarks } from "@shared/i18n/said";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { freshDatabase } from "../../../tests/helpers/database";
import { firstmateSeat } from "../../../tests/helpers/firstmateTools";
import { GOOGLE_REQUEST, plannerWithPlanCard } from "../../../tests/helpers/planCards";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { EMIT_CARD_TOOL } from "../pi/cardTool";
import type { BoundTool } from "../session/tools";
import { bindTool } from "../session/tools";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import type { StartedPlan } from "../tasks/planChain";
import { queueWaitOf } from "../tasks/queueWait";
import { seedTask } from "../tasks/seedTask";
import { queryTasks } from "../tasks/taskQuery";
import type { CrewmateSpec } from "./crewSession";
import { Scheduler } from "./scheduler";
import { lookOnClose, TASK_CLOSED_EVENT, TASK_EVENTS_ID, withTaskEvents } from "./taskEvents";
import { renderWake, type WakeFacts } from "./wakes";

fakeCrewTimersEachTest();

/** The step tasks one start_plan call answered. */
function stepsOf(started: StartedPlan | { refused: string }) {
  if ("refused" in started) throw new Error(started.refused);
  return started.filed.flatMap((entry) => (entry.kind === "step" ? [entry.task] : []));
}

/** The English of each saved fact in a card body, in order. */
const lines = (body: string) =>
  [...body.matchAll(/<(?:p|span|div)[^>]*data-inf-said="[^"]*"[^>]*>([^<]*)</g)].map((hit) =>
    (hit[1] ?? "").replaceAll("&quot;", '"'),
  );
/**
 * The app's strip of when each part and step starts in a plan card's body:
 * its lead, then each part's words by its number and each step's after them,
 * as the plan declared them, whichever row the chart draws them on; its
 * careful ticks, which one test owns, left out.
 */
const strip = (body: string) => {
  const start = body.indexOf('<section class="inf-plan-parts"');
  if (start < 0) return "";
  const section = body.slice(start, body.indexOf("</section>", start));
  const lead = section.match(/<div class="inf-plan-parts-k"[^>]*>[^<]*<\/div>/)?.[0] ?? "";
  const rows = [
    ...section.matchAll(
      /<li data-inf-plan-part="[^"]*"[^>]*><span class="inf-plan-part-n">(.*?)<\/span>(<div>.*?<\/div>)<span class="inf-gantt"/g,
    ),
  ].map((row) => ({
    number: Number(row[1]) || Number.POSITIVE_INFINITY,
    words: (row[2] ?? "").replace(
      /<label class="inf-plan-careful">[\s\S]*?<\/label>(<p class="inf-plan-careful-why">[^<]*<\/p>)?/g,
      "",
    ),
  }));
  return (
    lead +
    rows
      .sort((a, b) => a.number - b.number)
      .map((row) => row.words)
      .join("")
  );
};

/** The chart's key: the words naming each mark it draws, in order. */
const chartKey = (body: string) =>
  lines(body.match(/<p class="inf-gantt-key">.*?<\/p>/)?.[0] ?? "");

describe("a plan's steps for the captain", () => {
  const endFirstmateTurn = (h: Awaited<ReturnType<typeof plannerWithPlanCard>>) =>
    h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");

  it("are kept on the plan and start nothing until the first mate starts them, then each is its own task with its own card, once", async () => {
    const h = await plannerWithPlanCard();
    expect(h.tasks.get(h.taskId)?.delivery?.requiredActionOffer?.actions).toEqual([GOOGLE_REQUEST]);
    expect(h.steps()).toEqual([]);

    // The captain's choice closes the plan; the host never reads it as approval.
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    await h.supervisor.watch.sweepGates(Date.now());
    expect(h.tasks.get(h.taskId)).toMatchObject({ status: "done", closedReason: "answered" });
    expect(h.steps()).toEqual([]);

    const steps = stepsOf(h.supervisor.startPlan(h.taskId));
    expect(steps.map((step) => step.title)).toEqual([GOOGLE_REQUEST.title]);
    const [step] = steps;
    expect(step).toMatchObject({ kind: "operation", status: "open" });
    endFirstmateTurn(h);
    const card = h.cardStore.listOpen().find((shown) => shown.taskId === step?.id);
    expect(card?.title).toBe(GOOGLE_REQUEST.title);

    // A second call answers the same step and files nothing new.
    const again = h.supervisor.startPlan(h.taskId);
    expect("again" in again && again.again).toBe(true);
    expect(stepsOf(again).map((row) => row.id)).toEqual([step?.id]);
    expect(h.steps()).toHaveLength(1);
  });

  // A plan's step has no prerequisites before any of the plan's tasks exist.
  it("are kept with no prerequisites when the plan card leaves them out", async () => {
    const h = await plannerWithPlanCard();
    const { prerequisites: _none, ...declared } = GOOGLE_REQUEST;
    await h.planCard({ required_actions: [declared] });
    await tick();
    expect(h.tasks.get(h.taskId)?.delivery?.requiredActionOffer?.actions).toEqual([
      { ...declared, prerequisites: [] },
    ]);
  });

  // Only what the approved card showed is started.
  it("are taken back when the plan card is revised to declare none", async () => {
    const h = await plannerWithPlanCard();
    await h.planCard({
      body: "<p>Part 1 adds the guard. Part 2 adds the sign-in; the crew asks Google itself.</p>",
    });
    await tick();
    expect(h.cardStore.listOpen().find((card) => card.taskId === h.taskId)?.id).toBe(h.plan.id);
    expect(h.tasks.get(h.taskId)?.delivery?.requiredActionOffer).toBeUndefined();
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    expect(h.supervisor.startPlan(h.taskId)).toEqual({ refused: "no-chain" });
    expect(h.steps()).toEqual([]);
  });

  it("name on the step's card the part filed after it went up to wait on it", async () => {
    const h = await plannerWithPlanCard();
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    const step = stepsOf(h.supervisor.startPlan(h.taskId))[0];
    if (!step) throw new Error("the plan's step filed no task");
    endFirstmateTurn(h);
    const before = h.cardStore.listOpen().find((shown) => shown.taskId === step.id);
    expect(before?.body).not.toContain("waits on this step");

    const part = seedTask(h.tasks, {
      id: "part-3",
      title: "Add the Gemini sign-in",
      status: "queued",
      startPolicy: "when-ready",
    });
    h.tasks.graph.link(step.id, part.id, "blocks", "firstmate");
    await h.supervisor.watch.sweepGates(Date.now());
    const after = h.cardStore.listOpen().find((shown) => shown.taskId === step.id);
    expect(after?.id).toBe(before?.id);
    expect(after?.body).toContain("Add the Gemini sign-in waits on this step.");
    expect(h.tasks.get(part.id)?.status).toBe("open");
  });

  // The captain's answer to the review: a step's card is held until the crew finishes the
  // work it needs, so planned work starts at the right moment, never before it can be done.
  it("hold a step's card until the first mate's turn ends and the part it needs is done", async () => {
    const h = await plannerWithPlanCard();
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    const step = stepsOf(h.supervisor.startPlan(h.taskId))[0];
    if (!step) throw new Error("the plan's step filed no task");
    const stepCard = () => h.cardStore.listOpen().find((shown) => shown.taskId === step.id);
    await h.supervisor.watch.sweepGates(Date.now());
    expect(stepCard()).toBeUndefined();

    const page = seedTask(h.tasks, {
      id: "privacy-page",
      title: "Publish the privacy page",
      status: "queued",
    });
    h.tasks.graph.link(page.id, step.id, "blocks", "firstmate");
    endFirstmateTurn(h);
    await h.supervisor.watch.sweepGates(Date.now());
    expect(stepCard()).toBeUndefined();

    h.tasks.close(page.id, { status: "done", reason: "merged", actor: "host" });
    await h.supervisor.watch.sweepGates(Date.now());
    expect(stepCard()?.title).toBe(GOOGLE_REQUEST.title);
  });

  // The same answer: a step already shown when a later turn links work it needs comes down.
  it("take down a shown step's card for work linked later, through a second start_plan", async () => {
    const h = await plannerWithPlanCard();
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    const step = stepsOf(h.supervisor.startPlan(h.taskId))[0];
    if (!step) throw new Error("the plan's step filed no task");
    endFirstmateTurn(h);
    const stepCard = () => h.cardStore.listOpen().find((shown) => shown.taskId === step.id);
    expect(stepCard()?.title).toBe(GOOGLE_REQUEST.title);

    const page = seedTask(h.tasks, {
      id: "privacy-page",
      title: "Publish the privacy page",
      status: "queued",
    });
    h.tasks.graph.link(page.id, step.id, "blocks", "firstmate");
    await h.supervisor.watch.sweepGates(Date.now());
    expect(stepCard()).toBeUndefined();

    h.supervisor.startPlan(h.taskId);
    // A step activated again with changed words keeps the link the first mate made.
    h.tasks.delivery.declareRequiredActions(
      h.taskId,
      {
        cardId: h.plan.id,
        offerId: "offer-reworded",
        actions: [{ ...GOOGLE_REQUEST, consequence: "Google answers within a week." }],
      },
      true,
    );
    endFirstmateTurn(h);
    await h.supervisor.watch.sweepGates(Date.now());
    expect(h.tasks.graph.blockers(step.id).map((row) => row.id)).toEqual([page.id]);
    expect(stepCard()).toBeUndefined();

    h.tasks.close(page.id, { status: "done", reason: "merged", actor: "host" });
    await h.supervisor.watch.sweepGates(Date.now());
    expect(stepCard()?.title).toBe(GOOGLE_REQUEST.title);
  });
});

describe("the first mate's update_task start_plan", () => {
  function toolOf(tools: BoundTool[], name: string): BoundTool {
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`the first mate has no ${name}`);
    return tool;
  }

  it("answers each step's key on a plan and refuses a task whose card declared none", async () => {
    const { tools, tasks } = await firstmateSeat();
    seedTask(tasks, {
      id: "gemini-plan",
      title: "Plan the Gemini sign-in",
      status: "completed",
      shape: { kind: "research", deliverable: "answer" },
    });
    tasks.delivery.declareRequiredActions("gemini-plan", {
      cardId: "card-gemini-plan",
      offerId: "offer-plan",
      actions: [GOOGLE_REQUEST],
    });
    seedTask(tasks, {
      id: "guard",
      title: "Add the sign-in guard",
      status: "completed",
      shape: { kind: "implement", deliverable: "change" },
    });
    const updateTask = toolOf(tools, "update_task");

    const { text } = await updateTask.run({ task: "gemini-plan", start_plan: {} } as never);
    const step = tasks.list().find((row) => row.delivery?.captainAction);
    expect(text).toContain(
      `${step?.key} (google-request): ${GOOGLE_REQUEST.title} - its card shows when your turn ends`,
    );

    // The first mate links the part a step needs as blocking the step itself.
    await updateTask.run({ task: step?.key, blocked_by: ["guard"] } as never);
    expect(tasks.graph.blockers(step?.id ?? "").map((row) => row.id)).toEqual(["guard"]);

    const refused = await updateTask.run({ task: "guard", start_plan: {} } as never);
    expect(refused.text).toContain("declared no parts or steps on a plan card");
    expect(tasks.list().filter((row) => row.delivery?.captainAction)).toHaveLength(1);
  });

  // INF-7341's plan, part 2: the answer names each waiter whose wait moved to the filed parts.
  it("names each task whose wait on the plan moved to the parts it filed", async () => {
    const { tools, tasks } = await firstmateSeat();
    seedTask(tasks, {
      id: "gemini-plan",
      title: "Plan the Gemini sign-in",
      status: "completed",
      shape: { kind: "research", deliverable: "answer" },
    });
    tasks.delivery.declareRequiredActions("gemini-plan", {
      cardId: "card-gemini-plan",
      offerId: "offer-plan",
      actions: [],
      chain: {
        parts: [
          {
            id: "guard",
            title: "Add the sign-in guard",
            goal: "Never offer a sign-in Google has not verified.",
            needs: [],
          },
        ],
        stepNeeds: {},
      },
    });
    seedTask(tasks, {
      id: "announce",
      title: "Announce the Gemini sign-in",
      status: "queued",
      blockedBy: ["gemini-plan"],
      shape: { kind: "implement" },
    });
    const { text } = await toolOf(tools, "update_task").run({
      task: "gemini-plan",
      start_plan: {},
    } as never);
    const guard = tasks.list().find((row) => row.title === "Add the sign-in guard");
    expect(text).toContain(
      `${tasks.get("announce")?.key} "Announce the Gemini sign-in" waited on ${tasks.get("gemini-plan")?.key}; it now waits on ${guard?.key}.`,
    );
    expect(tasks.graph.blockers("announce").map((row) => row.id)).toEqual([guard?.id]);
  });
});

/**
 * An approved plan's chain (INF-7341's approved plan, part 1: "this should be
 * baked into the infinitary app logic, not written as direction"; docs/task-graph.md,
 * "An approved plan's chain"). The plan card declares its parts and what each
 * needs; one start_plan call files every part, step and link in one write.
 * The parts are the Gemini sign-in plan's, paraphrased from a real one.
 */
describe("an approved plan's chain", () => {
  const PRIVACY = {
    id: "privacy-page",
    title: "Publish the privacy page",
    goal: "Publish the app's privacy page, which Google's verification request names.",
    needs: [],
  };
  const GUARD = {
    id: "guard",
    title: "Add the sign-in guard",
    goal: "Never offer a sign-in Google has not verified.",
    needs: [],
  };
  const SIGN_IN = {
    id: "sign-in",
    title: "Add the Gemini sign-in",
    goal: "Offer the Gemini sign-in once Google has verified the app.",
    needs: [{ on: "google-request" }, { on: "guard", moment: "merged" }],
  };
  const STEP = { ...GOOGLE_REQUEST, prerequisites: ["privacy-page"] };
  const CHAIN = { parts: [PRIVACY, GUARD, SIGN_IN], required_actions: [STEP] };

  const byTitle = (h: { tasks: { list(): { title: string; id: string }[] } }, title: string) =>
    h.tasks.list().find((row) => row.title === title);
  const blockersOf = (h: Awaited<ReturnType<typeof plannerWithPlanCard>>, title: string) =>
    h.tasks.graph.blockers(byTitle(h, title)?.id ?? "").map((row) => row.title);

  it("files every part, step and link in one call, each waiting on exactly what it needs", async () => {
    const h = await plannerWithPlanCard(CHAIN);
    const before = h.tasks.list().length;
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    expect(h.tasks.list()).toHaveLength(before);

    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    expect(started.filed.map((entry) => [entry.id, entry.kind])).toEqual([
      ["privacy-page", "part"],
      ["guard", "part"],
      ["sign-in", "part"],
      ["google-request", "step"],
    ]);
    expect(h.tasks.list()).toHaveLength(before + 4);
    expect(blockersOf(h, PRIVACY.title)).toEqual([]);
    expect(blockersOf(h, GUARD.title)).toEqual([]);
    expect(blockersOf(h, GOOGLE_REQUEST.title)).toEqual([PRIVACY.title]);
    expect(blockersOf(h, SIGN_IN.title).toSorted()).toEqual(
      [GOOGLE_REQUEST.title, GUARD.title].toSorted(),
    );
    const signIn = byTitle(h, SIGN_IN.title);
    const record = h.tasks.get(signIn?.id ?? "");
    expect(record).toMatchObject({
      startPolicy: "when-ready",
      shape: {
        basis: h.taskId,
        kind: "implement",
        needs_merge: [h.tasks.get(byTitle(h, GUARD.title)?.id ?? "")?.key],
      },
    });
    expect(record?.intent?.userWords).toBe(h.tasks.get(h.taskId)?.intent?.userWords);
    expect(record?.intent?.constraints).toContainEqual(
      expect.objectContaining({ kind: "free", text: expect.stringContaining("Part sign-in of") }),
    );

    // A second call files nothing new and answers the same tasks.
    const again = h.supervisor.startPlan(h.taskId);
    expect("again" in again && again.again).toBe(true);
    expect(h.tasks.list()).toHaveLength(before + 4);
  });

  it("files a plan of more than twelve parts, each waiting on the part before it", async () => {
    const parts = Array.from({ length: 30 }, (_, index) => ({
      id: `piece-${index + 1}`,
      title: `Build piece ${index + 1}`,
      goal: `Build piece ${index + 1} of the Gemini sign-in.`,
      needs: index ? [{ on: `piece-${index}` }] : [],
    }));
    const h = await plannerWithPlanCard({ parts });
    const shown = strip(h.plan.body);
    for (const part of parts) expect(shown).toContain(`<strong>${part.title}</strong>`);
    const before = h.tasks.list().length;
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();

    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    expect(started.filed.map((entry) => entry.id)).toEqual(parts.map((part) => part.id));
    expect(h.tasks.list()).toHaveLength(before + parts.length);
    expect(blockersOf(h, "Build piece 1")).toEqual([]);
    expect(blockersOf(h, "Build piece 30")).toEqual(["Build piece 29"]);
  });

  // The approved plan's picture of done: approving with "drop part 2" files only parts 1 and 3
  // and the step, in one write, with no wait on part 2 left behind.
  it("drops a part by the approval's words and hands its needs on, leaving no wait on it", async () => {
    const h = await plannerWithPlanCard({
      parts: [
        {
          id: "part-1",
          title: "Keep each part's needs",
          goal: "Plan cards declare parts.",
          needs: [],
        },
        {
          id: "part-2",
          title: "Show the chain on the plan card",
          goal: "Draw the chain.",
          needs: [{ on: "part-1" }],
        },
        {
          id: "part-3",
          title: "Teach the planner the chain",
          goal: "Served words.",
          needs: [{ on: "part-2", moment: "merged" }],
        },
      ],
      required_actions: [{ ...GOOGLE_REQUEST, prerequisites: ["part-2"] }],
    });
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    const started = h.supervisor.startPlan(h.taskId, { changes: [{ id: "part-2", drop: true }] });
    if ("refused" in started) throw new Error(started.refused);
    expect(started.filed.map((entry) => entry.id)).toEqual(["part-1", "part-3", "google-request"]);
    expect(started.left).toEqual([{ id: "part-2", why: "dropped by the approval's words" }]);
    expect(byTitle(h, "Show the chain on the plan card")).toBeUndefined();
    expect(blockersOf(h, "Teach the planner the chain")).toEqual(["Keep each part's needs"]);
    expect(blockersOf(h, GOOGLE_REQUEST.title)).toEqual(["Keep each part's needs"]);
    // The dropped part's merged moment carries on to the need it handed over.
    const part1 = h.tasks.get(byTitle(h, "Keep each part's needs")?.id ?? "");
    expect(
      h.tasks.get(byTitle(h, "Teach the planner the chain")?.id ?? "")?.shape?.needs_merge,
    ).toEqual([part1?.key]);
  });

  it("files nothing when a change leaves a cycle", async () => {
    const h = await plannerWithPlanCard(CHAIN);
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    const before = h.tasks.list().length;
    const refused = h.supervisor.startPlan(h.taskId, {
      changes: [{ id: "guard", needs: [{ on: "sign-in", moment: "approved" }] }],
    });
    expect(refused).toEqual({ refused: expect.stringContaining("cycle") });
    expect(h.tasks.list()).toHaveLength(before);
    expect(h.tasks.get(h.taskId)?.delivery?.requiredActionOffer?.chain?.filed).toBeUndefined();
  });

  // The live plan-chain evaluation: a first mate that could not read the declared part ids
  // guessed one, was refused, and filed the parts by hand.
  it("shows the declared parts on the plan's read, and a change naming no declared id lists them", async () => {
    const h = await plannerWithPlanCard(CHAIN);
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    const read = queryTasks(h.tasks, { key: h.tasks.get(h.taskId)?.key }).rows[0];
    expect(read?.plan_parts?.map((part) => part.id)).toEqual(["privacy-page", "guard", "sign-in"]);
    const before = h.tasks.list().length;
    const refused = h.supervisor.startPlan(h.taskId, { changes: [{ id: "part-1", drop: true }] });
    expect(refused).toEqual({
      refused:
        "changes names part-1, which the plan card did not declare; it declared privacy-page, guard, sign-in, google-request. A new part needs the captain's word on a card first.",
    });
    expect(h.tasks.list()).toHaveLength(before);
  });

  // INF-7341's own approval: a part only for one answer, and the careful answer naming parts.
  it("files a part with a when only for its answer, include files it anyway, and careful parts are Careful", async () => {
    const PHONE = {
      id: "phone",
      title: "Show the chain on the phone",
      goal: "The phone draws the chain.",
      when: { question: "show-chain", values: ["draw"] },
      needs: [{ on: "guard" }],
    };
    const h = await plannerWithPlanCard({ parts: [GUARD, PHONE], required_actions: [] });
    h.supervisor.cardActions.act(h.plan.id, "build", "chrome", {
      answers: [
        { name: "show-chain", values: ["list"], changed: true },
        { name: "careful", values: ["guard"], changed: true },
      ],
    });
    await tick();
    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    expect(started.filed.map((entry) => entry.id)).toEqual(["guard"]);
    expect(started.left).toEqual([
      { id: "phone", why: "only when show-chain is draw; the captain answered list" },
    ]);
    expect(h.tasks.policiesOf(h.tasks.get(byTitle(h, GUARD.title)?.id ?? ""))?.rigor.value).toBe(
      "reviewed",
    );

    const h2 = await plannerWithPlanCard({ parts: [GUARD, PHONE], required_actions: [] });
    h2.supervisor.cardActions.act(h2.plan.id, "build", "chrome", {
      answers: [{ name: "show-chain", values: ["list"], changed: true }],
    });
    await tick();
    const included = h2.supervisor.startPlan(h2.taskId, {
      changes: [{ id: "phone", include: true }],
    });
    if ("refused" in included) throw new Error(included.refused);
    expect(included.filed.map((entry) => entry.id)).toEqual(["guard", "phone"]);
    expect(
      h2.tasks.policiesOf(h2.tasks.get(byTitle(h2, GUARD.title)?.id ?? ""))?.rigor.value,
    ).not.toBe("reviewed");
  });

  // The captain's choice on the plan chain's review: a part needing approved work in another
  // project waits for that work's merge, then starts.
  it("holds a part needing approved work in another project until that work merges", async () => {
    const h = await plannerWithPlanCard({ parts: [GUARD], required_actions: [] });
    const site = h.repos.ensurePersonal(scratchDir("plan-site-"));
    await h.planCard({
      parts: [
        GUARD,
        {
          id: "site",
          title: "Link the sign-in from the site",
          goal: "The site links it.",
          repo: site.name,
          needs: [{ on: "guard" }],
        },
      ],
      required_actions: [],
    });
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    const guard = h.tasks.get(byTitle(h, GUARD.title)?.id ?? "");
    const linked = h.tasks.get(byTitle(h, "Link the sign-in from the site")?.id ?? "");
    expect(linked).toMatchObject({ repoId: site.id, shape: { needs_merge: [guard?.key] } });
    expect(linked?.shape?.start_at_approval).toBeUndefined();
    expect(h.tasks.graph.waitingOn(linked?.id ?? "").map((row) => row.id)).toEqual([guard?.id]);
  });

  // INF-7341's approved plan, part 3, the captain's pick "Yes, the app draws it from what the
  // card declares": the plan card shows when each part and step starts, worded where it is
  // drawn, by the rule the graph starts the filed parts by (docs/task-graph.md, "A part that
  // starts at approval").
  describe("the plan card's strip of when each part and step starts", () => {
    const shownBody = (h: Awaited<ReturnType<typeof plannerWithPlanCard>>) =>
      h.cardStore.listOpen().find((card) => card.taskId === h.taskId)?.body ?? "";
    const batchedProject = async (h: Awaited<ReturnType<typeof plannerWithPlanCard>>) => {
      const { repo } = await h.repos.setup({ kind: "init", name: "meter" });
      return h.repos.configure(repo.id, {
        origin: "https://github.com/o/meter.git",
        delivery: "queue-pr",
      });
    };
    type Harness = Awaited<ReturnType<typeof plannerWithPlanCard>>;
    // The captain approves the plan and the first mate's start_plan files it: each part's task by
    // its declared id.
    const fileChain = async (h: Harness) => {
      h.supervisor.cardActions.act(h.plan.id, "build");
      await tick();
      const started = h.supervisor.startPlan(h.taskId);
      if ("refused" in started) throw new Error(started.refused);
      return new Map(started.filed.map((entry) => [entry.id, entry.task.id]));
    };
    // Which filed parts the graph's ready query would start now, or a gate sweep already started.
    const startsNow = (h: Harness, filed: Map<string, string>) => {
      const ready = new Set(h.tasks.graph.listReady().map((row) => row.id));
      return [...filed]
        .filter(([, id]) => ready.has(id) || h.tasks.get(id)?.status === "active")
        .map(([part]) => part);
    };
    const approveMerge = (h: Harness, id: string) =>
      seedDelivery(h.tasks, id, {
        mergeAuthorization: {
          version: 1,
          id: `approval-${id}`,
          generation: 1,
          issuer: "captain",
          at: 1,
          card: { id: "merge-card", offerId: "offer-1", actionId: "merge" },
          target: {
            repoId: h.tasks.get(id)?.repoId ?? "",
            host: "github.com",
            owner: "o",
            name: "meter",
            branch: `inf/${id}`,
            delivery: "direct-pr",
            method: "squash",
          },
          approvedHead: "0f3c9a1e4b7d2c6a8e5f1b3d9c7a2e4f6b8d0c1a",
          proceedWithOpen: false,
          status: "standing",
          lineage: [],
        },
      });
    const merge = (h: Harness, id: string) =>
      h.tasks.close(id, { status: "done", reason: "merged", actor: "host" });
    // A part the ready query lists starts on its approved base, as the start path records it.
    const startOnApproval = (h: Harness, id: string) => {
      const base = h.tasks.graph.approvedBase(h.tasks.get(id) as never);
      if (!base) throw new Error("the part has no approved base to start on");
      h.tasks.placement.setBuiltOn(id, {
        task: base.task.key,
        branch: base.branch,
        head: base.head,
      });
    };

    it("draws each part's and step's start after the plan's words, by the rule the graph starts them by", async () => {
      const h = await plannerWithPlanCard(CHAIN);
      const body = shownBody(h);
      // INF-7986's plan, the captain's pick "After the plan's questions, before its folded
      // sections": a body with nothing folded at its end gets the strip after its last words,
      // and the captain's steps beside it.
      expect(body.startsWith("<p>Part 1 adds the guard.")).toBe(true);
      expect(body).toContain('once Google answers.</p><section class="inf-plan-parts"');
      expect(body).toContain('</section><section class="inf-plan-steps" data-inf-plan-steps>');
      expect(lines(strip(body))).toEqual([
        "When each part and step starts",
        "Starts when you approve this plan",
        "Starts when you approve this plan",
        "Starts after all of these:",
        "you finish “Ask Google to verify the app's sign-in”",
        "part 2 merges",
        "Asks you after part 1 merges",
      ]);
      expect(strip(body)).toContain(`<strong>${SIGN_IN.title}</strong>`);
      expect(strip(body)).toContain(`<strong>${STEP.title}</strong>`);
      // INF-7986's plan asks the chart's legend words: this chart draws only waits.
      expect(chartKey(body)).toEqual(["Waits for"]);
      // The same facts in another language, as the Mac and the phone word them.
      expect(lines(inLanguage("de", () => wordSaidMarks(strip(body)))).slice(3)).toEqual([
        "Startet, sobald all das erledigt ist:",
        "du „Ask Google to verify the app's sign-in“ erledigt hast",
        "Teil 2 zusammengeführt ist",
        "Fragt dich, sobald Teil 1 zusammengeführt ist",
      ]);
      // INF-7986's plan, the captain's pick "A Gantt chart, each part a bar across moments": each
      // row's bar, all one length, starts where its last wait clears. The privacy page and the
      // guard start at once, the step when the privacy page merges, and the sign-in when the step
      // is done, so the chart is three bars long and the rows run in that order.
      const bars = [
        ...body.matchAll(
          /<li data-inf-plan-part="([^"]*)".*?<i class="inf-gantt-bar[^"]*" style="inset-inline-start: ([^;]*);/g,
        ),
      ].map((row) => [row[1], row[2]]);
      expect(bars).toEqual([
        ["privacy-page", "0%"],
        ["guard", "0%"],
        ["google-request", "33.33%"],
        ["sign-in", "66.67%"],
      ]);

      // What start_plan files starts at exactly those moments.
      const filed = await fileChain(h);
      const step = h.steps()[0];
      if (!step) throw new Error("the plan's step filed no task");
      const stepCard = () => h.cardStore.listOpen().find((shown) => shown.taskId === step.id);
      h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
      await h.supervisor.watch.sweepGates(Date.now());
      expect(startsNow(h, filed)).toEqual(["privacy-page", "guard"]);
      expect(stepCard()).toBeUndefined();
      merge(h, filed.get("privacy-page") as string);
      await h.supervisor.watch.sweepGates(Date.now());
      expect(stepCard()?.title).toBe(STEP.title);
      approveMerge(h, filed.get("guard") as string);
      expect(startsNow(h, filed)).not.toContain("sign-in");
      merge(h, filed.get("guard") as string);
      expect(startsNow(h, filed)).not.toContain("sign-in");
      expect(h.tasks.graph.waitingOn(filed.get("sign-in") as string).map((row) => row.id)).toEqual([
        step.id,
      ]);
    });

    it("reads every need as its merge on a project that does not merge in batches, and a part's condition by its option's words", async () => {
      const h = await plannerWithPlanCard({ parts: [GUARD], required_actions: [] });
      const site = h.repos.ensurePersonal(scratchDir("plan-strip-site-"));
      await h.planCard({
        body: '<p>Two parts.</p><fieldset data-inf-options-only><legend>Show it on the phone?</legend><label><input type="radio" name="show-chain" value="draw" data-inf-recommended> Yes, the phone draws it</label><label><input type="radio" name="show-chain" value="list"> No</label></fieldset>',
        parts: [
          GUARD,
          {
            id: "site",
            title: "Link the sign-in from the site",
            goal: "The site links it.",
            repo: site.name,
            needs: [{ on: "guard" }],
          },
          {
            id: "phone",
            title: "Show the chain on the phone",
            goal: "The phone draws the chain.",
            when: { question: "show-chain", values: ["draw"] },
            needs: [{ on: "guard" }],
          },
        ],
        required_actions: [],
      });
      expect(lines(strip(shownBody(h))).slice(1)).toEqual([
        "Starts when you approve this plan",
        "Starts after part 1 merges",
        "Starts after part 1 merges",
        "Only if you choose “Yes, the phone draws it”",
      ]);

      // Off batched pull requests the graph holds both until the guard merges, approved or not.
      const filed = await fileChain(h);
      expect(startsNow(h, filed)).toEqual(["guard"]);
      approveMerge(h, filed.get("guard") as string);
      expect(startsNow(h, filed)).toEqual(["guard"]);
      merge(h, filed.get("guard") as string);
      // The phone part is filed only for its answer, and the captain chose none.
      expect(startsNow(h, filed)).toEqual(["site"]);
    });

    it("on batched pull requests starts a part at one approval only when that need's chain carries the others", async () => {
      const h = await plannerWithPlanCard({ parts: [GUARD], required_actions: [] });
      const meter = await batchedProject(h);
      const part = (id: string, needs: { on: string; moment?: "merged" }[]) => ({
        id,
        title: `Build the ${id} piece`,
        goal: `The ${id} piece works.`,
        repo: meter.name,
        needs,
      });
      await h.planCard({
        parts: [
          part("store", []),
          part("sync", []),
          part("screen", [{ on: "store" }, { on: "sync" }]),
          part("export", [{ on: "screen" }]),
          part("share", [{ on: "store" }, { on: "export" }]),
        ],
        required_actions: [],
      });
      expect(lines(strip(shownBody(h))).slice(1)).toEqual([
        "Starts when you approve this plan",
        "Starts when you approve this plan",
        "Starts after all of these, once all but one of those approved to merge have merged:",
        "part 1 is approved to merge",
        "part 2 is approved to merge",
        "Starts after part 3 is approved to merge",
        "Starts after all of these:",
        "part 1 is approved to merge",
        "part 4 is approved to merge",
      ]);
      // The screen's bar starts where one of its needs is approved and the other merged, never at
      // both approvals, which the graph refuses: store and sync at 0, the screen at 1, the export
      // at its approval 1.6 and the share at 2.2, on a chart 3.2 long.
      const bars = [
        ...shownBody(h).matchAll(
          /<li data-inf-plan-part="([^"]*)".*?<i class="inf-gantt-bar[^"]*" style="inset-inline-start: ([^;]*);/g,
        ),
      ].map((row) => [row[1], row[2]]);
      expect(bars).toEqual([
        ["store", "0%"],
        ["sync", "0%"],
        ["screen", "31.25%"],
        ["export", "50%"],
        ["share", "68.75%"],
      ]);
      expect(chartKey(shownBody(h))).toEqual(["Waits for", "Approved to merge"]);

      const filed = await fileChain(h);
      const id = (part: string) => filed.get(part) as string;
      expect(startsNow(h, filed)).toEqual(["store", "sync"]);
      approveMerge(h, id("store"));
      approveMerge(h, id("sync"));
      // Both approved, neither merged: the screen still waits, as its all-but-one lead says.
      expect(startsNow(h, filed)).toEqual(["store", "sync"]);
      merge(h, id("sync"));
      expect(startsNow(h, filed)).toEqual(["store", "screen"]);
      startOnApproval(h, id("screen"));
      approveMerge(h, id("screen"));
      expect(startsNow(h, filed)).toEqual(["store", "screen", "export"]);
      startOnApproval(h, id("export"));
      expect(startsNow(h, filed)).not.toContain("share");
      approveMerge(h, id("export"));
      // The export's branch carries the store's through the screen, so the share starts at the
      // export's approval while the store is still approved and unmerged.
      expect(h.tasks.get(id("store"))?.status).toBe("open");
      expect(startsNow(h, filed)).toEqual(["store", "screen", "export", "share"]);
    });

    it("on batched pull requests carries an existing task's approved work through what is built on it", async () => {
      const h = await plannerWithPlanCard({ parts: [GUARD], required_actions: [] });
      const meter = await batchedProject(h);
      const existing = (id: string, title: string) =>
        seedTask(h.tasks, {
          id,
          title,
          status: "queued",
          repoId: meter.id,
          shape: { kind: "implement" },
        });
      const api = existing("api", "Add the export API");
      const docs = existing("docs", "Document the export API");
      const audit = existing("audit", "Audit the export API");
      approveMerge(h, api.id);
      approveMerge(h, docs.id);
      approveMerge(h, audit.id);
      h.tasks.placement.setBuiltOn(docs.id, {
        task: api.key,
        branch: "inf/api",
        head: "0f3c9a1e4b7d2c6a8e5f1b3d9c7a2e4f6b8d0c1a",
      });
      const part = (id: string, needs: { on: string }[]) => ({
        id,
        title: `Build the ${id} piece`,
        goal: `The ${id} piece works.`,
        repo: meter.name,
        needs,
      });
      await h.planCard({
        parts: [
          part("client", [{ on: api.key }]),
          part("panel", [{ on: api.key }, { on: "client" }]),
          part("guide", [{ on: api.key }, { on: docs.key }]),
          part("summary", [{ on: api.key }, { on: audit.key }]),
        ],
        required_actions: [],
      });
      expect(lines(strip(shownBody(h))).slice(1)).toEqual([
        `Starts after ${api.key} “Add the export API” is approved to merge`,
        "Starts after all of these:",
        `${api.key} “Add the export API” is approved to merge`,
        "part 1 is approved to merge",
        "Starts after all of these:",
        `${api.key} “Add the export API” is approved to merge`,
        `${docs.key} “Document the export API” is approved to merge`,
        "Starts after all of these, once all but one of those approved to merge have merged:",
        `${api.key} “Add the export API” is approved to merge`,
        `${audit.key} “Audit the export API” is approved to merge`,
      ]);
      // Nothing carries the audit's work, so the chart draws the summary where the API is approved
      // and the audit merged, the audit's row saying it merges: at 1 on a chart 2.2 long, the
      // panel's bar ending it.
      const body = shownBody(h);
      expect(body).toContain(`>${audit.key} “Audit the export API” merges</span></div>`);
      expect(body).toMatch(
        /<li data-inf-plan-part="summary".*?<i class="inf-gantt-bar[^"]*" style="inset-inline-start: 45.45%;/,
      );

      const filed = await fileChain(h);
      const id = (piece: string) => filed.get(piece) as string;
      // The guide starts at the docs' approval, whose branch carries the API's.
      expect(startsNow(h, filed)).toEqual(["client", "guide"]);
      startOnApproval(h, id("client"));
      approveMerge(h, id("client"));
      // The client's branch carries the API's, so the panel starts at the client's approval.
      expect(startsNow(h, filed)).toEqual(["client", "panel", "guide"]);
    });

    // The second review of INF-7986's chart: lines from two parts that clear at one place step
    // apart, and each still reaches the bar it starts, from its own lane to the bar's start.
    it("joins each of several waits that clear together to the bar they start", async () => {
      const piece = (id: string, needs: { on: string }[]) => ({
        id,
        title: `Build the ${id} piece`,
        goal: `The ${id} piece works.`,
        needs,
      });
      const h = await plannerWithPlanCard({
        parts: [
          piece("store", []),
          piece("sync", []),
          piece("screen", [{ on: "store" }, { on: "sync" }]),
        ],
        required_actions: [],
      });
      // The row's track, after its words.
      const row =
        shownBody(h).split('<li data-inf-plan-part="screen"')[1]?.split("</li></ol>")[0] ?? "";
      const lanes = [
        ...row.matchAll(/class="inf-gantt-v inf-gantt-to" style="inset-inline-start: ([^"]+)"/g),
      ].map((hit) => hit[1]);
      // Both waits clear where the two parts end, at 1 on a chart 2 long.
      expect(lanes).toEqual([
        "max(calc(0% + 2px), calc(50% + -2px))",
        "max(calc(0% + 2px), calc(50% + -6px))",
      ]);
      for (const lane of lanes)
        expect(row).toContain(
          `<i class="inf-gantt-h" style="inset-inline-start: ${lane}; inline-size: calc(50% - ${lane})"></i>`,
        );
      expect(row).toMatch(/<i class="inf-gantt-bar" style="inset-inline-start: 50%;/);
    });

    // The second review of INF-7986's chart: the graph clears a finished task's wait before it
    // files the part, so neither a part nor a step waiting on one starts later than approval.
    it("starts a part and a step that wait on a finished task where the captain approves", async () => {
      const h = await plannerWithPlanCard({ parts: [GUARD], required_actions: [] });
      const meter = await batchedProject(h);
      const api = seedTask(h.tasks, {
        id: "api",
        title: "Add the export API",
        status: "queued",
        repoId: meter.id,
        shape: { kind: "implement" },
      });
      const docs = seedTask(h.tasks, {
        id: "docs",
        title: "Document the export API",
        status: "queued",
        repoId: meter.id,
        shape: { kind: "implement" },
      });
      merge(h, api.id);
      merge(h, docs.id);
      await h.planCard({
        parts: [
          {
            id: "client",
            title: "Build the client",
            goal: "The client works.",
            repo: meter.name,
            needs: [{ on: api.key }, { on: docs.key }],
          },
        ],
        required_actions: [{ ...GOOGLE_REQUEST, prerequisites: [api.key] }],
      });
      const body = shownBody(h);
      // The third review: the part and the step share the one row of their wait on the same task.
      const outsideRows = [...body.matchAll(/<li data-inf-plan-outside>.*?<\/li>/g)].map(
        (hit) => hit[0],
      );
      expect(outsideRows).toHaveLength(2);
      expect(outsideRows.filter((row) => row.includes(api.key))).toHaveLength(1);
      expect(outsideRows.filter((row) => row.includes(docs.key))).toHaveLength(1);
      // Both waits clear at approval, so each line leaves its own mark there, on the track.
      const lanes = [
        ...body.matchAll(/class="inf-gantt-v[^"]*" style="inset-inline-start: ([^"]+)"/g),
      ];
      expect(lanes.length).toBeGreaterThan(0);
      for (const lane of lanes) expect(lane[1]).toBe("0%");
      expect(body).toContain(`>${api.key} “Add the export API” merges</span></div>`);
      expect(body).toMatch(
        /<li data-inf-plan-part="client".*?<i class="inf-gantt-bar[^"]*" style="inset-inline-start: 0%;/,
      );
      expect(body).toMatch(
        new RegExp(
          `<li data-inf-plan-part="${GOOGLE_REQUEST.id}" data-inf-plan-step>.*?<i class="inf-gantt-bar[^"]*" style="inset-inline-start: 0%;`,
        ),
      );
      const filed = await fileChain(h);
      expect(startsNow(h, filed)).toEqual(["client"]);
    });

    it("reads a need on an earlier plan's step as the captain finishing it", async () => {
      const h = await plannerWithPlanCard();
      h.supervisor.cardActions.act(h.plan.id, "build");
      await tick();
      const [step] = stepsOf(h.supervisor.startPlan(h.taskId));
      const { taskId } = await h.supervisor.intake.commission({
        title: "Plan the Gemini models list",
        intent: {
          ...intentOf("plan the Gemini models list"),
          constraints: [{ kind: "read-only" }],
        },
      });
      await tick();
      await bindTool(EMIT_CARD_TOOL, h.specs.at(-1) as CrewmateSpec).run({
        id: "models-plan",
        title: "List the Gemini models once the sign-in is verified",
        body: "<p>One part, after your request to Google.</p>",
        actions: [
          { id: "abandon", label: "Abandon" },
          { id: "build", label: "Approve and build", default: true },
        ],
        parts: [
          {
            id: "models",
            title: "List the Gemini models",
            goal: "List them.",
            needs: [{ on: step?.key ?? "" }],
          },
        ],
      } as never);
      const body = h.cardStore.listOpen().find((card) => card.taskId === taskId)?.body ?? "";
      expect(lines(strip(body)).slice(1)).toEqual([
        "Starts after you finish “Ask Google to verify the app's sign-in”",
      ]);
    });

    it("draws nothing on a plan card that declares no parts", async () => {
      const h = await plannerWithPlanCard();
      expect(shownBody(h)).not.toContain("inf-plan-parts");
    });
  });

  it.each([
    [
      "a cycle",
      [
        { ...GUARD, needs: [{ on: "sign-in" }] },
        { ...SIGN_IN, needs: [{ on: "guard" }] },
      ],
      "the needs form a cycle: guard -> sign-in -> guard",
    ],
    [
      "an unresolved need",
      [{ ...GUARD, needs: [{ on: "pi-release" }] }],
      "part guard needs pi-release, which is no part, step or task",
    ],
    [
      "an unknown project",
      [{ ...GUARD, repo: "lighthouse" }],
      "part guard names project lighthouse, which is not a project here",
    ],
    [
      "a part with no needs",
      [{ id: "guard", title: GUARD.title, goal: GUARD.goal }],
      "parts 0.needs: Invalid input",
    ],
  ])("refuses a plan card whose parts hold %s and keeps nothing", async (_what, parts, words) => {
    const h = await plannerWithPlanCard();
    const kept = h.tasks.get(h.taskId)?.delivery?.requiredActionOffer;
    await expect(h.planCard({ parts, required_actions: [GOOGLE_REQUEST] })).rejects.toThrow(words);
    expect(h.tasks.get(h.taskId)?.delivery?.requiredActionOffer).toEqual(kept);
  });

  it("refuses a part that needs its own plan", async () => {
    const h = await plannerWithPlanCard();
    const key = h.tasks.get(h.taskId)?.key ?? "";
    await expect(
      h.planCard({ parts: [{ ...GUARD, needs: [{ on: key }] }], required_actions: [] }),
    ).rejects.toThrow(`part guard needs ${key}, which is this plan`);
  });

  // The captain's choice on the plan chain's review: "this should behave as if i clicked
  // \"approve and build\" on the original card where i pressed \"save\"".
  describe("a saved plan's build", () => {
    /** A plan saved with Save and defer, its saved build filed and the first mate's seat hooked. */
    async function saved(declared: Record<string, unknown>, cannot?: string) {
      const h = await plannerWithPlanCard(declared);
      h.supervisor.cardActions.act(h.plan.id, "defer");
      await tick();
      const build = h.supervisor.intake.plan({
        title: "Build the saved plan: Gemini sign-in",
        intent: intentOf("plan a Google sign-in for Gemini plans"),
        shape: { kind: "implement", basis: h.taskId },
      });
      h.supervisor.setFirstmateHooks({
        notifyOp: (wake, origin, ref) =>
          h.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref),
        firstmateCannotAnswer: () => cannot,
        retryConverse: vi.fn(),
      });
      h.inbox.ack(h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id));
      const wakes = () => h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.facts);
      return { ...h, build, wakes };
    }
    const TWO_PARTS = { parts: [PRIVACY, GUARD], required_actions: [] };

    it("gives way to the parts the first mate's start_plan files on the captain's Start", async () => {
      const h = await saved(TWO_PARTS);
      const waiter = h.supervisor.intake.plan({
        title: "Announce the sign-in",
        intent: intentOf("announce it"),
        blockedBy: [h.build.id],
      });
      const release = h.supervisor.intake.plan({
        title: "Release the sign-in",
        intent: intentOf("release it once it merges"),
        blockedBy: [h.build.id],
        shape: { needs_merge: [h.build.key ?? h.build.id] },
      });
      expect(h.supervisor.hostOps.runTaskOp(h.build.id, "start-task")).toBeUndefined();
      await tick();
      const [row] = h.inbox.allFor(FIRSTMATE_RECIPIENT);
      expect(row?.facts).toMatchObject({
        kind: "captain-start",
        task: { id: h.build.id },
        savedPlan: { id: h.taskId, key: h.tasks.get(h.taskId)?.key },
      });

      const started = h.supervisor.startPlan(h.taskId);
      if ("refused" in started) throw new Error(started.refused);
      expect(started.replaced.map((task) => task.id)).toEqual([h.build.id]);
      const privacy = byTitle(h, PRIVACY.title);
      // Work another task carries on closes done through it.
      expect(h.tasks.get(h.build.id)).toMatchObject({ status: "done", closedReason: "superseded" });
      expect(h.tasks.graph.replacementOf(h.build.id)).toBe(h.tasks.get(privacy?.id ?? "")?.key);
      // Work that waited on the saved plan now waits on every part it filed.
      expect(blockersOf(h, waiter.title).toSorted()).toEqual([GUARD.title, PRIVACY.title]);
      // Work that waited for the saved build's merge waits for every part's merge.
      expect(h.tasks.get(release.id)?.shape?.needs_merge?.toSorted()).toEqual(
        [GUARD.title, PRIVACY.title]
          .map((title) => h.tasks.get(byTitle(h, title)?.id ?? "")?.key)
          .toSorted(),
      );
      // The first mate's turn ends with no start_now, and the dropped build does not start.
      expect(h.supervisor.hostOps.firstmateTurnEnded([row?.id ?? 0], "clean")).toEqual([]);
      await tick();
      expect(h.tasks.get(h.build.id)?.status).toBe("done");
      expect(h.tasks.starts.startAttemptOf(h.build.id)).toBeUndefined();
    });

    it("treats a drag to Queued as its Start", async () => {
      const h = await saved(TWO_PARTS);
      expect(h.supervisor.hostOps.runTaskOp(h.build.id, "queue-task")).toBeUndefined();
      await tick();
      expect(h.wakes()).toEqual([
        expect.objectContaining({
          kind: "captain-start",
          move: "start",
          savedPlan: expect.anything(),
        }),
      ]);
      expect(h.tasks.get(h.build.id)).toMatchObject({ status: "open", startPolicy: "on-request" });
    });

    it("starts nothing whole while the first mate cannot answer, or when its turn files nothing", async () => {
      const h = await saved(TWO_PARTS, "your first mate is paused");
      h.supervisor.hostOps.runTaskOp(h.build.id, "start-task");
      await tick();
      expect(h.tasks.get(h.build.id)?.status).toBe("open");
      const [row] = h.inbox.allFor(FIRSTMATE_RECIPIENT);
      expect(row?.facts).toMatchObject({ kind: "captain-start", savedPlan: expect.anything() });
      h.inbox.ack([row?.id ?? 0]);
      h.supervisor.hostOps.firstmateTurnEnded([row?.id ?? 0], "clean");
      await tick();
      expect(h.tasks.get(h.build.id)?.status).toBe("open");
      expect(h.tasks.starts.startAttemptOf(h.build.id)).toBeUndefined();
      expect(h.wakes()).toEqual([
        expect.objectContaining({
          kind: "plan-unfiled",
          savedBuild: expect.objectContaining({ id: h.build.id }),
        }),
      ]);
    });

    it("keeps its Start on a plan of steps alone, whose steps do not build the plan", async () => {
      const h = await saved({ required_actions: [GOOGLE_REQUEST] });
      h.supervisor.hostOps.runTaskOp(h.build.id, "start-task");
      await tick();
      const [row] = h.inbox.allFor(FIRSTMATE_RECIPIENT);
      expect(row?.facts).toMatchObject({ kind: "captain-start", task: { id: h.build.id } });
      expect(row?.facts).not.toHaveProperty("savedPlan");
      const started = h.supervisor.startPlan(h.taskId);
      if ("refused" in started) throw new Error(started.refused);
      expect(started.replaced).toEqual([]);
      expect(started.standing.map((task) => task.id)).toEqual([h.build.id]);
      expect(h.supervisor.hostOps.pendingStarts.has(h.build.id)).toBe(true);
    });

    it("stays open and unstarted when the close rule holds it, and the answer lists it", async () => {
      const h = await saved(TWO_PARTS);
      h.supervisor.intake.plan({
        title: "Draft the sign-in copy",
        intent: intentOf("draft it"),
        parent: h.build.id,
      });
      const waiter = h.supervisor.intake.plan({
        title: "Announce the sign-in",
        intent: intentOf("announce it"),
        blockedBy: [h.build.id],
      });
      h.supervisor.hostOps.runTaskOp(h.build.id, "start-task");
      await tick();
      const started = h.supervisor.startPlan(h.taskId);
      if ("refused" in started) throw new Error(started.refused);
      expect(started.replaced).toEqual([]);
      expect(started.standing.map((task) => task.id)).toEqual([h.build.id]);
      expect(h.tasks.get(h.build.id)?.status).toBe("open");
      // Its waits stay where they are, on the build.
      expect(blockersOf(h, waiter.title)).toEqual([h.build.title]);
      // Its Start ends: starting it whole would build the plan beside its parts.
      expect(h.supervisor.hostOps.pendingStarts.has(h.build.id)).toBe(false);
      const [row] = h.inbox.allFor(FIRSTMATE_RECIPIENT);
      expect(h.supervisor.hostOps.firstmateTurnEnded([row?.id ?? 0], "clean")).toEqual([]);
      await tick();
      expect(h.tasks.get(h.build.id)).toMatchObject({ status: "open", startedAt: null });
      expect(h.tasks.starts.startAttemptOf(h.build.id)).toBeUndefined();
    });

    it("is named in the Start's wake only while its plan's parts are unfiled", async () => {
      const h = await plannerWithPlanCard({ parts: [GUARD], required_actions: [] });
      h.supervisor.cardActions.act(h.plan.id, "build");
      await tick();
      const started = h.supervisor.startPlan(h.taskId);
      if ("refused" in started) throw new Error(started.refused);
      const later = h.supervisor.intake.plan({
        title: "Polish the sign-in",
        intent: intentOf("polish it"),
        shape: { kind: "implement", basis: h.taskId },
      });
      h.supervisor.setFirstmateHooks({
        notifyOp: (wake, origin, ref) =>
          h.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref),
        firstmateCannotAnswer: () => undefined,
        retryConverse: vi.fn(),
      });
      h.inbox.ack(h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id));
      h.supervisor.hostOps.runTaskOp(later.id, "start-task");
      await tick();
      const [row] = h.inbox.allFor(FIRSTMATE_RECIPIENT);
      expect(row?.facts).toMatchObject({ kind: "captain-start", task: { id: later.id } });
      expect(row?.facts).not.toHaveProperty("savedPlan");
    });
  });

  /**
   * A wait on a later plan (INF-7341's approved plan, part 2: "a part waiting
   * on a plan that declared parts stays unstarted when that plan is answered";
   * docs/task-graph.md, "A wait on a later plan"). The waiter is the Gemini
   * plan's announcement, which needs the sign-in built, not only planned.
   */
  describe("a wait on a later plan", () => {
    async function waitingOnPlan(declared: Record<string, unknown> = CHAIN) {
      const h = await plannerWithPlanCard(declared);
      const planTask = h.tasks.get(h.taskId);
      const waiter = h.supervisor.intake.plan({
        title: "Announce the Gemini sign-in",
        intent: intentOf("announce the sign-in once it is built"),
        blockedBy: [h.taskId],
        startPolicy: "when-ready",
        shape: { kind: "implement", needs_merge: [planTask?.key ?? h.taskId] },
      });
      h.supervisor.setFirstmateHooks({
        notifyOp: (wake, origin, ref) =>
          h.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref),
        retryConverse: vi.fn(),
      });
      const sweep = () => h.supervisor.watch.sweepGates(Date.now());
      const waits = () =>
        h.inbox
          .allFor(FIRSTMATE_RECIPIENT)
          .map((row) => renderWake(row))
          .filter((line) => line.includes(`${waiter.key} "${waiter.title}" stays unstarted`));
      return { ...h, planTask, waiter, sweep, waits };
    }

    it("holds the waiter when the plan is answered, then moves its wait to each part no other part needs", async () => {
      const h = await waitingOnPlan();
      h.supervisor.cardActions.act(h.plan.id, "build");
      await tick();
      await h.sweep();
      await h.sweep();
      expect(h.tasks.get(h.taskId)?.status).toBe("done");
      expect(h.tasks.get(h.waiter.id)).toMatchObject({ status: "open", startedAt: null });
      expect(h.tasks.graph.listReady().map((row) => row.id)).not.toContain(h.waiter.id);
      // Dated from the plan's answer, as a nothing-merged wait is from its close.
      expect(queryTasks(h.tasks, { key: h.waiter.key }).rows[0]?.waiting).toMatch(
        /^Waiting for the plan's parts to be filed · since /,
      );

      const started = h.supervisor.startPlan(h.taskId);
      if ("refused" in started) throw new Error(started.refused);
      // The sign-in needs the guard, so the guard reaches the waiter through the sign-in.
      const parts = [PRIVACY, SIGN_IN].map((part) => h.tasks.get(byTitle(h, part.title)?.id ?? ""));
      expect(
        started.carried.map(({ waiter, to }) => [waiter.id, to.map((part) => part.id)]),
      ).toEqual([[h.waiter.id, parts.map((part) => part?.id)]]);
      expect(blockersOf(h, h.waiter.title).toSorted()).toEqual(
        [PRIVACY.title, SIGN_IN.title].toSorted(),
      );
      // Its need for the plan merged becomes a need for each of those parts merged.
      expect(h.tasks.get(h.waiter.id)?.shape?.needs_merge?.toSorted()).toEqual(
        parts.map((part) => part?.key).toSorted(),
      );
      expect(h.tasks.timeline(h.waiter.id)).toContainEqual(
        expect.objectContaining({
          kind: "unlinked",
          data: expect.objectContaining({ fromId: h.taskId }),
        }),
      );
      await h.sweep();
      expect(h.tasks.get(h.waiter.id)?.startedAt).toBeNull();
      expect(h.waits()).toEqual([]);
    });

    it("tells the first mate once when the plan files nothing, and its start_now still starts the waiter", async () => {
      const h = await waitingOnPlan();
      h.supervisor.cardActions.act(h.plan.id, "abandon");
      await tick();
      // The first mate's turn on the plan's close comes first: that turn may file the parts.
      await h.sweep();
      expect(h.waits()).toEqual([]);
      h.inbox.ack(h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id));
      await h.sweep();
      await h.sweep();
      expect(h.waits()).toHaveLength(1);
      expect(h.waits()[0]).toContain(
        `it waits on plan ${h.planTask?.key} "${h.planTask?.title}", whose declared parts (${PRIVACY.title}, ${GUARD.title}, ${SIGN_IN.title}) were never filed.`,
      );
      expect(h.tasks.get(h.waiter.id)).toMatchObject({ status: "open", startedAt: null });

      await h.supervisor.starts.startQueuedNow(h.waiter.id);
      await tick();
      expect(h.tasks.get(h.waiter.id)?.startedAt).not.toBeNull();
    });

    it("tells the first mate once when the approval drops every part", async () => {
      const h = await waitingOnPlan({ parts: [GUARD], required_actions: [] });
      h.supervisor.cardActions.act(h.plan.id, "build");
      await tick();
      const started = h.supervisor.startPlan(h.taskId, { changes: [{ id: "guard", drop: true }] });
      if ("refused" in started) throw new Error(started.refused);
      expect(started.carried).toEqual([]);
      h.inbox.ack(h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id));
      await h.sweep();
      await h.sweep();
      expect(h.tasks.get(h.waiter.id)).toMatchObject({ status: "open", startedAt: null });
      expect(h.waits()).toEqual([
        expect.stringContaining("whose approval filed none of its declared parts"),
      ]);
    });

    it("moves a wait linked after the parts were filed before the ready query reads it", async () => {
      const h = await waitingOnPlan({ parts: [GUARD], required_actions: [] });
      h.supervisor.cardActions.act(h.plan.id, "build");
      await tick();
      const started = h.supervisor.startPlan(h.taskId);
      if ("refused" in started) throw new Error(started.refused);
      const late = h.supervisor.intake.plan({
        title: "Write the sign-in help page",
        intent: intentOf("document the sign-in"),
        blockedBy: [h.taskId],
        startPolicy: "when-ready",
      });
      await h.sweep();
      expect(blockersOf(h, late.title)).toEqual([GUARD.title]);
      expect(h.tasks.get(late.id)?.startedAt).toBeNull();
    });

    it("keeps the wait on the plan when its only part needs the waiter, and tells the first mate once", async () => {
      const h = await waitingOnPlan({ parts: [GUARD], required_actions: [] });
      await h.planCard({
        parts: [{ ...GUARD, needs: [{ on: h.waiter.key ?? h.waiter.id }] }],
        required_actions: [],
      });
      h.supervisor.cardActions.act(h.plan.id, "build");
      await tick();
      const started = h.supervisor.startPlan(h.taskId);
      if ("refused" in started) throw new Error(started.refused);
      expect(started.carried).toEqual([]);
      expect(blockersOf(h, h.waiter.title)).toEqual([h.planTask?.title]);
      h.inbox.ack(h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id));
      await h.sweep();
      await h.sweep();
      const guard = h.tasks.get(byTitle(h, GUARD.title)?.id ?? "");
      expect(h.waits()).toEqual([
        expect.stringContaining(
          `whose filed parts (${guard?.key}) cannot take its wait without closing a cycle`,
        ),
      ]);
      expect(h.tasks.get(h.waiter.id)?.startedAt).toBeNull();
    });

    it("leaves a wait on a plan that declared no parts as it was, so the waiter starts at its answer", async () => {
      const h = await waitingOnPlan({ required_actions: [GOOGLE_REQUEST] });
      h.supervisor.cardActions.act(h.plan.id, "build");
      await tick();
      h.inbox.ack(h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id));
      await h.sweep();
      expect(h.tasks.get(h.waiter.id)?.startedAt).not.toBeNull();
      expect(h.waits()).toEqual([]);
    });
  });

  // The approved plan: a missed call after a default-choice approval wakes the first mate once.
  it("wakes the first mate once when a default-choice approval files nothing", async () => {
    const h = await plannerWithPlanCard(CHAIN);
    const reminders = () => h.ops.filter((line) => line.includes("were never filed"));
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    // While the first mate has not finished a turn on the plan's close, that turn files it.
    await h.supervisor.watch.sweepGates(Date.now());
    expect(reminders()).toEqual([]);
    h.inbox.ack(h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id));
    await h.supervisor.watch.sweepGates(Date.now());
    await h.supervisor.watch.sweepGates(Date.now());
    expect(reminders()).toHaveLength(1);
    expect(reminders()[0]).toContain(
      `parts (${PRIVACY.title}, ${GUARD.title}, ${SIGN_IN.title}) and steps for the captain (${GOOGLE_REQUEST.title}) were never filed`,
    );
    // The reminder files nothing; the first mate's call still does.
    expect(byTitle(h, GUARD.title)).toBeUndefined();
    const started = h.supervisor.startPlan(h.taskId);
    expect("filed" in started && started.filed).toHaveLength(4);
  });

  it("does not wake the first mate after another choice or words sent with the approval", async () => {
    const reminded = async (action: string, answers: unknown[]) => {
      const h = await plannerWithPlanCard(CHAIN);
      h.supervisor.cardActions.act(h.plan.id, action, "chrome", { answers });
      await tick();
      h.inbox.ack(h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id));
      await h.supervisor.watch.sweepGates(Date.now());
      return h.ops.filter((line) => line.includes("were never filed"));
    };
    expect(await reminded("defer", [])).toEqual([]);
    expect(
      await reminded("build", [
        { name: "anything_else", values: ["drop the guard"], changed: true },
      ]),
    ).toEqual([]);
  });

  it("does not send the unfiled reminder for a note-only approval (INF-8032)", async () => {
    const h = await plannerWithPlanCard(CHAIN);
    const excerpt =
      "Part 1 adds the guard. Part 2 is your request to Google. Part 3 adds the sign-in once Google answers.";
    const marked = cardNavigationParts(h.plan.body ?? "").find((part) =>
      h.plan.body?.slice(part.start).startsWith(`<p>${excerpt}`),
    );
    if (!marked) throw new Error("missing text for the Gemini sign-in plan");
    h.supervisor.cardActions.act(h.plan.id, "build", "chrome", {
      answers: [],
      notes: [
        {
          start: marked.start,
          key: marked.key,
          kind: "paragraph",
          line: 1,
          excerpt,
          comment: "Drop the guard.",
        },
      ],
    });
    await tick();
    expect(
      h.inbox
        .allFor(FIRSTMATE_RECIPIENT)
        .map((row) => renderWake(row))
        .join("\n"),
    ).toContain('the captain wrote: "Drop the guard."');
    h.inbox.ack(h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => row.id));
    await h.supervisor.watch.sweepGates(Date.now());
    expect(h.ops.filter((line) => line.includes("were never filed"))).toEqual([]);
  });
});

/**
 * INF-7341's plan, part 4, which the captain chose to build now ("Build it now,
 * as a fourth part"): a part can wait for an outside event, such as another
 * project's release, and start_plan records that wait so the part starts when
 * the event comes. Automation is the real Scheduler over a migrated store, with
 * the app's own task events as the outside event a part waits for.
 */
describe("a part that waits for an outside event", () => {
  /** A plan whose card declares `parts`, with Automation bound as at home and the outside work it waits for. */
  async function withAutomation(parts: Record<string, unknown>[]) {
    let scheduler: Scheduler | undefined;
    let store: ScheduleStore | undefined;
    let outside: { id: string; key: string } | undefined;
    const declare = () => ({
      parts: parts.map((part) =>
        part.waits_for === "outside"
          ? {
              ...part,
              waits_for: {
                integration: TASK_EVENTS_ID,
                event: TASK_CLOSED_EVENT,
                filter: { task: outside?.key },
                why: "the runtime library's release",
              },
            }
          : part,
      ),
      required_actions: [],
    });
    const h = await plannerWithPlanCard({}, (harness) => {
      const seeded = seedTask(harness.tasks, {
        id: "library-release",
        title: "Ship the runtime library release",
        status: "running",
      });
      outside = { id: seeded.id, key: seeded.key || seeded.id };
      store = new ScheduleStore(freshDatabase());
      scheduler = new Scheduler({
        store,
        notify: vi.fn(),
        broadcastEvent: () => {},
        now: () => Date.now(),
        events: withTaskEvents(harness.tasks),
        endHold: (taskId, ruleId, events) =>
          harness.supervisor.holdRules.ran(taskId, ruleId, events),
        removed: (rule) => harness.supervisor.holdRules.ruleGone(rule),
      });
      harness.supervisor.holdRules.bindRules(scheduler);
      lookOnClose(harness.tasks, scheduler);
      return declare();
    });
    if (!scheduler || !store || !outside) throw new Error("Automation is not bound");
    const rules = scheduler;
    const saved = store;
    const release = outside;
    h.supervisor.cardActions.act(h.plan.id, "build");
    await tick();
    const part = (title: string) => {
      const row = h.tasks.list().find((entry) => entry.title === title);
      if (!row) throw new Error(`${title} was not filed`);
      return h.tasks.get(row.id) ?? row;
    };
    const waiting = (taskId: string) =>
      rules.rules().filter((rule) => rule.task === taskId && rule.state !== "completed");
    const ship = async () => {
      h.tasks.close(release.id, { status: "done", reason: "finished", actor: "host" });
      await rules.settled();
      await tick();
    };
    /** The first mate's wakes saying nothing watches for a part's event any more. */
    const unwatchedWakes = () =>
      h.ops.filter((op) => op.includes("is gone, so nothing will start it"));
    /** The event each of the plan's waiting parts watches for, as declared. */
    const watched = {
      integration: TASK_EVENTS_ID,
      event: TASK_CLOSED_EVENT,
      filter: { task: release.key },
    };
    return {
      ...h,
      scheduler: rules,
      store: saved,
      release,
      watched,
      part,
      waiting,
      ship,
      unwatchedWakes,
    };
  }

  const GUARD_PART = { id: "guard", title: "Add the sign-in guard", goal: "Guard it.", needs: [] };
  const SIGN_IN_PART = {
    id: "sign-in",
    title: "Add the provider sign-in",
    goal: "Offer the sign-in once the library ships it.",
    needs: [{ on: "guard", moment: "merged" }],
    waits_for: "outside",
  };
  const DOCS_PART = {
    id: "docs",
    title: "Document the provider sign-in",
    goal: "Say how to sign in.",
    needs: [],
    waits_for: "outside",
  };

  it("is filed unstarted, and starts once the event comes and its needs are met, never before", async () => {
    const h = await withAutomation([GUARD_PART, SIGN_IN_PART, DOCS_PART]);
    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    await tick();
    expect(started.watched.map((entry) => [entry.id, entry.ok])).toEqual([
      ["sign-in", true],
      ["docs", true],
    ]);
    const docs = h.part(DOCS_PART.title);
    const [rule] = h.waiting(docs.id);
    // One rule, tied to the part, turned on without the captain: it runs once.
    expect(rule).toMatchObject({ state: "enabled", task: docs.id, spec: { kind: "event" } });
    expect(docs.gate).toEqual({
      kind: "at-time",
      reason: "the runtime library's release",
      ref: rule?.id,
    });
    expect(h.part(GUARD_PART.title).startedAt).not.toBeNull();
    expect(docs.startedAt).toBeNull();
    expect(queueWaitOf(docs, [], [])?.line).toMatch(
      /^Waiting for the runtime library's release · since /,
    );
    expect(h.part(SIGN_IN_PART.title).intent?.constraints).toContainEqual(
      expect.objectContaining({
        text: expect.stringContaining("the outside event: the runtime library's release"),
      }),
    );

    await h.supervisor.watch.sweepGates(Date.now());
    await tick();
    expect(h.part(DOCS_PART.title).startedAt).toBeNull();

    await h.ship();
    // The event lifted both waits; the docs part needs nothing else, and the sign-in still needs the guard merged.
    expect(h.part(DOCS_PART.title).gate).toBeNull();
    expect(h.part(DOCS_PART.title).startedAt).not.toBeNull();
    expect(h.part(SIGN_IN_PART.title).gate).toBeNull();
    expect(h.part(SIGN_IN_PART.title).startedAt).toBeNull();
    expect(h.waiting(docs.id)).toEqual([]);
  });

  // The plan card's strip names a part's outside event, so a part waiting only for it no longer
  // reads "Starts when you approve this plan" (the gap INF-7360's builder found); the test above
  // shows the parts start at exactly these moments.
  it("is named on the plan card's strip among the part's waits, never as a start at approval", async () => {
    const h = await withAutomation([GUARD_PART, SIGN_IN_PART, DOCS_PART]);
    expect(lines(strip(h.plan.body)).slice(1)).toEqual([
      "Starts when you approve this plan",
      "Starts after all of these:",
      "part 1 merges",
      "the runtime library's release arrives",
      "Starts after the runtime library's release arrives",
    ]);
    // The same facts in another language, as the Mac and the phone word them.
    expect(lines(inLanguage("de", () => wordSaidMarks(strip(h.plan.body)))).slice(4)).toEqual([
      "the runtime library's release da ist",
      "Startet, sobald the runtime library's release da ist",
    ]);
  });

  it("refuses a plan card whose part waits for an event Automation cannot watch", async () => {
    const h = await withAutomation([GUARD_PART]);
    await expect(
      h.planCard({
        parts: [
          {
            ...DOCS_PART,
            waits_for: { integration: "nowhere", event: "anything", why: "something" },
          },
        ],
        required_actions: [],
      }),
    ).rejects.toThrow("part docs waits for anything from nowhere, which cannot be watched");
  });

  it("files a part without its event when the approval's words clear it, and a dropped part's event goes with it", async () => {
    const h = await withAutomation([GUARD_PART, SIGN_IN_PART, DOCS_PART]);
    const started = h.supervisor.startPlan(h.taskId, {
      changes: [
        { id: "docs", waits_for: null },
        { id: "sign-in", drop: true },
      ],
    });
    if ("refused" in started) throw new Error(started.refused);
    await tick();
    expect(started.left).toEqual([
      {
        id: "sign-in",
        why: "dropped by the approval's words; its wait for the runtime library's release is not handed on",
      },
    ]);
    const docs = h.part(DOCS_PART.title);
    expect(docs.gate).toBeNull();
    expect(h.waiting(docs.id)).toEqual([]);
    expect(docs.startedAt).not.toBeNull();
  });

  it("lifts on the first mate's hold null, taking its rule away", async () => {
    const h = await withAutomation([DOCS_PART]);
    h.supervisor.startPlan(h.taskId);
    const docs = h.part(DOCS_PART.title);
    expect(h.waiting(docs.id)).toHaveLength(1);
    const lifted = await h.supervisor.holdRules.hold(docs.id, null);
    expect(lifted).toEqual({
      ok: true,
      text: `Lifted ${docs.key}'s wait for the runtime library's release; it starts once its other waits clear.`,
    });
    expect(h.part(DOCS_PART.title).gate).toBeNull();
    expect(h.waiting(docs.id)).toEqual([]);
    expect(h.unwatchedWakes()).toEqual([]);
  });

  // The captain's choice on the review of this part: when a waiting part's rule is deleted,
  // "Tell the first mate, who restores the rule or asks you".
  it("tells the first mate once when its rule is deleted, and watches again on hold with on_event", async () => {
    const h = await withAutomation([DOCS_PART]);
    h.supervisor.startPlan(h.taskId);
    const docs = h.part(DOCS_PART.title);
    const [rule] = h.waiting(docs.id);
    if (!rule) throw new Error("no rule watches for the part's event");
    h.scheduler.cancel(rule.id);
    // Its words are pinned with the other start wakes' (wakes.words.firstmate.starts.test.ts).
    expect(h.unwatchedWakes()).toHaveLength(1);
    expect(h.unwatchedWakes()[0]).toContain(`unstarted part ${docs.id} ${docs.key}`);
    expect(h.unwatchedWakes()[0]).toContain(
      `watching for ${TASK_CLOSED_EVENT} from ${TASK_EVENTS_ID} (task ${h.release.key}) is gone`,
    );
    expect(h.part(DOCS_PART.title).startedAt).toBeNull();

    const watched = await h.supervisor.holdRules.hold(docs.id, {
      until: Date.now() + 3_600_000,
      reason: "the runtime library's 1.8.0 release",
      onEvent: h.watched,
    });
    expect(watched.ok).toBe(true);
    const [again] = h.waiting(docs.id);
    // The restored watch names what the part now waits for, which its row reads after Waiting for.
    expect(h.part(DOCS_PART.title).gate).toEqual({
      kind: "at-time",
      reason: "the runtime library's 1.8.0 release",
      ref: again?.id,
    });
    expect(h.unwatchedWakes()).toHaveLength(1);
    await h.ship();
    expect(h.part(DOCS_PART.title).startedAt).not.toBeNull();
  });

  it("tells the first mate at the next start when an older build took its rule away", async () => {
    const h = await withAutomation([DOCS_PART]);
    h.supervisor.startPlan(h.taskId);
    const docs = h.part(DOCS_PART.title);
    const [rule] = h.waiting(docs.id);
    if (!rule) throw new Error("no rule watches for the part's event");
    // An older build's letGo cancels a rule tied to an unstarted task, which it never kept.
    h.store.delete(rule.id);
    // The next launch, in the app's order: Automation binds, then the first mate attaches its wakes.
    const next = reboot(
      { paths: h.paths, db: h.db, workspace: h.workspace },
      vi.fn(async () => fakeCrewmate()),
      { tasks: h.tasks, repos: h.repos },
    );
    const scheduler = new Scheduler({
      store: h.store,
      notify: vi.fn(),
      broadcastEvent: () => {},
      now: () => Date.now(),
      events: withTaskEvents(h.tasks),
      removed: (gone) => next.holdRules.ruleGone(gone),
    });
    next.holdRules.bindRules(scheduler);
    const wakes: WakeFacts[] = [];
    next.setFirstmateHooks({
      notifyOp: (wake) => {
        if (typeof wake !== "string") wakes.push(wake.facts);
      },
      notifyCaptainChoice: vi.fn(),
      retryConverse: vi.fn(),
    });
    await tick();
    expect(wakes.filter((facts) => facts.kind === "event-watch-gone")).toEqual([
      {
        kind: "event-watch-gone",
        task: { id: docs.id, key: docs.key, title: DOCS_PART.title },
        waitsFor: "the runtime library's release",
        watched: h.watched,
      },
    ]);
  });

  it("takes its rule away when the part is dropped before the event comes", async () => {
    const h = await withAutomation([DOCS_PART]);
    h.supervisor.startPlan(h.taskId);
    const docs = h.part(DOCS_PART.title);
    h.supervisor.intake.dropTask(docs.id, { reason: "the captain dropped it" });
    expect(h.waiting(docs.id)).toEqual([]);
    expect(h.unwatchedWakes()).toEqual([]);
  });
});

describe("parts on a card that is not a plan's", () => {
  it("are refused on a task that ships a change", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    await h.supervisor.intake.commission({
      title: "Add the sign-in guard",
      intent: intentOf("add the sign-in guard"),
    });
    await tick();
    const emitCard = bindTool(EMIT_CARD_TOOL, h.specs.at(-1) as CrewmateSpec);
    await expect(
      emitCard.run({
        title: "Which guard",
        body: "<p>Which guard should it be?</p>",
        actions: [
          { id: "strict", label: "Strict", default: true },
          { id: "loose", label: "Loose" },
        ],
        parts: [{ id: "guard", title: "Add the guard", goal: "Guard it.", needs: [] }],
      } as never),
    ).rejects.toThrow("parts are for an answer task's plan card");
  });
});
