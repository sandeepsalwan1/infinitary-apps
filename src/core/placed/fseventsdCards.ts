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
  state: "ready" | "asking" | "requested" | Exclude<FseventsdRestartResult, object>;
  available: boolean;
  replacement?: FseventsdReading;
  restartFootprint?: number;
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
      withdraw?: (id: string) => void;
      pending?: (computerId: ComputerId) => string | undefined;
      keepPending?: (computerId: ComputerId, id?: string) => void;
      now?: () => number;
      restart: (
        computerId: ComputerId,
        expected: FseventsdReading,
      ) => Promise<FseventsdRestartResult>;
      inFrontOf: (computerId: ComputerId) => boolean;
      homeName?: string;
    },
  ) {}

  restore(cards: Iterable<Card>): void {
    for (const card of cards) {
      if (
        card.author === "host" &&
        card.id.startsWith("file-events:") &&
        (card.actions.some(
          (action) => action.effect?.kind === "host" && action.effect.op === FSEVENTSD_RESTART_OP,
        ) ||
          card.body.includes('role="status"'))
      )
        this.options.withdraw?.(card.id);
    }
  }

  private now(): number {
    return (this.options.now ?? (() => performance.now()))();
  }

  observe({ computers }: ComputerResourcesView): void {
    const fresh = new Set<ComputerId>();
    for (const { computerId, label, reading } of computers) {
      if (reading.status !== "fresh") continue;
      const { fseventsd, memory } = reading.observation;
      if (!fseventsd) continue;
      fresh.add(computerId);
      const old = this.incidents.get(computerId);
      if (old && !sameFseventsd(old.before, fseventsd)) {
        if (old.state === "asking") {
          old.replacement = fseventsd;
          continue;
        }
        this.finish(old, fseventsd);
      } else if (old) {
        if (old.state === "requested" || old.state === "asking" || old.state === "unknown")
          continue;
        if (fseventsd.footprintBytes <= FSEVENTSD_NOTICE_BYTES) {
          if (old.state === "ready" || old.state === "changed" || old.state === "cancelled") {
            this.incidents.delete(computerId);
            this.options.withdraw?.(old.id);
          } else if (old.available) {
            old.available = false;
            this.offer(old);
          }
          continue;
        }
        const swap = memory.swapUsedBytes;
        const updated =
          !old.available ||
          old.before.footprintBytes !== fseventsd.footprintBytes ||
          old.before.compressedBytes !== fseventsd.compressedBytes ||
          old.before.cpuPercent !== fseventsd.cpuPercent ||
          old.swap !== swap;
        old.available = true;
        old.before = fseventsd;
        old.swap = swap;
        if (updated && this.options.chosen(old.id) !== "later") this.offer(old);
        continue;
      }
      const id = `file-events:${computerId ?? "home"}:${fseventsd.pid}:${fseventsd.started}`;
      const pending = this.options.pending?.(computerId);
      if (pending && pending !== id) this.options.keepPending?.(computerId);
      if (fseventsd.footprintBytes <= FSEVENTSD_NOTICE_BYTES && pending !== id) continue;
      if (this.options.chosen(id) === "later") continue;
      const incident: Incident = {
        id,
        computerId,
        name: computerId === null ? (this.options.homeName ?? m.placeThisComputer()) : label,
        before: fseventsd,
        swap: memory.swapUsedBytes,
        state: pending === id ? "unknown" : "ready",
        available: pending !== id,
      };
      this.incidents.set(computerId, incident);
      this.offer(incident);
    }
    for (const incident of this.incidents.values()) {
      if (this.options.chosen(incident.id) === "later") continue;
      if (
        (incident.state === "asking" || incident.state === "requested") &&
        incident.deadline !== undefined &&
        this.now() >= incident.deadline
      ) {
        incident.state = incident.state === "asking" ? "unknown" : "failed";
        incident.available = false;
        this.offer(incident);
      } else if (
        !fresh.has(incident.computerId) &&
        incident.available &&
        incident.state !== "asking" &&
        incident.state !== "requested"
      ) {
        incident.available = false;
        this.offer(incident);
      }
    }
  }

  private finish(incident: Incident, next: FseventsdReading): void {
    this.incidents.delete(incident.computerId);
    this.options.keepPending?.(incident.computerId);
    if (incident.state === "ready" || incident.restartFootprint !== undefined) {
      this.recovered(incident, next);
    } else {
      incident.available = false;
      this.offer(incident);
    }
  }

  /** Refuse before the card closes if its button cannot show the prompt where it was pressed. */
  check(id: string | undefined): void {
    const incident = this.lookup(id);
    if (
      !incident?.available ||
      incident.state === "asking" ||
      incident.state === "requested" ||
      incident.state === "unknown"
    )
      throw new Error(m.fseventsdReadingChanged());
    if (!this.options.inFrontOf(incident.computerId))
      throw new Error(m.fseventsdTerminal({ computer: incident.name }));
  }

  async start(id: string | undefined): Promise<void> {
    const incident = this.lookup(id);
    if (!incident) return;
    this.check(id);
    // Persist before opening a prompt: a disconnect or relaunch cannot replay consent.
    this.options.keepPending?.(incident.computerId, incident.id);
    incident.state = "asking";
    incident.deadline = this.now() + 3 * 60_000;
    incident.restartFootprint = undefined;
    this.offer(incident);
    const state = await this.options
      .restart(incident.computerId, incident.before)
      .catch((): FseventsdRestartResult => "unknown");
    if (this.incidents.get(incident.computerId) !== incident) return;
    const noSignal = state === "cancelled" || state === "changed" || state === "failed";
    if (incident.state !== "asking" && !(incident.state === "unknown" && noSignal)) return;
    if (typeof state === "object") {
      incident.restartFootprint = state.footprintBytes;
      incident.state = state.status;
      incident.deadline = this.now() + 3 * 60_000;
    } else {
      incident.state = state;
      if (state === "changed" || state === "unknown") incident.available = false;
      if (noSignal) this.options.keepPending?.(incident.computerId);
    }
    if (incident.replacement) {
      this.finish(incident, incident.replacement);
      return;
    }
    this.offer(incident);
  }

  private lookup(id: string | undefined): Incident | undefined {
    return [...this.incidents.values()].find((incident) => incident.id === id);
  }

  private offer(incident: Incident): void {
    if (this.options.chosen(incident.id) === "later") return;
    const { id, name, before, swap, state, available } = incident;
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
              : state === "failed" || state === "unknown"
                ? m.fseventsdUnconfirmed()
                : !available
                  ? m.fseventsdReadingChanged()
                  : undefined;
    const pending = state === "asking" || state === "requested";
    const terminal =
      available && !pending
        ? `<details><summary>${text(m.fseventsdTerminalTitle())}</summary><p>${text(m.fseventsdTerminal({ computer: name }))}</p><p style="overflow-wrap:anywhere"><code>/usr/bin/sudo ${text(fseventsdRestartCommand(before))}</code></p></details>`
        : "";
    const body = `<section class="inf-panel" style="margin-block-end:var(--space-3)"><p><strong><mark class="inf-mono" style="font-size:var(--text-xl)">${text(size)}</mark></strong> ${text(m.fseventsdHeld())}</p><p class="inf-muted">${facts.map(text).join(" · ")}</p></section><p>${text(m.fseventsdOffer())}</p>${status ? `<p role="status">${text(status)}</p>` : ""}${terminal}`;
    this.options.raise(
      {
        id,
        meta: "Infinitary",
        title,
        body,
        actions:
          pending || !available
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
      { note: pending || !available },
    );
  }

  private recovered(incident: Incident, next: FseventsdReading): void {
    const { id, name, before } = incident;
    if (this.options.chosen(id) === "later") return;
    const previous = incident.restartFootprint ?? before.footprintBytes;
    const reclaimed = previous - next.footprintBytes;
    const title =
      reclaimed > 0
        ? m.fseventsdRecovered({ size: footprint(reclaimed), computer: name })
        : m.fseventsdReplaced({ computer: name });
    const result = m.fseventsdAfter({
      before: footprint(previous),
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
