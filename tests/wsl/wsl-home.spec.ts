import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { asWorker, evidenceFolder, standInHome } from "./wslComputer";

/**
 * The WSL computer's own check (docs/linux-packages.md, "A WSL computer"):
 * the Ubuntu package apt installed joins a home on the same computer by its
 * one-use link, runs the home's work through the worker's own systemd with
 * the sandbox on, and leaves when the home removes it. A check of the home's
 * own part, such as an update, starts from the same steps.
 */
test("the Ubuntu package joins a stand-in home on the WSL computer, runs its work through the user's systemd with the sandbox on, and leaves when the home removes it", async () => {
  const home = await standInHome();
  try {
    const joined = await asWorker("join", { INF_WSL_LINK: await home.link() });
    expect(joined.code, joined.out).toBe(0);
    const [device] = home.pairing.list();
    expect(device, "the home lists the computer that joined").toBeDefined();
    const deviceId = device?.id ?? "";

    await expect.poll(() => home.reached, { timeout: 120_000 }).toContain(deviceId);
    const look = await asWorker("sample");
    expect(look.code, look.out).toBe(0);
    expect(look.out).toContain("service active");
    expect(look.out).toContain("runs package");
    expect(look.out).toContain("--no-sandbox no");

    home.pairing.remove(deviceId);
    // Three looks in a row with nothing set up end the sample with 3.
    await expect
      .poll(async () => (await asWorker("sample")).code, { timeout: 300_000, intervals: [10_000] })
      .toBe(3);
  } finally {
    // What the home made of the computer, beside what the computer kept of itself.
    writeFileSync(
      join(evidenceFolder(), "home-devices.json"),
      `${JSON.stringify({ reached: home.reached, devices: home.pairing.list() }, null, 2)}\n`,
    );
    await home.close();
  }
});
