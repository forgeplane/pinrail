import { test as base, chromium, type BrowserContext, type Worker } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { root } from "../helpers/state";

const dist = path.join(root, "extension", "dist");

/** A Chromium profile with the unpacked extension, and its service worker. */
export const test = base.extend<{ context: BrowserContext; worker: Worker; extensionId: string }>({
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    if (!fs.existsSync(path.join(dist, "manifest.json"))) {
      throw new Error("extension/dist is missing: run `npm run build` in extension/");
    }
    // the bundled Chromium loads extensions headless
    const context = await chromium.launchPersistentContext("", {
      channel: "chromium",
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    });
    await use(context);
    await context.close();
  },
  worker: async ({ context }, use) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    await use(worker);
  },
  extensionId: async ({ worker }, use) => {
    await use(new URL(worker.url()).host);
  },
});

export const expect = test.expect;
