import type { SecretsView } from "@shared/secrets";
import { brokerCheckedFacts, checkedFacts, type SecretIdentities } from "./approvalCard";
import type { ProtectedSecrets } from "./protected";
import type { SecretRequests, UseReceipt } from "./requests";

type Owner = { protected: ProtectedSecrets; requests: SecretRequests };

export function receiptView(owner: Owner, receipt: UseReceipt): SecretsView["uses"][number] {
  const script = owner.protected.describe(receipt.request);
  const broker = owner.protected.describeBrokered(receipt.request);
  const historical = owner.protected.history().find((item) => item.request === receipt.request);
  return {
    ...receipt,
    reason: script?.reason ?? broker?.reason ?? historical?.reason ?? "",
    recipient: script?.facts.executable.path ?? broker?.facts.label ?? historical?.program ?? "",
    facts: script
      ? checkedFacts(script.facts, script.secrets, script.computer?.label)
      : broker
        ? brokerCheckedFacts(broker.facts, broker.secrets)
        : [],
    // The record the use prepared, never a later lookup that could describe a replacement.
    secrets: (script?.secrets ?? broker?.secrets ?? []).map(
      ({ ref, label, version, environment }) => ({
        ref,
        label,
        version,
        environment: environment ?? "",
      }),
    ),
    shortReadEligible: broker?.shortReadEligible ?? false,
    expires: owner.requests.pending(receipt.request)?.expires ?? null,
  };
}

/** Secrets as a sentence tells them apart: name, place (empty when none) and reference. */
export function identitiesOf(
  entries: readonly { ref: string; label: string; environment?: string }[],
): SecretIdentities {
  return entries.map(({ ref, label, environment }) => ({
    ref,
    label,
    environment: environment ?? "",
  }));
}

/** Every saved secret, to name a use's secrets among as Settings does; an unreadable list names none. */
export async function savedIdentities(owner: Owner): Promise<SecretIdentities> {
  return identitiesOf(await owner.protected.metadata().catch(() => []));
}

/**
 * The use's own secrets as it prepared them, never a later replacement's name
 * or place, among every other saved secret.
 */
export function withUse(
  saved: SecretIdentities,
  secrets: readonly { ref: string; label: string; environment?: string }[],
): SecretIdentities {
  return [
    ...identitiesOf(secrets),
    ...saved.filter((one) => !secrets.some((secret) => secret.ref === one.ref)),
  ];
}
