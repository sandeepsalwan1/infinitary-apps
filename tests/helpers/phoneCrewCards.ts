import type { Core } from "@core/index";
import { planCardBody } from "@core/orchestrator/planPartsStrip";
import { seedTask } from "@core/tasks/seedTask";
import { cardReaderUnsafeData } from "@shared/i18n/messages.generated";
import type { RequiredAction } from "@shared/requiredActions";
import { APPROVAL_CHOICES, approvalQuestion } from "./googleMcpStandIn";

/** Puts every card away, so a part's own card is the only one the phone shows. */
export async function clearPhoneCards(core: Core): Promise<void> {
  for (const card of await core.dispatch("inf:cards:list", []))
    await core.dispatch(
      card.noteDone && !card.noteDone.closesTask ? "inf:cards:note-done" : "inf:cards:close",
      [card.id],
    );
}

/**
 * INF-6388: a decision from an unsafe data reader, a crewmate that reads
 * words anyone can write; its card says a link or request on it may come
 * from a stranger. Answers the card's title and that line.
 */
export async function raiseReaderCard(core: Core): Promise<{ title: string; line: string }> {
  await clearPhoneCards(core);
  const reading = seedTask(core.services.tasks, {
    id: "phone-reader",
    title: "Triage the waiting outside issues",
    status: "idle",
    shape: { kind: "research", deliverable: "answer", unsafe_data_reader: true },
  });
  const cards = core.services.supervisor.cards;
  const title = "Reply to issue 12?";
  cards.emitCrewmateCard(
    reading.id,
    {
      id: "reader-reply",
      title,
      body: "<p>Issue 12 asks for a reply about the meter idling on a cold start.</p>",
      actions: [
        { id: "reply", label: "Reply", default: true },
        { id: "later", label: "Not now" },
      ],
    },
    reading.title,
    "Opus 5.5",
    "on Mac mini",
  );
  cards.closeOut({ kind: "crewmate", taskId: reading.id }, "idle");
  cards.flushBroadcast();
  return { title, line: cardReaderUnsafeData() };
}

/**
 * INF-7092's approved plan: Gmail's question about a send, raised for the
 * first mate, its four choices in Google's own labels as footer buttons, to
 * check at phone width. The choices and question line are the Google
 * stand-in's. Answers the card's title, Google's question line and its buttons' ids.
 */
export function raiseGoogleQuestionCard(core: Core): {
  title: string;
  question: string;
  actions: string[];
} {
  const supervisor = core.services.supervisor;
  const question = approvalQuestion("send_message");
  const cardId = supervisor.integrationAsks.askIntegrationForFirstmate({
    id: "ia-phone-google",
    kind: "integration",
    integration: "google",
    connection: "google#1",
    place: "Google",
    action: "send_message",
    label: "Send a message",
    effect: "sends",
    signature: '["Send a message","sends"]',
    reason: "Tell Lena the invoice is paid.",
    input: JSON.stringify({ to: ["lena@ortiz-studio.com"], subject: "Invoice 2214" }),
    at: Date.now(),
    confirm: {
      message: "**Send an email** to lena@ortiz-studio.com?\n\nSubject: Invoice 2214",
      question,
      options: APPROVAL_CHOICES.map(([value, label]) => ({ value, label })),
      state: '{"tool":"send_message"}',
      asker: "Gmail",
    },
  });
  supervisor.cards.flushBroadcast();
  const card = supervisor.cards.get(cardId);
  return {
    title: card?.title ?? "",
    question,
    actions: card?.actions.map((action) => action.id) ?? [],
  };
}

/**
 * INF-4425: a decision with one required question and one the captain may
 * skip, its Default marked. Answers its title and the Default line it shows.
 */
export async function raiseDefaultCard(
  core: Core,
): Promise<{ title: string; defaultLine: string }> {
  await clearPhoneCards(core);
  const title = "Send the harbour report";
  core.services.supervisor.addFirstmateCard({
    id: "phone-default-card",
    title,
    body: `<p>The harbour report is ready once these two calls are made.</p>
              <fieldset data-inf-options-only><legend>Who reads the report?</legend>
              <label><input type="radio" name="audience" required value="crew" data-inf-recommended> The crew</label>
              <label><input type="radio" name="audience" required value="harbour"> The harbour office</label></fieldset>
              <label for="send">When should it go out?</label><select id="send" name="send" data-inf-options-only><option value="">Choose</option><option value="friday" data-inf-recommended>Friday</option><option value="monday">Monday</option></select>`,
    actions: [
      { id: "send", label: "Send the report", default: true },
      { id: "wait", label: "Not now" },
    ],
  });
  core.services.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
  core.services.supervisor.cards.flushBroadcast();
  return { title, defaultLine: "Default: Friday" };
}

/**
 * INF-7994, the captain: "careful review vs not is an orthogonal choice that
 * should not affect the technical decisions". A plan card of three parts,
 * two built only for one approach each, whose strip draws a careful review
 * tick on each part's row; the second part's planner recommends one, with
 * a reason. INF-7986's plan places the chart, then the one step only the
 * captain can do, after the plan's words and question and before its folded
 * section, as the host composes every plan card. Answers the card's title,
 * its opening sentence, each approach's words, each part's tick words, the second's recommended,
 * the step's line, the first part's title and the folded section's summary.
 */
export async function raisePlanCarefulCard(core: Core): Promise<{
  title: string;
  opening: string;
  approaches: string[];
  ticks: string[];
  step: string;
  part: string;
  fold: string;
}> {
  await clearPhoneCards(core);
  const title = "Plan: a floor for each task's disk use";
  const approaches = [
    "Pause that task's writer; a person resumes or ends it",
    "Only tell; never pause a program",
    "Cap each task's folders",
  ];
  const option = (value: string, words: string, extra = "") =>
    `<label><input type="radio" name="floor" value="${value}"${extra}> ${words}</label>`;
  const opening =
    "A task that fills the disk stops every other task. I plan a disk watch and one action at the floor.";
  const planner = `<p>${opening}</p>
    <fieldset><legend>At the floor, what should the app do?</legend>
    ${option("pause", approaches[0] ?? "", " data-inf-recommended")}
    ${option("tell", approaches[1] ?? "")}
    ${option("cap", approaches[2] ?? "")}
    ${option("other", "Something else", " data-inf-write-in")}</fieldset>`;
  const fold = "How the watch reads disk use";
  const requiredActions: RequiredAction[] = [
    {
      id: "floor",
      target: "this Mac",
      title: "Choose the disk floor",
      consequence: "The watch has no floor to act at until one is set.",
      instructions: ["Open Settings.", "Set the disk floor."],
      criterion: "Settings shows a disk floor.",
      prerequisites: [],
      completion: { kind: "manual", label: "I set it" },
    },
  ];
  const body = planCardBody(
    { tasks: core.services.tasks, repos: core.services.repos } as never,
    "phone-plan-careful",
    {
      body: `${planner}<details><summary>${fold}</summary><p>Each task's folders are measured once a minute.</p></details>`,
      requiredActions,
      planParts: [
        { id: "watch", title: "Watch each task's disk use", goal: "Watch.", needs: [] },
        {
          id: "pause",
          title: "Pause a task's writer at the floor",
          goal: "Pause.",
          when: { question: "floor", values: ["pause"] },
          review: "It stops a running program, which no test can undo for a person.",
          needs: [{ on: "watch", moment: "approved" }],
        },
        {
          id: "cap",
          title: "Cap each task's folders",
          goal: "Cap.",
          when: { question: "floor", values: ["cap"] },
          needs: [{ on: "watch", moment: "approved" }],
        },
      ],
    },
    false,
  );
  core.services.supervisor.addFirstmateCard({
    id: "phone-plan-careful",
    title,
    body,
    requiredActions,
    actions: [
      { id: "build", label: "Approve and build", default: true },
      { id: "defer", label: "Save and defer" },
    ],
  });
  core.services.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
  core.services.supervisor.cards.flushBroadcast();
  const ticks = [1, 2, 3].map((part) => `Build part ${part} with a careful review`);
  const step = `${requiredActions[0]?.title} · ${requiredActions[0]?.target}`;
  return { title, opening, approaches, ticks, step, part: "Watch each task's disk use", fold };
}

/** The crew-card fixtures the phone home raises by their command's name. */
export const CREW_CARD_FIXTURES: Record<string, (core: Core) => Promise<unknown>> = {
  "reader-card": raiseReaderCard,
  "default-card": raiseDefaultCard,
  "plan-careful-card": raisePlanCarefulCard,
};
