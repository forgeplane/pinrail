import { defineConfig } from "@playwright/test";
import os from "node:os";

// each worker has a core of its own (helpers/state.ts), set here so that
// the setup, the teardown and every worker see it
process.env.E2E_CORE_PER_WORKER = "1";
// EXTENSION_WORKERS sets how many workers, else one for every two CPUs
const workers = Number(process.env.EXTENSION_WORKERS) || Math.max(1, Math.floor(os.availableParallelism() / 2));

// The browser extension, loaded unpacked into Chromium, against the same
// headless server as the CLI suite. `mise run test:extension` builds the
// extension into extension/dist first.
export default defineConfig({
  testDir: "./extension",
  globalSetup: "./helpers/global-setup.ts",
  globalTeardown: "./helpers/global-teardown.ts",
  workers,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
});
