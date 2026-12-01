import { describe, expect, it } from "vitest";
import { fseventsdFromTop } from "./fseventsdReading";

// The approved fseventsd plan requires macOS footprint (not RSS) and interval CPU.
// These are the two process rows from a read-only top sample on the work Mac.
const sample = `PID   COMMAND   %CPU MEM   CMPRS
3385  fseventsd 0.0  3616K 16K

PID   COMMAND   %CPU MEM    CMPRS
3385  fseventsd 3.4  3632K+ 16K
`;

describe("fseventsd top readings", () => {
  it("reads the second interval and does not add compressed memory to footprint again", () => {
    expect(fseventsdFromTop(sample, 3385)).toEqual({
      cpuPercent: 3.4,
      footprintBytes: 3_719_168,
      compressedBytes: 16_384,
    });
  });

  it("does not use the first interval for a process that has gone away", () => {
    expect(fseventsdFromTop(sample.slice(0, sample.lastIndexOf("3385")), 3385)).toBeUndefined();
  });
});
