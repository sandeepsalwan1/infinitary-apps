import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import { afterMergeStrip, stepsWaitForMerge } from "./afterMergeStrip";

// INF-4574, the captain's yes: "A step stops asking again for what its merge card
// named." The merge card says what the captain's own merge click allows a step to use,
// so the click is a consent the captain could read before giving it.
describe("afterMergeStrip", () => {
  it("names what the captain's merge click allows a step, and nothing for a step that uses nothing", () => {
    const uses = "the phone check on the iPhone simulator, about 20 minutes of CI time";
    const html = afterMergeStrip(
      [],
      [
        { title: "Run the phone check on the merged version", uses },
        { title: "Remove the old batch branches" },
      ],
    );
    const lines = [...html.matchAll(/<p data-inf-after-merge-uses="">(.*?)<\/p>/g)].map(
      (line) => line[1],
    );
    expect(lines).toEqual([m.cardAfterMergeUses({ uses })]);
    expect(lines[0]).toContain(uses);
  });

  // INF-7250 finding 3, which the captain chose to start: a plan card lists the steps
  // only the captain can do, which wait for the plan's approval, not a merge.
  it("leads a card that merges nothing with steps only the captain can do, never after merging", () => {
    const step = {
      id: "google-request",
      target: "Google Cloud",
      title: "Ask Google to verify the app's sign-in",
      consequence: "Until Google answers, the Gemini sign-in cannot start.",
      instructions: ["Submit the verification request."],
      criterion: "Google shows the request as submitted.",
      prerequisites: [],
      completion: { kind: "manual" as const, label: "I submitted it" },
    };
    const lead = (html: string) =>
      html.match(/<p data-inf-after-merge-lead="captain">(.*?)<\/p>/)?.[1];
    expect(lead(afterMergeStrip([step], [], false))).toBe("Steps only you can do");
    expect(lead(afterMergeStrip([step]))).toBe(m.cardRequiredActionsLead());
  });

  // A merge card loses its buttons when the app merges it on its own, and a past card keeps
  // no button's effect, yet both still merge.
  // INF-7986's plan, the captain's pick "Move it down beside the list, after your questions":
  // the host draws a plan card's steps in its body beside when each part starts, so the strip
  // above the body leaves them out; a plan card shown before that, and a merge card, keep them.
  it("leaves out a plan's steps the host drew in its body, and keeps them for any other card", () => {
    const step = {
      id: "google-request",
      target: "Google Cloud",
      title: "Ask Google to verify the app's sign-in",
      consequence: "Until Google answers, the Gemini sign-in cannot start.",
      instructions: ["Submit the verification request."],
      criterion: "Google shows the request as submitted.",
      prerequisites: [],
      completion: { kind: "manual" as const, label: "I submitted it" },
    };
    const moved =
      '<p>Three parts.</p><section class="inf-plan-steps" data-inf-plan-steps><p>Steps only you can do</p></section><details><summary>Spec</summary></details>';
    const earlier =
      '<section class="inf-plan-parts" data-inf-plan-parts></section><p>Three parts.</p>';
    expect(afterMergeStrip([step], [], false, moved)).toBe("");
    expect(afterMergeStrip([step], [], true, moved)).toContain(step.consequence);
    expect(afterMergeStrip([step], [], false, earlier)).toContain(step.consequence);
  });

  it("reads a merge card as merging by its button, or by its risk once its buttons are gone", () => {
    const risk = {
      declared: Object.fromEntries(
        ["blast", "behavior", "undo", "evidence", "sensitivity", "novelty", "deps"].map((key) => [
          key,
          { level: "low" as const, why: "One card's words" },
        ]),
      ) as never,
    };
    const merge = {
      id: "merge",
      label: "Merge",
      effect: { kind: "merge" as const, after: "close" as const },
    };
    expect(stepsWaitForMerge({ actions: [merge] })).toBe(true);
    expect(stepsWaitForMerge({ actions: [], risk })).toBe(true);
    expect(stepsWaitForMerge({ actions: [{ id: "merge" }], risk })).toBe(true);
    expect(stepsWaitForMerge({ actions: [{ id: "build" }] })).toBe(false);
  });
});
