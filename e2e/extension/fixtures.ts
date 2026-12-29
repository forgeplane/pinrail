import { test as base, chromium, errors, type BrowserContext, type Worker } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { scratch } from "../helpers/scratch";
import { loadState, root } from "../helpers/state";

// EXTENSION_DIST loads another build, such as one that may capture tabs
const dist = process.env.EXTENSION_DIST ?? path.join(root, "extension", "dist");
const pages = path.join(__dirname, "pages");

/**
 * The Chromium features turned off. Chromium lowers the priority of a hidden
 * tab's process, and these tests open the side panel as a tab, whose process
 * also runs the extension's service worker. A real side panel is visible, so
 * its process keeps its priority: PMProcessPriorityPolicy is off for that.
 * Chromium reads only the last --disable-features, so the others repeat the
 * ones Playwright turns off.
 */
const featuresOff = [
  "PMProcessPriorityPolicy",
  "AvoidUnnecessaryBeforeUnloadCheckSync",
  "DestroyProfileOnBrowserClose",
  "DialMediaRouteProvider",
  "GlobalMediaControls",
  "HttpsUpgrades",
  "LensOverlay",
  "MediaRouter",
  "PaintHolding",
  "ThirdPartyStoragePartitioning",
  "BlockOriginHeaderModificationOnRedirect",
  "Translate",
  "AutoDeElevate",
  "OptimizationHints",
];

/** How long the browser may take to start. It takes about a second. */
const START_WITHIN = 20_000;

/**
 * Starts the browser, and starts it again when it hangs. On macOS, Chromium
 * has hung once in about a thousand starts, before it began any of its helper
 * processes. The test then ran out of time, and so did its worker. A sample
 * of a hung browser's stacks is kept, as its cause is not known.
 */
async function launch(
  options: Parameters<typeof chromium.launchPersistentContext>[1],
): Promise<{ context: BrowserContext; profile: string }> {
  const start = async () => {
    const profile = scratch("pinrail-profile-");
    const hung = setTimeout(() => sampleBrowser(profile), START_WITHIN - 5_000);
    try {
      const context = await chromium.launchPersistentContext(profile, { ...options, timeout: START_WITHIN });
      return { context, profile };
    } finally {
      clearTimeout(hung);
    }
  };
  try {
    return await start();
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    console.warn(`e2e: the browser did not start within ${START_WITHIN / 1000} s, so it is started again`);
    return start();
  }
}

/** Writes what the browser with this profile is doing to a file, on macOS. */
function sampleBrowser(profile: string) {
  if (process.platform !== "darwin") return;
  const file = path.join(os.tmpdir(), `pinrail-browser-hang-${Date.now()}.txt`);
  try {
    // the first process with the profile is the browser, which starts the others
    const pid = execFileSync("pgrep", ["-f", `user-data-dir=${profile}`], { encoding: "utf8" }).split("\n")[0];
    execFileSync("sample", [pid, "1", "-file", file], { stdio: "ignore", timeout: 4_000 });
    console.warn(`e2e: the browser hangs while starting; its stacks are in ${file}`);
  } catch (error) {
    console.warn(`e2e: the browser hangs while starting, and could not be sampled: ${error}`);
  }
}

/** Serves the test pages on a free port of this computer. */
export function servePages(): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    const address = new URL(request.url ?? "/", "http://localhost");
    const name = path.basename(address.pathname);
    if (name === "late.svg") {
      // an image that arrives late, as a large one over a slow network does
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="rgb(0,128,0)"/></svg>`;
      setTimeout(
        () => response.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" }).end(svg),
        Number(address.searchParams.get("ms") ?? 0),
      );
      return;
    }
    const file = path.join(pages, name);
    if (!fs.existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    const type = path.extname(name) === ".css" ? "text/css" : "text/html";
    response.writeHead(200, { "Content-Type": `${type}; charset=utf-8` }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/**
 * A copy of the build whose manifest grants these optional permissions from
 * the start, or, with `localOnly`, reads only localhost and 127.0.0.1, as when
 * the person limits Pinrail's site access in Chrome.
 */
function withGranted(permissions: string[], localOnly: boolean): string {
  if (permissions.length === 0 && !localOnly) return dist;
  const copy = path.join(scratch("pinrail-extension-"), "dist");
  fs.cpSync(dist, copy, { recursive: true });
  const file = path.join(copy, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  // a host pattern, such as <all_urls>, is a host permission
  const hosts = permissions.filter((p) => p.includes("://") || p === "<all_urls>");
  const apis = permissions.filter((p) => !hosts.includes(p));
  manifest.permissions = [...manifest.permissions, ...apis];
  manifest.host_permissions = localOnly
    ? ["http://127.0.0.1/*", "http://localhost/*", ...hosts]
    : [...manifest.host_permissions, ...hosts];
  if (localOnly) manifest.optional_host_permissions = ["<all_urls>"];
  manifest.optional_permissions = (manifest.optional_permissions ?? []).filter((p: string) => !apis.includes(p));
  fs.writeFileSync(file, JSON.stringify(manifest));
  return copy;
}

type Fixtures = {
  /** The optional permissions that the person has granted, such as `debugger` or `<all_urls>`. */
  granted: string[];
  /** Whether the extension may read only localhost and 127.0.0.1, as when the person limits its site access. */
  localOnly: boolean;
  /** The browser's colour scheme. */
  scheme: "light" | "dark";
  /** Whether another extension puts a frame of its own on every page, as a password manager does. */
  otherExtension: boolean;
  /** Whether pages are laid out at the window's size, as Chrome's debugger leaves them, rather than at an emulated one. */
  windowSize: boolean;
  context: BrowserContext;
  worker: Worker;
  extensionId: string;
  /** The test pages, served from two origins. */
  site: { url: string; other: string };
};

/** A Chromium profile with the unpacked extension, and its service worker. */
export const test = base.extend<Fixtures>({
  granted: [[], { option: true }],
  localOnly: [false, { option: true }],
  scheme: ["light", { option: true }],
  otherExtension: [false, { option: true }],
  windowSize: [false, { option: true }],
  context: async ({ granted, localOnly, scheme, otherExtension, windowSize }, use) => {
    if (!fs.existsSync(path.join(dist, "manifest.json"))) {
      throw new Error("extension/dist is missing: run `npm run build` in extension/");
    }
    const extensions = [withGranted(granted, localOnly)];
    if (otherExtension) extensions.push(path.join(__dirname, "other-extension"));
    const loaded = extensions.join(",");
    // the bundled Chromium loads extensions headless
    const { context, profile } = await launch({
      channel: "chromium",
      colorScheme: scheme,
      ...(windowSize ? { viewport: null } : {}),
      // shop.test is a site outside localhost, served by the test pages
      args: [
        `--disable-extensions-except=${loaded}`,
        `--load-extension=${loaded}`,
        "--host-resolver-rules=MAP shop.test 127.0.0.1",
        `--disable-features=${featuresOff.join(",")}`,
      ],
    });
    await use(context);
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  },
  worker: async ({ context }, use) => {
    // the other extension has no worker, so the one there is Pinrail's
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    // the tests' own server, not a Pinrail app running on this computer
    await worker.evaluate((port) => chrome.storage.local.set({ port }), loadState().port);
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
