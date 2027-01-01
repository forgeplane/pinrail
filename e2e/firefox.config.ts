import { defineConfig } from "@playwright/test";
import extension from "./extension.config";

// The browser extension's Firefox build, in the Firefox installed on this
// computer, against the same headless server as the Chromium suite.
// Playwright loads no extensions into Firefox, so Puppeteer drives it.
// `mise run test:firefox` builds the extension into extension/dist-firefox
// first.
export default defineConfig({
  ...extension,
  testDir: "./firefox",
  workers: Number(process.env.EXTENSION_WORKERS) || 2,
  // the first tests start Firefox too, which is slow on CI's computers
  timeout: 90_000,
  use: {},
});
