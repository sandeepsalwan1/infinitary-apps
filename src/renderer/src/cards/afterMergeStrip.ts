import {
  AFTER_MERGE_DOER_WORDS,
  type AfterMergeShown,
  afterMergeWaitWords,
} from "@shared/afterMerge";
import { type Card, type CardAction, mergeEffectOf } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import type { RequiredAction } from "@shared/requiredActions";
import { escapeHtml } from "./prototypeSrcdoc";

/**
 * What happens after a merge card's merge (INF-3149, the captain's direction
 * C): one strip the host writes at the start of the card's body, so it
 * scrolls away with the body and never takes the body's room. It is the
 * body document's own first part, not chrome above the frame, because a
 * frame scrolled wholly out of sight never draws (docs/renderer.md).
 * The captain's own required actions come first, under a lead in the
 * warning color - work only the captain can do - then the steps the crew
 * starts on its own (INF-2796), each naming who does it: a crewmate, or the
 * first mate for a change in the app itself, which files no task (INF-3060's
 * finding 4). A card with neither has no strip: the empty string.
 * A card that merges nothing, such as a plan, declares steps only the
 * captain can do that wait for no merge, so its lead says that instead
 * (docs/required-actions.md, "A plan's steps"). A plan card whose body the
 * host drew them in, beside when each part starts, skips them here
 * (`planStepsInBody`); a card shown before that keeps them at the top.
 * Its look is `AFTER_MERGE_STYLE` in the card's stylesheet.
 */
export function afterMergeStrip(
  shownActions: readonly RequiredAction[] = [],
  steps: readonly AfterMergeShown[] = [],
  merges = true,
  body = "",
): string {
  const actions = !merges && planStepsInBody(body) ? [] : shownActions;
  if (!actions.length && !steps.length) return "";
  const text = (words: string) => escapeHtml(words);
  const requiredLead = merges ? m.cardRequiredActionsLead() : m.cardCaptainStepsLead();
  const lead = (who: "captain" | "crew", words: string) =>
    `<p data-inf-after-merge-lead="${who}">${text(words)}</p>`;
  const yours = actions.length
    ? `<section aria-label="${text(requiredLead)}" data-inf-required-actions="">${lead("captain", requiredLead)}<ul>${actions
        .map(
          (action) =>
            `<li><span>${text(`${action.title} · ${action.target}`)}</span><p>${text(action.consequence)}</p></li>`,
        )
        .join("")}</ul></section>`
    : "";
  const crews = steps.length
    ? `<section aria-label="${text(m.cardAfterMergeLead())}" data-inf-after-merge-steps="">${lead("crew", m.cardAfterMergeLead())}<ul>${steps
        .map((step) => {
          const doer = step.doer ?? "crewmate";
          const key = step.key ? `<span class="inf-mono">${text(step.key)}</span> ` : "";
          const goal = step.goal ? `<p>${text(step.goal)}</p>` : "";
          const waits = step.waitsFor?.length
            ? `<p>${text(afterMergeWaitWords(step.waitsFor))}</p>`
            : "";
          // What the captain's own merge click allows this step (INF-4574).
          const uses = step.uses
            ? `<p data-inf-after-merge-uses="">${text(m.cardAfterMergeUses({ uses: step.uses }))}</p>`
            : "";
          return `<li><span>${key}${text(step.title)}</span>${goal}${waits}${uses}<p data-inf-after-merge-doer="${doer}">${text(AFTER_MERGE_DOER_WORDS[doer])}</p></li>`;
        })
        .join("")}</ul></section>`
    : "";
  return `<div class="inf-panel" data-inf-after-merge="">${yours}${crews}</div>`;
}

/**
 * Whether a card's steps for the captain wait for its merge, so its strip
 * leads them with the merge's words (docs/required-actions.md, "A plan's
 * steps"): a merge button, or the risk only a merge card carries, which it
 * keeps once its buttons go - the app merging on its own, or a past card,
 * which keeps no button's effect. The phone's `PhoneCardPane` reads the same
 * rule.
 */
export function stepsWaitForMerge(
  card: { actions: readonly Pick<CardAction, "id" | "effect">[] } & Pick<Card, "risk">,
): boolean {
  return card.risk !== undefined || card.actions.some((action) => mergeEffectOf(action));
}

/**
 * Whether the host drew a plan card's steps for the captain in its body,
 * beside when each part starts (`planStepsPanel` in the core's
 * planPartsStrip.ts). The phone's `PhoneCardPane` reads the same mark.
 */
export function planStepsInBody(body: string): boolean {
  return /<section\b[^>]*\sdata-inf-plan-steps[\s=>]/.test(body);
}
