import type { BoundTool } from "../session/tools";
import { scrubText } from "../storage/outsideDataScrub";

/**
 * What the first mate's seat on Antigravity never receives: words from a kind
 * the app keeps for a while (`IntegrationsService.kept`, Google's today). The
 * program keeps its own copy of the conversation, which the app's deletion
 * cannot reach (docs/task-retention.md, "Words from outside"), so each such
 * span goes at the boundary, before a prompt, a steer or a tool answer
 * reaches the program. The integrations service already refuses the seat's
 * own reads; this catches words read on another seat and delivered after a
 * switch, such as a rule's events or an approved read's answer. Other fenced
 * words, such as a web page's, still reach it, and the app's own copy of
 * each message stays whole for any later seat.
 */
export function withoutKeptWords(text: string, labels: readonly string[]): string {
  if (labels.length === 0) return text;
  return scrubText(
    text,
    {
      due: (label) => labels.includes(label),
      note: (label) =>
        // i18n-exempt: served only to the first mate's model
        `[${label} words withheld: this model keeps its own copy of the conversation, which deleting them cannot reach]`,
    },
    0,
  ).value;
}

/** The tool, its answer's words without the labels' spans. */
export function withoutKeptAnswers(tool: BoundTool, labels: () => readonly string[]): BoundTool {
  return {
    ...tool,
    run: async (params, signal) => {
      const output = await tool.run(params, signal);
      return { ...output, text: withoutKeptWords(output.text, labels()) };
    },
  };
}
