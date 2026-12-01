import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  FSEVENTSD_NOTICE_BYTES,
  type FseventsdReading,
  type FseventsdRestartResult,
} from "@shared/resources";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { FSEVENTSD_PATH, fseventsdFixture, readFseventsd } from "./fseventsdReading";

const exec = promisify(execFile);
// i18n-exempt: AppleScript calls the system-owned prompt.
const OS_AUTHORIZATION = `on run argv
  do shell script (item 1 of argv) with administrator privileges
end run`;

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function sameFseventsd(
  a: Pick<FseventsdReading, "pid" | "started">,
  b: Pick<FseventsdReading, "pid" | "started">,
): boolean {
  return a.pid === b.pid && a.started === b.started;
}

const macRestartTools = {
  ps: "/bin/ps",
  top: "/usr/bin/top",
  sample: "/usr/bin/sample",
  signal: "/bin/kill",
  sampleDirectory: "/private/var/tmp/infinitary-fseventsd.XXXXXXXX",
};

/** The same fixed operation is used by Terminal and by macOS authorization. */
export function fseventsdRestartCommand(
  reading: Pick<FseventsdReading, "pid" | "started">,
  tools = macRestartTools,
  nativeResult = false,
): string {
  const { pid, started } = reading;
  if (
    !Number.isInteger(pid) ||
    pid < 2 ||
    pid > 2 ** 31 - 1 ||
    !Number.isInteger(started) ||
    started <= 0 ||
    started > 8.64e15
  )
    throw new Error("Invalid fseventsd identity");
  const [weekday, day, month, year, time] = new Date(started).toUTCString().split(" ");
  const stamp = `${weekday?.slice(0, -1)} ${month} ${Number(day)} ${time} ${year} 1 0 ${FSEVENTSD_PATH}`;
  // Only explicit pre-signal branches can acknowledge that nothing was stopped.
  // i18n-exempt: shell code emits a typed response token for the native caller.
  const changed = nativeResult ? "printf %s changed; exit 0" : "exit 2";
  // i18n-exempt: shell code emits a typed response token for the native caller.
  const failed = nativeResult ? "printf %s failed; exit 0" : "exit 3";
  // Verify the system executable, owner, parent and birth both before and after the sample.
  // i18n-exempt: a machine-readable command for the system shell, including the Terminal fallback.
  const script = [
    "export LC_ALL=C TZ=UTC",
    `check() { [ "$(${quote(tools.ps)} -ww -p ${pid} -o lstart=,ppid=,uid=,comm= | /usr/bin/awk '{$1=$1; print}')" = ${quote(stamp)} ]; }`,
    `footprint() { ${quote(tools.top)} -l 1 -pid ${pid} -stats pid,command,mem | /usr/bin/awk -v pid=${pid} '$1 == pid && $2 == "fseventsd" && $3 ~ /^[0-9]+([.][0-9]+)?[BKMGT][+-]?$/ { unit = $3; sub(/[+-]$/, "", unit); unit = substr(unit, length(unit)); bytes = ($3 + 0) * (1024 ^ (index("BKMGT", unit) - 1)); count++ } END { if (count == 1 && bytes > ${FSEVENTSD_NOTICE_BYTES}) printf "%.0f", bytes; else exit 1 }'; }`,
    `check && footprint >/dev/null || { ${changed}; }`,
    "umask 077",
    `dir=$(/usr/bin/mktemp -d ${quote(tools.sampleDirectory)}) || { ${failed}; }`,
    `${quote(tools.sample)} ${pid} 10 10 -file "$dir/fseventsd.sample.txt" >/dev/null 2>&1 && [ -s "$dir/fseventsd.sample.txt" ] || { ${failed}; }`,
    `bytes=$(footprint) && check || { ${changed}; }`,
    `${quote(tools.signal)} -TERM ${pid} && printf '%s' "$bytes"`,
  ].join("; ");
  return `/bin/sh -c ${quote(script)}`;
}

export async function requestFseventsdRestart(
  expected: Pick<FseventsdReading, "pid" | "started">,
  fixture?: string,
  fixturePrompt = false,
): Promise<FseventsdRestartResult> {
  if (hostPlatform() !== "darwin") return "failed";
  const current = await (fixture ? fseventsdFixture(fixture)() : readFseventsd());
  if (
    !current ||
    !sameFseventsd(current, expected) ||
    current.footprintBytes <= FSEVENTSD_NOTICE_BYTES
  )
    return "changed";
  try {
    // The isolated operation never signals; only a directed validation run uses the native prompt.
    // i18n-exempt: the AppleScript authorization clause is syntax, not displayed text.
    const script =
      fixture && !fixturePrompt
        ? OS_AUTHORIZATION.replace(" with administrator privileges", "")
        : OS_AUTHORIZATION;
    const command = fixture
      ? `/usr/bin/printf %s ${current.footprintBytes}`
      : fseventsdRestartCommand(current, macRestartTools, true);
    const { stdout } = await exec("/usr/bin/osascript", ["-e", script, command], {
      env: hostEnv(),
      maxBuffer: 32_768,
    });
    const result = stdout.trim();
    if (result === "changed" || result === "failed") return result;
    const footprintBytes = Number(result);
    return Number.isSafeInteger(footprintBytes) && footprintBytes > FSEVENTSD_NOTICE_BYTES
      ? { status: "requested", footprintBytes }
      : "unknown";
  } catch (error) {
    return error &&
      typeof error === "object" &&
      "stderr" in error &&
      /\(-128\)\s*$/.test(String(error.stderr))
      ? "cancelled"
      : "unknown";
  }
}
