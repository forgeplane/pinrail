import { defineConfig } from "@playwright/test";

// The browser extension, loaded unpacked into Chromium, against the same
// headless server as the CLI suite. `mise run test:extension` builds the
// extension into extension/dist first.
export default defineConfig({
  testDir: "./extension",
  globalSetup: "./helpers/global-setup.ts",
  globalTeardown: "./helpers/global-teardown.ts",
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
});
