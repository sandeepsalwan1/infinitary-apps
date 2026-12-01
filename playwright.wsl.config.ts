import { defineConfig } from "@playwright/test";

/**
 * The checks wsl.yml runs inside its WSL 2 computer (docs/linux-packages.md,
 * "A WSL computer"): each starts a stand-in home from the run's own source on
 * that computer, as root, while the computer's standard user runs the Ubuntu
 * package. The journey suite (playwright.config.ts) never runs them; the
 * request's `minutes` sets each check's time through `--timeout`.
 */
export default defineConfig({
  testDir: "tests/wsl",
  tsconfig: "./tsconfig.node.json",
  timeout: 30 * 60_000,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["json", { outputFile: "test-results/wsl-results.json" }]],
  outputDir: "test-results/wsl",
});
