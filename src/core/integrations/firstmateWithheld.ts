/** Why a kind kept for a while is not read for a first mate whose conversation deletion cannot reach. */
export function undeletableWords(name: string): string {
  // i18n-exempt: served only to the first mate's model
  return `Not run: the first mate's model keeps its own copy of the conversation, which deleting ${name}'s words cannot reach, so ${name} is not read for the first mate on this model. The captain can choose another model for the first mate in Settings.`;
}
