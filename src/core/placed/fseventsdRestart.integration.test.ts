import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { fseventsdRestartCommand } from "./fseventsdRestart";

// INF-8106: a ten-second sample must be saved before the service can be stopped.
// ps's actual row for the replacement copy observed in that incident.
const processRow =
  "Tue Dec  1 18:11:29 2026         1     0 /System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/FSEvents.framework/Versions/A/Support/fseventsd";
const identity = { pid: 3385, started: Date.parse("2026-12-01T18:11:29Z") };

function operation(sample: string, after = "75G", nativeResult = false) {
  const root = scratchDir("infinitary-fseventsd-command-");
  const program = (name: string, script: string) => {
    const path = join(root, name);
    writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
    return path;
  };
  const command = fseventsdRestartCommand(
    identity,
    {
      top: program(
        "top",
        `size=75G; [ ! -e "$TRACE" ] || size=${after}; printf 'PID COMMAND MEM\\n3385 fseventsd %s\\n' "$size"`,
      ),
      ps: program("ps", `printf '%s\\n' '${processRow}'`),
      sample: program("sample", sample),
      signal: program("signal", `printf '%s %s\\n' "$1" "$2" >> "$TRACE"`),
      sampleDirectory: join(root, "diagnostic.XXXXXXXX"),
    },
    nativeResult,
  );
  const trace = join(root, "trace");
  const run = () =>
    execFileSync("/bin/sh", ["-c", command], {
      env: hostEnv({ TRACE: trace }),
      stdio: "pipe",
    });
  return { run, trace, root };
}

it.skipIf(process.platform === "win32")(
  "saves a 10-second diagnostic before sending the stop signal",
  () => {
    const { run, trace, root } = operation(
      `printf 'Process: fseventsd [%s]\\n' "$1" > "$5"\nprintf 'sample %s seconds\\n' "$2" >> "$TRACE"`,
    );
    expect(run().toString()).toBe("80530636800");
    const folder = readdirSync(root).find((name) => name.startsWith("diagnostic."));
    expect(folder).toBeDefined();
    expect(readFileSync(join(root, folder ?? "", "fseventsd.sample.txt"), "utf8")).toBe(
      "Process: fseventsd [3385]\n",
    );
    expect(readFileSync(trace, "utf8")).toBe("sample 10 seconds\n-TERM 3385\n");
  },
);

it.skipIf(process.platform === "win32").each([false, true])(
  "does not signal when the diagnostic could not be saved (native receipt: %s)",
  (native) => {
    const { run, trace } = operation(
      `printf 'sample failed\\n' >> "$TRACE"\nexit 1`,
      "75G",
      native,
    );
    if (native) expect(run().toString()).toBe("failed");
    else expect(run).toThrow();
    expect(readFileSync(trace, "utf8")).toBe("sample failed\n");
  },
);

it.skipIf(process.platform === "win32").each([false, true])(
  "does not signal if the footprint returns to normal during sampling (native receipt: %s)",
  (native) => {
    const { run, trace } = operation(
      `printf 'Process: fseventsd [%s]\\n' "$1" > "$5"\nprintf 'sample %s seconds\\n' "$2" >> "$TRACE"`,
      "3376K",
      native,
    );
    if (native) expect(run().toString()).toBe("changed");
    else expect(run).toThrow();
    expect(readFileSync(trace, "utf8")).toBe("sample 10 seconds\n");
  },
);
