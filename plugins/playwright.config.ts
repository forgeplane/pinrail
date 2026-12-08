import { defineConfig } from "@playwright/test";

// Each plugin's tests/*.spec.ts, mounted under the pinrail-sdk harness.
// No server, no CLI.
export default defineConfig({
  testDir: __dirname,
  testMatch: /[^/]+\/tests\/.*\.spec\.ts$/,
  testIgnore: ["**/node_modules/**", "**/target/**"],
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [["list"]],
  // a CI runner gives the tests every core; Playwright's default is half
  workers: process.env.CI ? "100%" : undefined,
  use: { headless: true, trace: "retain-on-failure" },
  // Every test runs in Chromium. A test tagged @webkit also runs in WebKit,
  // which the app's window uses on macOS and Linux.
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" }, grep: /@webkit/ },
  ],
});
