import type { ComputerResourcesView, FseventsdReading } from "@shared/resources";
import { describe, expect, it } from "vitest";
import { FseventsdCards } from "./fseventsdCards";

// INF-8106's read-only incident: top reported 75 GB, including 63 GB compressed.
const before: FseventsdReading = {
  pid: 4487,
  started: Date.parse("2026-11-23T20:00:00Z"),
  footprintBytes: 75 * 1024 ** 3,
  compressedBytes: 63 * 1024 ** 3,
  cpuPercent: 51,
};
const after: FseventsdReading = {
  pid: 3385,
  started: Date.parse("2026-12-01T18:11:29Z"),
  footprintBytes: 3_538_944,
  compressedBytes: 0,
  cpuPercent: 11,
};

function view(fseventsd: FseventsdReading): ComputerResourcesView {
  return {
    computers: [
      {
        computerId: "work-mac",
        label: "Work Mac",
        reading: {
          status: "fresh",
          ageMs: 0,
          observation: {
            status: "sampled",
            epoch: "4f628ba3-c59a-4eb4-ae4a-d9149c87fd01",
            sequence: 2,
            sampleMs: 250,
            cpu: { logicalCpus: 10, idleFraction: 0.35 },
            memory: {
              totalBytes: 68_719_476_736,
              freeBytes: 1_073_741_824,
              swapUsedBytes: 44_882_365_645,
            },
            fseventsd,
          },
        },
      },
    ],
  };
}

describe("file change service restart card", () => {
  it("shows the measured footprint once and only reports reclaimed memory when a different copy is observed", async () => {
    const cards: Parameters<ConstructorParameters<typeof FseventsdCards>[0]["raise"]>[0][] = [];
    const requested: string[] = [];
    let inFrontOfMac = false;
    let now = 0;
    const notices = new FseventsdCards({
      raise: (card) => cards.push(card),
      chosen: () => undefined,
      now: () => now,
      inFrontOf: (computerId) => inFrontOfMac && computerId === "work-mac",
      restart: async (computerId) => {
        if (computerId) requested.push(computerId);
        return { status: "requested", footprintBytes: 80 * 1024 ** 3 };
      },
    });
    notices.observe(view(before));
    notices.observe(view(before));
    expect(cards).toHaveLength(1);
    const offer = cards[0];
    expect(offer?.body).toContain("75 GB");
    expect(offer?.body).toContain("open Terminal on that Mac");
    await expect(notices.start(offer?.id)).rejects.toThrow("Work Mac");
    expect(requested).toEqual([]);
    notices.observe(view({ ...before, footprintBytes: 79 * 1024 ** 3 }));
    expect(cards.at(-1)).toMatchObject({ id: offer?.id });
    expect(cards.at(-1)?.body).toContain("79 GB");
    inFrontOfMac = true;
    await notices.start(offer?.id);
    expect(requested).toEqual(["work-mac"]);
    notices.observe(view(before));
    expect(cards.at(-1)?.title).toBe(offer?.title);
    now += 180_000;
    notices.observe({ computers: [] });
    expect(cards.at(-1)?.body).toContain("couldn’t confirm the restart");
    expect(cards.at(-1)?.actions).toEqual([]);
    notices.observe(view(after));
    expect(cards.at(-1)).toMatchObject({
      id: offer?.id,
      title: "80 GB reclaimed on Work Mac",
      actions: [],
    });
    expect(cards.at(-1)?.body).toContain("from 80 GB to 3.4 MB");
  });

  it("leaves a dismissed incident closed when its resource reading disappears", () => {
    const titles: string[] = [];
    let choice: string | undefined;
    const notices = new FseventsdCards({
      raise: (card) => titles.push(card.title),
      chosen: () => choice,
      inFrontOf: () => true,
      restart: async () => {
        throw new Error("Unexpected restart");
      },
    });
    notices.observe(view(before));
    choice = "later";
    notices.observe({ computers: [] });
    notices.observe(view(after));
    expect(titles).toEqual(["I found a memory problem on Work Mac"]);
  });

  it.each(["cancelled", "failed", "changed"] as const)(
    "keeps a %s request distinct when a replacement appears during authorization",
    async (outcome) => {
      const cards: Parameters<ConstructorParameters<typeof FseventsdCards>[0]["raise"]>[0][] = [];
      let complete: (result: typeof outcome) => void = () => {};
      const reply = new Promise<typeof outcome>((resolve) => {
        complete = resolve;
      });
      const notices = new FseventsdCards({
        raise: (card) => cards.push(card),
        chosen: () => undefined,
        inFrontOf: () => true,
        restart: () => reply,
      });
      notices.observe(view(before));
      const click = notices.start(cards[0]?.id);
      notices.observe(view(after));
      complete(outcome);
      await click;
      expect(cards.at(-1)).toMatchObject({
        title: "I found a memory problem on Work Mac",
        actions: [],
      });
      expect(cards.at(-1)?.body).toContain(
        {
          cancelled: "You cancelled the restart",
          failed: "couldn’t confirm the restart",
          changed: "did not request a restart",
        }[outcome],
      );
    },
  );

  it("does not retry or claim recovery when the work order never acknowledged", async () => {
    const cards: Parameters<ConstructorParameters<typeof FseventsdCards>[0]["raise"]>[0][] = [];
    let now = 0;
    let requests = 0;
    let complete: () => void = () => {};
    const reply = new Promise<"failed">((resolve) => {
      complete = () => resolve("failed");
    });
    const notices = new FseventsdCards({
      raise: (card) => cards.push(card),
      chosen: () => undefined,
      inFrontOf: () => true,
      now: () => now,
      restart: () => {
        requests++;
        return reply;
      },
    });
    notices.observe(view(before));
    const id = cards[0]?.id;
    const clicking = notices.start(id);
    try {
      now += 180_000;
      notices.observe({ computers: [] });
      expect(cards.at(-1)?.body).toContain("couldn’t confirm the restart");
      notices.observe(view(before));
      expect(cards.at(-1)?.actions).toEqual([]);
      await expect(notices.start(id)).rejects.toThrow();
      expect(requests).toBe(1);
      notices.observe(view(after));
      expect(cards.at(-1)?.title).toBe("I found a memory problem on Work Mac");
    } finally {
      complete();
      await clicking;
    }
  });

  it("releases the hold on a late cancellation and requires a fresh click", async () => {
    const cards: Parameters<ConstructorParameters<typeof FseventsdCards>[0]["raise"]>[0][] = [];
    let now = 0;
    let saved: string | undefined;
    let requests = 0;
    let complete: () => void = () => {};
    const reply = new Promise<"cancelled">((resolve) => {
      complete = () => resolve("cancelled");
    });
    const notices = new FseventsdCards({
      raise: (card) => cards.push(card),
      chosen: () => undefined,
      inFrontOf: () => true,
      now: () => now,
      pending: () => saved,
      keepPending: (_mac, id) => {
        saved = id;
      },
      restart: () => {
        requests++;
        return reply;
      },
    });
    notices.observe(view(before));
    const id = cards[0]?.id;
    const click = notices.start(id);
    now += 180_000;
    notices.observe({ computers: [] });
    complete();
    await click;
    notices.observe(view(before));
    expect(cards.at(-1)?.body).toContain("You cancelled the restart");
    expect(cards.at(-1)?.actions[0]?.id).toBe("restart");
    expect(requests).toBe(1);
    await notices.start(id);
    expect(requests).toBe(2);
  });

  it("holds an unacknowledged daemon across disconnect and relaunch", async () => {
    const cards: Parameters<ConstructorParameters<typeof FseventsdCards>[0]["raise"]>[0][] = [];
    let saved: string | undefined;
    const open = () =>
      new FseventsdCards({
        raise: (card) => cards.push(card),
        chosen: () => undefined,
        inFrontOf: () => true,
        pending: () => saved,
        keepPending: (_mac, id) => {
          saved = id;
        },
        restart: async () => {
          throw new Error("Work connection closed");
        },
      });
    const first = open();
    first.observe(view(before));
    const id = cards[0]?.id;
    await first.start(id);
    first.observe(view(before));
    expect(cards.at(-1)?.actions).toEqual([]);
    const reopened = open();
    reopened.observe(view(before));
    expect(cards.at(-1)?.actions).toEqual([]);
    expect(cards.at(-1)?.body).toContain("couldn’t confirm the restart");
    await expect(reopened.start(id)).rejects.toThrow();
    reopened.observe(view({ ...before, pid: after.pid, started: after.started }));
    expect(cards.at(-1)?.id).not.toBe(id);
    expect(cards.at(-1)?.actions.at(0)?.id).toBe("restart");
  });
});
