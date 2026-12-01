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
});
