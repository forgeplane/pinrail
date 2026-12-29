import { test as base } from "@playwright/test";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { servePages } from "../extension/fixtures";
import { pairingWithCode } from "../extension/pairing";
import { loadState, personToken, root } from "../helpers/state";

const dist = path.join(root, "extension", "dist-firefox");
/** The extension's address, which Firefox draws at random for each profile unless it is set. */
const uuid = "5f0c7a52-3f0e-4f0b-9d0a-6b1d3c1f7e11";
export const extensionUrl = `moz-extension://${uuid}`;

/** The installed Firefox, or the one FIREFOX_BIN names. */
function installed(): string {
  const found = [
    process.env.FIREFOX_BIN,
    "/Applications/Firefox.app/Contents/MacOS/firefox",
    "/usr/bin/firefox",
    "/snap/bin/firefox",
  ].find((file) => file && fs.existsSync(file));
  if (!found) throw new Error("Firefox was not found: install it, or name its program in FIREFOX_BIN");
  return found;
}

/** Loads the side panel in a tab, beside `tab` when it names one. */
export async function openPanel(panel: Page, tab?: number) {
  // Firefox does not say when an extension's page has loaded, so this waits for what it shows
  await panel.evaluate(() => document.getElementById("root")?.remove()).catch(() => {});
  void panel.goto(`${extensionUrl}/panel.html${tab === undefined ? "" : `?tab=${tab}`}`).catch(() => {});
  await expect.poll(() => attribute(panel, "#root #status", "title").catch(() => null)).not.toBeNull();
}

type Fixtures = {
  firefox: Browser;
  /** The side panel in a tab, connected to the test's server with every scope. */
  panel: Page;
  /** The test pages, served from two origins. */
  site: { url: string; other: string };
};

/** Firefox with the extension, in a profile of its own. */
export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern
  firefox: async ({}, use) => {
    if (!fs.existsSync(path.join(dist, "manifest.json")))
      throw new Error("extension/dist-firefox is missing: run `npm run build:firefox` in extension/");
    const browser = await puppeteer.launch({
      browser: "firefox",
      executablePath: installed(),
      headless: true,
      defaultViewport: null,
      // Firefox opens an extension's pages for a driver only with this
      env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
      extraPrefsFirefox: {
        "extensions.webextensions.uuids": JSON.stringify({ "extension@pinrail.dev": uuid }),
        // a test run leaves the installed Firefox at its version
        "app.update.disabledForTesting": true,
        "app.update.auto": false,
        "app.update.background.enabled": false,
      },
    });
    await browser.installExtension(dist);
    await use(browser);
    await browser.close();
  },
  panel: async ({ firefox }, use) => {
    const { url, port } = loadState();
    const panel = await firefox.newPage();
    await openPanel(panel);
    // the tests' own server, not a Pinrail app running on this computer
    await panel.evaluate((port) => chrome.storage.local.set({ port }), port);
    await openPanel(panel);
    await press(panel, "Connect to Pinrail");
    let code = "";
    await expect.poll(async () => (code = (await text(panel, '[data-testid="pairing-code"]')) ?? "")).not.toBe("");
    let id: string | undefined;
    await expect.poll(async () => (id = await pairingWithCode(url, code.trim()))).toBeTruthy();
    const approved = await fetch(`${url}/api/v1/browser/pairings/${id}/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${personToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ scopes: ["sessions:read", "sessions:message", "browser:link", "terminals:attach"] }),
    });
    expect(approved.status, await approved.text()).toBeLessThan(300);
    await expect.poll(() => attribute(panel, "#status", "title")).toMatch(/^Connected to Pinrail /);
    await use(panel);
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

// The panel's policy forbids the scripts by which Puppeteer waits for an
// element and clicks it, so these look at the page again until it is there.

/** The text of an element, or null when there is none. */
export const text = (page: Page, selector: string) =>
  page.evaluate((selector) => document.querySelector(selector)?.textContent ?? null, selector);

/** An attribute of an element, or null when there is none. */
export const attribute = (page: Page, selector: string, name: string) =>
  page.evaluate((selector, name) => document.querySelector(selector)?.getAttribute(name) ?? null, selector, name);

/** Presses the panel's button, or menu item, whose name starts with `name`, once it is there and enabled. */
export async function press(panel: Page, name: string) {
  const pressed = () =>
    panel.evaluate((name) => {
      const found = [...document.querySelectorAll<HTMLElement>('button, [role^="menuitem"]')].find(
        (e) =>
          (e.getAttribute("aria-label") ?? e.innerText).trim().startsWith(name) &&
          !e.matches(":disabled") &&
          e.checkVisibility(),
      );
      found?.click();
      return found !== undefined;
    }, name);
  await expect.poll(pressed, { message: `the button ${name}` }).toBe(true);
}
