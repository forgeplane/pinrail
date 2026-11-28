import type { BrowserContext, Page, Worker } from "@playwright/test";
import { pinrail, pinrailJson } from "../helpers/pinrail";
import { expect, test } from "./fixtures";
import { pair } from "./pairing";

const agent = (id: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id });
const shots = process.env.PANEL_SHOTS;

// the browser asks the person for the debugger the first time a tab is
// shared, which nobody answers here
test.use({ granted: ["debugger"] });

type Site = { url: string; other: string };
type Shared = { page: Page; panel: Page; env: NodeJS.ProcessEnv; host: string };

/** Opens the shop page and the panel beside it, at the session of a new agent. */
async function beside(
  context: BrowserContext,
  extensionId: string,
  worker: Worker,
  site: Site,
  name: string,
): Promise<Shared> {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
  const env = agent(`${name}-${Date.now()}`);
  expect(pinrail(["status", "--start", `Fix the ${name} checkout`], { env }).code).toBe(0);
  const page = await context.newPage();
  await page.goto(`${site.url}/shop.html?other=${encodeURIComponent(`${site.other}/shop.html`)}`);
  // the panel is a page of its own here, so it is told which tab it is beside
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 400, height: 720 });
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await panel.getByRole("button", { name: new RegExp(`Fix the ${name} checkout`) }).click();
  return { page, panel, env, host: new URL(site.url).host };
}

/** Shares the page with the open session, reloading it. */
async function share({ panel, host }: Shared) {
  await panel.getByRole("button", { name: "Share this tab" }).click();
  await expect(panel.getByLabel("Share this tab")).toContainText("console messages, network requests");
  if (shots) await panel.screenshot({ path: `${shots}/share-ask.png` });
  await panel.getByRole("button", { name: "Share and reload" }).click();
  await expect(panel.getByLabel("Shared tab")).toContainText(`Sharing ${host} with this session`);
}

test("an agent reads the console and the network of a tab shared with its session", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "share");
  const { page, panel, env } = shared;
  // nothing is shared yet, and the CLI says what to do
  const before = pinrail(["browser", "console"], { env });
  expect(before.code, before.stderr).toBe(2);
  expect(before.stderr).toContain("share a tab");

  await share(shared);
  await expect(page.locator("#result")).toHaveText("Prices: 404");

  const tabs = pinrailJson(["browser", "tabs"], { env }).tabs;
  expect(tabs).toHaveLength(1);
  expect(tabs[0]).toMatchObject({ url: page.url(), title: "Shop", state: "shared", actions: false });

  // the page's own error, and the one the browser logs for the failed request
  await expect
    .poll(() => pinrailJson(["browser", "console", "--level", "error"], { env }).entries.map((e: any) => e.text))
    .toEqual(expect.arrayContaining(["price is missing for Pencil", expect.stringContaining("404 (Not Found)")]));
  // logged again by the reload: the browser describes an object only as it is logged
  const logged = pinrailJson(["browser", "console", "--grep", "shop loaded"], { env }).entries.at(-1);
  expect(logged.text).toBe("shop loaded {items: 2, coupon: null}");
  expect(logged.url).toBe(page.url());

  const failed = pinrailJson(["browser", "network", "--failed"], { env }).requests;
  expect(failed).toHaveLength(1);
  expect(failed[0]).toMatchObject({ method: "GET", url: `${site.url}/prices.json`, status: 404, type: "fetch" });
  const request = pinrailJson(["browser", "request", failed[0].id, "--headers"], { env });
  // the page's credentials stay in the browser
  expect(request.request_headers.Authorization).toBe("[redacted]");

  // what an agent reads, as it reads it
  const markdown = pinrail(["browser", "network", "--failed", "--markdown"], { env }).stdout;
  expect(markdown).toContain("1 request from Shop");
  expect(markdown).toMatch(/- r_\d+ {2}GET {2}\/prices\.json {2}404 {2}fetch/);
  expect(markdown).toMatch(/Next: pinrail browser network --since n_\d+/);

  // the panel lists what the agent ran, the latest first
  const activity = panel.getByRole("list", { name: "What the agent did" });
  await expect(activity.getByRole("listitem")).toContainText([
    "network --failed",
    /request r_\d+/,
    "network --failed",
    "console --grep shop loaded",
    "console --level error",
  ]);
  if (shots) await panel.screenshot({ path: `${shots}/share-activity.png` });

  // an uncaught error after the cursor, which a waiting read is answered with
  const cursor = pinrailJson(["browser", "console"], { env }).cursor;
  await page.locator(".checkout").click();
  const waited = pinrailJson(["browser", "console", "--wait-for", "total is not", "--since", cursor], { env });
  expect(waited.entries[0]).toMatchObject({ kind: "exception", level: "error" });
  expect(waited.entries[0].text).toContain("TypeError: total is not a function");
  expect(waited.entries[0].stack[0].url).toBe(page.url());
  const none = pinrail(["browser", "console", "--wait-for", "never logged", "--since", cursor, "--timeout", "1"], {
    env,
  });
  expect(none.code).toBe(4);

  // another session reads nothing of the tab
  const other = agent(`other-${Date.now()}`);
  expect(pinrail(["status", "--start", "Something else"], { env: other }).code).toBe(0);
  expect(pinrailJson(["browser", "tabs"], { env: other }).tabs).toEqual([]);
  expect(pinrail(["browser", "console"], { env: other }).code).toBe(2);

  await panel.getByRole("button", { name: "Stop sharing" }).click();
  await expect(panel.getByRole("button", { name: "Share again" })).toBeVisible();
  expect(pinrailJson(["browser", "tabs"], { env }).tabs).toEqual([]);
});

test("a shared tab that moves to another site is paused until the person shares that site", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "move");
  const { page, panel, env } = shared;
  await share(shared);
  await expect
    .poll(() => pinrailJson(["browser", "console"], { env }).entries.length, { timeout: 15_000 })
    .toBeGreaterThan(0);
  const cursor = pinrailJson(["browser", "console"], { env }).cursor;

  await page.locator("#elsewhere").click();
  await expect(page).toHaveURL(new RegExp(`^${site.other}`));
  const moved = new URL(site.other).host;
  await expect(panel.getByLabel("Shared tab")).toContainText(`This tab moved to ${moved}. Sharing is paused.`);
  if (shots) await panel.screenshot({ path: `${shots}/share-paused.png` });
  expect(pinrailJson(["browser", "tabs"], { env }).tabs[0].state).toBe("paused");
  // nothing of the other site reached the app
  expect(pinrailJson(["browser", "console", "--since", cursor], { env }).entries).toEqual([]);
  const requests = pinrailJson(["browser", "network"], { env }).requests;
  expect(requests.filter((r: any) => r.url?.startsWith(site.other))).toEqual([]);

  await panel.getByRole("button", { name: `Share ${moved}` }).click();
  await expect(panel.getByLabel("Shared tab")).toContainText(`Sharing ${moved} with this session`);
  expect(pinrailJson(["browser", "tabs"], { env }).tabs[0].state).toBe("shared");
});

test("the panel offers to tell the agent about the tab, and to share a site again", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "tell");
  const { panel, env, host } = shared;
  await share(shared);
  const offer = `The tab ${site.url} is shared with you. Run \`pinrail browser --help\`.`;
  await expect(panel.getByLabel("Shared tab")).toContainText(offer);
  if (shots) await panel.screenshot({ path: `${shots}/share-shared.png` });
  await panel.getByRole("button", { name: "Send to the agent" }).click();
  await expect(panel.getByTestId("sent-message")).toContainText(offer);
  await expect(panel.getByRole("button", { name: "Send to the agent" })).toHaveCount(0);
  expect(pinrail(["status", "Reading the page"], { env }).stdout).toContain("pinrail browser --help");

  await panel.getByRole("button", { name: "Stop sharing" }).click();
  await expect(panel.getByLabel("Share this tab")).toContainText(`You shared ${host} with this session before.`);
  if (shots) await panel.screenshot({ path: `${shots}/share-again.png` });
  await panel.getByRole("button", { name: "Share again" }).click();
  await expect(panel.getByLabel("Shared tab")).toContainText(`Sharing ${host} with this session`);
  expect(pinrailJson(["browser", "tabs"], { env }).tabs).toHaveLength(1);
});

test("a shared tab that stays idle for minutes is still read over the same link", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  test.setTimeout(240_000);
  // counts the links the worker opens from here on
  await worker.evaluate(() => {
    const counted = globalThis as unknown as { links: number; WebSocket: typeof WebSocket };
    const Real = counted.WebSocket;
    counted.links = 0;
    counted.WebSocket = class extends Real {
      constructor(url: string | URL) {
        super(url);
        counted.links += 1;
      }
    };
  });
  const shared = await beside(context, extensionId, worker, site, "idle");
  const { page, env } = shared;
  await share(shared);
  await expect.poll(() => pinrailJson(["browser", "console"], { env }).entries.length).toBeGreaterThan(0);
  const cursor = pinrailJson(["browser", "console"], { env }).cursor;

  // nothing happens in the page or the panel, for longer than the browser
  // lets an idle service worker live, and than the app lets a link stay silent
  await page.waitForTimeout(150_000);

  expect(await worker.evaluate(() => (globalThis as unknown as { links: number }).links)).toBe(1);
  await page.evaluate(() => console.log("still here after the wait"));
  const waited = pinrailJson(["browser", "console", "--wait-for", "still here", "--since", cursor], { env });
  expect(waited.entries[0].text).toBe("still here after the wait");
});
