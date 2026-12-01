import { escapeHtml } from "@shared/cardBodyMarkup";
import type { Card } from "@shared/cards";
import { FSEVENTSD_RESTART_OP } from "@shared/hostOps";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  type ComputerResourcesView,
  FSEVENTSD_NOTICE_BYTES,
  type FseventsdReading,
  type FseventsdRestartResult,
} from "@shared/resources";
import { fseventsdRestartCommand, sameFseventsd } from "./fseventsdRestart";

type CardInput = Omit<Card, "author" | "priority" | "status" | "createdAt" | "replies">;
type ComputerId = string | null;
type Incident = {
  id: string;
  computerId: ComputerId;
  name: string;
  before: FseventsdReading;
  swap?: number;
  state: "ready" | "asking" | FseventsdRestartResult;
  deadline?: number;
};

function footprint(bytes: number): string {
  const options = { maximumFractionDigits: 1 };
  return bytes >= 1024 ** 3
    ? m.fseventsdSizeGB({ size: formatNumber(bytes / 1024 ** 3, options) })
    : m.fseventsdSizeMB({ size: formatNumber(bytes / 1024 ** 2, options) });
}

export class FseventsdCards {
  private readonly incidents = new Map<ComputerId, Incident>();

  constructor(
    private readonly options: {
      raise: (card: CardInput, options?: { note?: boolean }) => void;
      chosen: (id: string) => string | undefined;
      restart: (
        computerId: ComputerId,
        expected: FseventsdReading,
      ) => Promise<FseventsdRestartResult>;
      inFrontOf: (computerId: ComputerId) => boolean;
      homeName?: string;
    },
  ) {}

  observe({ computers }: ComputerResourcesView): void {
    for (const { computerId, label, reading } of computers) {
      if (reading.status !== "fresh") continue;
      const { fseventsd, memory } = reading.observation;
      if (!fseventsd) continue;
      const old = this.incidents.get(computerId);
      if (old && !sameFseventsd(old.before, fseventsd)) {
        this.incidents.delete(computerId);
        if (this.options.chosen(old.id) !== "later") this.recovered(old, fseventsd);
      }
      if (
        old?.state === "requested" &&
        sameFseventsd(old.before, fseventsd) &&
        old.deadline !== undefined &&
        performance.now() >= old.deadline
      ) {
        old.state = "failed";
        this.offer(old);
      }
      if (this.incidents.has(computerId) || fseventsd.footprintBytes <= FSEVENTSD_NOTICE_BYTES)
        continue;
      const id = `file-events:${computerId ?? "home"}:${fseventsd.pid}:${fseventsd.started}`;
      if (this.options.chosen(id) === "later") continue;
      const incident: Incident = {
        id,
        computerId,
        name: computerId === null ? (this.options.homeName ?? m.placeThisComputer()) : label,
        before: fseventsd,
        swap: memory.swapUsedBytes,
        state: "ready",
      };
      this.incidents.set(computerId, incident);
      this.offer(incident);
    }
  }

  /** Refuse before the card closes if its button cannot show the prompt where it was pressed. */
  check(id: string | undefined): void {
    const incident = this.lookup(id);
    if (!incident || incident.state === "asking" || incident.state === "requested")
      throw new Error(m.fseventsdReadingChanged());
    if (!this.options.inFrontOf(incident.computerId))
      throw new Error(m.fseventsdTerminal({ computer: incident.name }));
  }

  async start(id: string | undefined): Promise<void> {
    const incident = this.lookup(id);
    if (!incident) return;
    this.check(id);
    incident.state = "asking";
    this.offer(incident);
    const state = await this.options
      .restart(incident.computerId, incident.before)
      .catch((): FseventsdRestartResult => "failed");
    if (this.incidents.get(incident.computerId) !== incident) return;
    incident.state = state;
    if (state === "requested") incident.deadline = performance.now() + 3 * 60_000;
    this.offer(incident);
  }

  private lookup(id: string | undefined): Incident | undefined {
    return [...this.incidents.values()].find((incident) => incident.id === id);
  }

  private offer(incident: Incident): void {
    const { id, name, before, swap, state } = incident;
    const text = escapeHtml;
    const title = m.fseventsdTitle({ computer: name });
    const size = footprint(before.footprintBytes);
    const facts = [
      m.fseventsdCompressed({ size: footprint(before.compressedBytes) }),
      m.fseventsdCpu({ percent: formatNumber(before.cpuPercent) }),
      ...(swap === undefined ? [] : [m.fseventsdSwap({ size: footprint(swap) })]),
    ];
    const status =
      state === "asking"
        ? m.fseventsdAsking()
        : state === "requested"
          ? m.fseventsdChecking()
          : state === "cancelled"
            ? m.fseventsdCancelled()
            : state === "changed"
              ? m.fseventsdReadingChanged()
              : state === "failed"
                ? m.fseventsdUnconfirmed()
                : undefined;
    const pending = state === "asking" || state === "requested";
    const body = `<section class="inf-panel" style="margin-block-end:var(--space-3)"><p><strong><mark class="inf-mono" style="font-size:var(--text-xl)">${text(size)}</mark></strong> ${text(m.fseventsdHeld())}</p><p class="inf-muted">${facts.map(text).join(" · ")}</p></section><p>${text(m.fseventsdOffer())}</p>${status ? `<p role="status">${text(status)}</p>` : ""}<details><summary>${text(m.fseventsdTerminalTitle())}</summary><p>${text(m.fseventsdTerminal({ computer: name }))}</p><p style="overflow-wrap:anywhere"><code>/usr/bin/sudo ${text(fseventsdRestartCommand(before))}</code></p></details>`;
    this.options.raise(
      {
        id,
        meta: "Infinitary",
        title,
        body,
        actions: pending
          ? []
          : [
              {
                id: "restart",
                label: m.fseventsdRestart(),
                default: true,
                effect: { kind: "host", op: FSEVENTSD_RESTART_OP, arg: id },
              },
              { id: "later", label: m.fseventsdLater() },
            ],
      },
      { note: pending },
    );
  }

  private recovered(incident: Incident, next: FseventsdReading): void {
    const { id, name, before } = incident;
    const reclaimed = before.footprintBytes - next.footprintBytes;
    const title =
      reclaimed > 0
        ? m.fseventsdRecovered({ size: footprint(reclaimed), computer: name })
        : m.fseventsdReplaced({ computer: name });
    const result = m.fseventsdAfter({
      before: footprint(before.footprintBytes),
      after: footprint(next.footprintBytes),
    });
    // Keep the incident ID so choices after recovery still belong to the affected Mac.
    const card: CardInput = {
      id,
      meta: "Infinitary",
      title,
      body: `<p class="inf-panel">${escapeHtml(result)}</p>`,
      actions: [],
    };
    this.options.raise(card, { note: card.actions.length === 0 });
  }
}
