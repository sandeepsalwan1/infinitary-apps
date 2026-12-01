import { expect, it } from "vitest";
import { shouldShowTypingMark } from "./typingMarkState";

it("INF-7877: the mark only shows while letters can run shortcuts", () => {
  const visibleState = [true, true, true, false, false];
  for (const enabled of [false, true])
    for (const hasKeys of [false, true])
      for (const windowFocused of [false, true])
        for (const blocked of [false, true])
          for (const typing of [undefined, false, true]) {
            const state = { enabled, hasKeys, windowFocused, blocked, typing };
            const visible = Object.values(state).every(
              (value, index) => value === visibleState[index],
            );
            expect(shouldShowTypingMark(state), JSON.stringify(state)).toBe(visible);
          }
});
