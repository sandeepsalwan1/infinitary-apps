import * as m from "@shared/i18n/messages.generated";
import { KeyCap } from "./KeyCap";

export function TypingMark({ id, keys }: { id: string; keys: string | null }) {
  return (
    <span
      id={id}
      data-typing-mark=""
      style={{
        display: "inline-flex",
        gap: "var(--space-1)",
        alignItems: "center",
        alignSelf: "end",
        justifySelf: "end",
        flexWrap: "wrap",
        justifyContent: "end",
        maxInlineSize: "50%",
        fontSize: "var(--text-xs)",
        color: "var(--fg-3)",
        pointerEvents: "none",
      }}
    >
      <span>{m.composerNotTyping()}</span>
      {keys && (
        <>
          <KeyCap>{keys}</KeyCap>
          <span>{m.composerTypingMarkToWrite()}</span>
        </>
      )}
    </span>
  );
}
