import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { keymapSnapshot, presetKeymap } from "@shared/keymap";
import { remindsOf } from "@shared/keyReminders";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { KeyReminderStore } from "./keyReminders";

/**
 * The key reminder's switch and the keys pressed are remembered on this
 * computer across restarts (INF-4555's accepted plan, "remembered on this
 * computer across restarts"; docs/keyboard.md, "The key reminder").
 */
const vim = keymapSnapshot({ saved: presetKeymap("vim"), unreadable: false }, 1).bindings;

describe("KeyReminderStore", () => {
  it("keeps a pressed key and the switch across a restart, telling each change", () => {
    const path = join(scratchDir("key-reminders"), "key-reminders.json");
    const first = new KeyReminderStore(path);
    expect(first.current().on).toBe(true);
    const told: boolean[] = [];
    first.subscribe((value) => told.push(value.on));
    first.pressed("cards.minimize", vim);
    first.setOn(false);
    expect(told).toEqual([true, false]);

    const again = new KeyReminderStore(path);
    expect(again.current().on).toBe(false);
    expect(remindsOf({ ...again.current(), on: true }, vim, "cards.minimize")).toBe(false);
    expect(remindsOf({ ...again.current(), on: true }, vim, "settings.open")).toBe(true);
  });

  it("INF-7877: the first letter shortcut enables the mark once, and off survives restart", () => {
    const path = join(scratchDir("key-reminders"), "key-reminders.json");
    const store = new KeyReminderStore(path);
    expect(store.current().typingMark).toBeUndefined();
    store.letterCommandRan();
    expect(store.current().typingMark).toBe(true);

    const actions = ["restart", "letter", "chord"] as const;
    const directory = scratchDir("key-reminders-disabled");
    for (const usedBeforeOff of [false, true]) {
      for (const first of actions)
        for (const second of actions)
          for (const third of actions) {
            const sequence = [first, second, third];
            const file = join(directory, `${usedBeforeOff}-${sequence.join("-")}.json`);
            let reminders = new KeyReminderStore(file);
            if (usedBeforeOff) reminders.letterCommandRan();
            reminders.change({ typingMark: false });
            for (const action of sequence) {
              if (action === "restart") reminders = new KeyReminderStore(file);
              else if (action === "letter") reminders.letterCommandRan();
              else reminders.pressed("cards.minimize", vim);
              expect(reminders.current(), `${usedBeforeOff}: ${sequence.join(", ")}`).toMatchObject(
                {
                  typingMark: false,
                  on: true,
                },
              );
            }
          }
    }
  });

  it("reads a file it cannot understand as a new profile's, on", () => {
    const path = join(scratchDir("key-reminders"), "key-reminders.json");
    writeFileSync(path, "{ not json");
    expect(new KeyReminderStore(path).current()).toEqual({ on: true, pressed: {} });
  });
});
