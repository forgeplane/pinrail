import type { Page } from "puppeteer-core";
import path from "node:path";
import { pinrail, pinrailJson, pinrailWhileLoading } from "../helpers/pinrail";
import { scratch } from "../helpers/scratch";
import { attribute, expect, openPanel, press, test, text } from "./fixtures";

type Site = { url: string; other: string };

/** Opens the shop page, and the panel beside it at the session of a new agent. */
async function beside(page: Page, panel: Page, site: Site, name: string, query = "") {
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: `firefox-${name}-${Date.now()}` };
  expect(pinrail(["status", "--start", `Fix the ${name} checkout`], { env }).code).toBe(0);
  await page.goto(`${site.url}/shop.html${query}`);
  // the panel is a page of its own here, so it is told which tab it is beside
  const tab = await panel.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  await openPanel(panel, tab);
  await press(panel, `Fix the ${name} checkout`);
  return env;
}

/** Shares the page from the panel, reloading it. */
async function share(page: Page, panel: Page, how: string) {
  await press(panel, "More ways to share");
  await press(panel, how);
  const reloaded = page.waitForNavigation();
  await press(panel, "Share and reload");
  await expect.poll(() => text(panel, '[aria-label="Shared tab"]')).toContain("shared");
  await reloaded;
}

test("an agent reads the console and the network of a shared tab", async ({ firefox, panel, site }) => {
  const page = await firefox.newPage();
  const env = await beside(page, panel, site, "read");
  await share(page, panel, "Share read only");
  // full capture needs the debugger, which Firefox does not have
  expect(await attribute(panel, '[aria-label="Full capture"]', "title")).toBeNull();
  expect(await attribute(panel, '[aria-label="Allow actions"]', "aria-pressed")).toBe("false");

  await expect
    .poll(() => pinrailJson(["browser", "console", "--level", "error"], { env }).entries.map((e: any) => e.text))
    .toEqual(["price is missing for Pencil"]);
  const logged = pinrailJson(["browser", "console", "--grep", "shop loaded"], { env }).entries.at(-1);
  expect(logged).toMatchObject({ text: "shop loaded {items: 2, coupon: null}", url: page.url() });
  expect(logged.line).toBeGreaterThan(1);

  // the page has no icon, which Firefox asks for as a request of the page
  const failed = pinrailJson(["browser", "network", "--failed", "--grep", "prices"], { env }).requests;
  expect(failed).toHaveLength(1);
  expect(failed[0]).toMatchObject({ method: "GET", url: `${site.url}/prices.json`, status: 404, type: "fetch" });
  const request = pinrailJson(["browser", "request", failed[0].id, "--headers"], { env });
  expect(request.request_headers.Authorization).toBe("[redacted]");

  const cursor = pinrailJson(["browser", "console"], { env }).cursor;
  await page.click(".checkout");
  const waited = pinrailJson(["browser", "console", "--wait-for", "total is not", "--since", cursor], { env });
  expect(waited.entries[0]).toMatchObject({ kind: "exception", level: "error" });
  expect(waited.entries[0].stack[0].url).toBe(page.url());

  const dom = pinrailJson(["browser", "dom", ".cart"], { env });
  expect(JSON.stringify(dom)).toContain("Check out");
  const storage = pinrail(["browser", "storage"], { env });
  expect(storage.code, storage.stderr).toBe(0);
  const shot = pinrailJson(["browser", "screenshot", "--out", path.join(scratch("pinrail-shot-"), "shop.png")], {
    env,
  });
  expect(shot.width).toBeGreaterThan(100);

  await press(panel, "Stop sharing");
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs).toEqual([]);
});

test("an agent runs JavaScript in a shared tab, and opens pages in it", async ({ firefox, panel, site }) => {
  const page = await firefox.newPage();
  const env = await beside(page, panel, site, "act");
  await share(page, panel, "Share with actions");
  expect(pinrailJson(["browser", "eval", "document.title"], { env }).value).toBe("Shop");
  expect(pinrailJson(["browser", "eval", "missing.price"], { env }).threw).toContain("ReferenceError: missing");

  // a page whose policy forbids eval
  const opened = await pinrailWhileLoading(["browser", "navigate", `${site.url}/policy.html`], env);
  expect(opened.loaded).toBe(true);
  const value = pinrailJson(["browser", "eval", "[document.title, shop.items.length]"], { env });
  expect(value).toMatchObject({ value: ["Policy", 2] });
  expect(pinrailJson(["browser", "eval", "missing.price"], { env }).threw).toContain("ReferenceError: missing");

  // what only the debugger can do says so
  const refused = pinrail(["browser", "throttle", "--cpu", "4"], { env });
  expect(refused.code).not.toBe(0);
  expect(refused.stderr).toContain("needs Chrome or another Chromium browser");
});
