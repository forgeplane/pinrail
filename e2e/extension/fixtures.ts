import { test as base, chromium, type BrowserContext, type Worker } from "@playwright/test";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { root } from "../helpers/state";

// EXTENSION_DIST loads another build, such as one that may capture tabs
const dist = process.env.EXTENSION_DIST ?? path.join(root, "extension", "dist");
const pages = path.join(__dirname, "pages");

/** Serves the test pages on a free port of this computer. */
function servePages(): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    const name = path.basename(new URL(request.url ?? "/", "http://localhost").pathname);
    const file = path.join(pages, name);
    if (!fs.existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

type Fixtures = {
  context: BrowserContext;
  worker: Worker;
  extensionId: string;
  /** The test pages, served from two origins. */
  site: { url: string; other: string };
};

/** A Chromium profile with the unpacked extension, and its service worker. */
export const test = base.extend<Fixtures>({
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
  // eslint-disable-next-line no-empty-pattern
  site: async ({}, use) => {
    const servers = [await servePages(), await servePages()];
    const [url, other] = servers.map((server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    await use({ url, other });
    for (const server of servers) server.close();
  },
});

export const expect = test.expect;
