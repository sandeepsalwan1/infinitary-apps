import { spawn } from "node:child_process";
import { join } from "node:path";
import { startConnection } from "../../src/core/connection/connection";
import type { ConnectionOptions } from "../../src/core/connection/connectionTypes";
import { DevicePairing } from "../../src/core/devices/pairing";
import type { CoreDispatch } from "../../src/core/dispatcher";
import { CoreEventBus } from "../../src/core/events";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";

/**
 * What a check under tests/wsl shares (docs/linux-packages.md, "A WSL
 * computer"): wsl.yml runs it as root inside the WSL 2 computer, after the
 * computer's standard user, `worker`, got the Ubuntu package with apt, and
 * the check plays the home on that same computer from the run's own source.
 */

/** The computer's standard user, who runs the package's work. */
export const WORKER = "worker";

/** Ubuntu's PATH for a user's login, as /etc/environment gives it. */
const SYSTEM_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** The packages run's files wsl.yml fetched and checked: the Ubuntu package, the AppImage and SHA256SUMS. */
export function packagesFolder(): string {
  return fromRun("INF_WSL_PACKAGES");
}

/** The folder the run keeps as its evidence; a check may add its own files there. */
export function evidenceFolder(): string {
  return fromRun("INF_WSL_EVIDENCE");
}

function fromRun(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is unset: wsl.yml's check phase sets it.`);
  return value;
}

/**
 * One phase of scripts/wsl-computer.sh as the worker, as wsl.yml runs it,
 * with `env` added: `join` with INF_WSL_LINK, or `sample`, which exits 3 once
 * the home removed the computer. runuser gives the worker its own HOME and
 * USER; the phase finds the user's systemd itself. The worker gets the
 * system's own PATH, never the one reaching the stand-in home's Node. It runs
 * beside the stand-in home in this process, which must keep answering the
 * join while it waits, so it never blocks.
 */
export function asWorker(
  phase: "join" | "sample",
  env: NodeJS.ProcessEnv = {},
): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("runuser", ["-u", WORKER, "--", "bash", fromRun("INF_WSL_SCRIPT"), phase], {
      env: { ...process.env, PATH: SYSTEM_PATH, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 5 * 60_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

/**
 * A home from this checkout's own code on the computer's loopback, standing
 * in for the Mac app the worker would join: it pairs the worker as a computer
 * that runs work, as a home on another computer does, though both share this
 * one, and `reached` lists each computer that reached it to take its work,
 * once per contact. `options` adds what a check's home serves, such as the
 * app it sends.
 */
export async function standInHome(options: Partial<Pick<ConnectionOptions, "app">> = {}) {
  const port = await claimedPort();
  const pairing = new DevicePairing({
    dir: join(scratchDir("infinitary-wsl-home-"), "devices"),
    onProblem: () => {},
    interfaces: () => ({}),
    port,
    joinsFromAnotherMac: true,
  });
  const connection = startConnection({
    dispatch: (async (channel) => {
      throw new Error(`Rejected ${channel}`);
    }) as CoreDispatch,
    events: new CoreEventBus(),
    devices: pairing,
    port,
    name: () => "MacBook Pro",
    ...options,
  });
  const reached: string[] = [];
  connection.onWorkDevice((contact) => {
    if (contact.contact === "in-reach") reached.push(contact.deviceId);
  });
  await connection.settled();
  return {
    port,
    pairing,
    connection,
    reached,
    /**
     * A one-use link for a computer that runs work, as Devices makes for an
     * Ubuntu package computer, once the home listens for it: the connection
     * listens only while a device is paired or a link is open.
     */
    link: async () => {
      const { link } = pairing.invite({ kind: "work", at: `127.0.0.1:${port}` });
      await connection.settled();
      return link;
    },
    close: async () => {
      await connection.close();
      pairing.dispose();
    },
  };
}
