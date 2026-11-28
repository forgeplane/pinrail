import type { BrowserContext, Page, Worker } from "@playwright/test";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pinrail, pinrailJson } from "../helpers/pinrail";
import { scratch } from "../helpers/scratch";
import { cliEnv, loadState } from "../helpers/state";
import { expect, test } from "./fixtures";

// the light capture reads the shared site through its access, granted here as the person would
test.use({ granted: ["<all_urls>"] });
import { pair } from "./pairing";

const agent = (id: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id });
const shots = process.env.PANEL_SHOTS;

/**
 * Runs the CLI without blocking the test, and parses its JSON. A page
 * loads only while Playwright can answer the browser, so a command that
 * waits for a load cannot hold up the test's process as `pinrail` does.
 */
function pinrailWhileLoading(args: string[], env: NodeJS.ProcessEnv): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(loadState().cli, args, { cwd: os.tmpdir(), env: { ...cliEnv(), ...env } }, (error, stdout, stderr) => {
      if (error) reject(new Error(`pinrail ${args.join(" ")} failed: ${stderr}`));
      else resolve(JSON.parse(stdout));
    });
  });
}

type Site = { url: string; other: string };
type Shared = { page: Page; panel: Page; env: NodeJS.ProcessEnv; host: string; worker: Worker };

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
  return { page, panel, env, host: new URL(site.url).host, worker };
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
  expect(tabs[0]).toMatchObject({
    url: page.url(),
    title: "Shop",
    state: "shared",
    actions: false,
    capture: "light",
  });

  // the page's own error; the browser's own message for the failed request is full capture's
  await expect
    .poll(() => pinrailJson(["browser", "console", "--level", "error"], { env }).entries.map((e: any) => e.text))
    .toEqual(["price is missing for Pencil"]);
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
  await panel.getByText(/^Options and activity/).click();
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

test("an agent reads the elements and styles of a shared tab, pictures it and reloads it", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "page");
  const { page, env } = shared;
  await share(shared);
  await expect(page.locator("#result")).toHaveText("Prices: 404");

  const outline = pinrail(["browser", "dom", "form.cart", "--markdown"], { env });
  expect(outline.stderr).toBe("");
  expect(outline.stdout).toBe(
    [
      "form.cart[aria-label=Cart]",
      '  label[for=coupon] "Coupon"',
      "  input#coupon[type=text][name=coupon][placeholder=Code]",
      "  ul.items",
      '    li "Notebook"',
      '    li "Pencil"',
      '  button.checkout[type=button] "Check out"',
      '  output#result "Prices: 404"',
      "",
    ].join("\n"),
  );
  const html = pinrailJson(["browser", "dom", "ul.items li", "--html"], { env });
  expect(html).toMatchObject({ html: "<li>Notebook</li>", matches: 2, cut: false });
  const a11y = pinrail(["browser", "dom", "form.cart", "--a11y", "--markdown"], { env }).stdout;
  expect(a11y).toContain('form "Cart"');
  expect(a11y).toContain('button "Check out"');
  const missing = pinrail(["browser", "dom", ".no-such-element"], { env });
  expect(missing.code).toBe(2);
  expect(missing.stderr).toContain("No element matches .no-such-element.");

  const styles = pinrailJson(["browser", "styles", ".checkout", "--property", "color,background-color"], { env });
  expect(styles.computed).toEqual({ color: "rgb(255, 255, 255)", "background-color": "rgb(91, 95, 199)" });
  expect(styles.rules).toHaveLength(1);
  expect(styles.rules[0].selector).toBe(".checkout");
  expect(styles.rules[0].properties).toEqual({ color: "rgb(255, 255, 255)" });
  expect(styles.rules[0].source).toMatch(/shop\.html.*:\d+$/);

  const out = path.join(scratch("pinrail-shot-"), "checkout.png");
  const taken = pinrailJson(["browser", "screenshot", ".checkout", "--out", out], { env });
  const box = (await page.locator(".checkout").boundingBox())!;
  expect(taken).toMatchObject({ path: out, width: Math.round(box.width), height: Math.round(box.height) });
  expect(fs.readFileSync(out).subarray(1, 4).toString()).toBe("PNG");
  const whole = path.join(path.dirname(out), "page.png");
  expect(pinrail(["browser", "screenshot", "--full-page", "--out", whole], { env }).code).toBe(0);
  expect(fs.statSync(whole).size).toBeGreaterThan(fs.statSync(out).size);

  // a reload that waits answers with the errors the page logged while it loaded
  await page.evaluate(() => console.error("an error from before the reload"));
  const reloaded = await pinrailWhileLoading(["browser", "reload", "--wait"], env);
  expect(reloaded.loaded).toBe(true);
  const errors = reloaded.errors.map((entry: any) => entry.text);
  expect(errors).toContain("price is missing for Pencil");
  expect(errors).not.toContain("an error from before the reload");
  // the bodies of a request are kept by the debugger, in full capture only
  await expect(page.locator("#result")).toHaveText("Prices: 404");
  const light = pinrailJson(["browser", "network", "--grep", "prices.json"], { env }).requests.at(-1);
  const refused = pinrail(["browser", "request", light.id, "--body"], { env });
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain("full capture");

  await shared.panel.getByText(/^Options and activity/).click();
  // the commands above had the debugger for their moment only, so Chrome shows no debugging bar
  // the extension's own debugger session, apart from Playwright's: a command needs one
  const tabId = await shared.worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const attached = () =>
    shared.worker.evaluate(
      (tabId) =>
        chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", { expression: "1" }).then(
          () => true,
          () => false,
        ),
      tabId,
    );
  await expect.poll(attached).toBe(false);
  const full = shared.panel.getByRole("checkbox", { name: /^Full capture/ });
  await full.click();
  await expect(full).toBeChecked();
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].capture).toBe("full");
  expect(await attached()).toBe(true);
  await page.reload();
  await expect(page.locator("#result")).toHaveText("Prices: 404");
  // what the browser itself logs, such as a failed request
  await expect
    .poll(() => pinrailJson(["browser", "console", "--level", "error"], { env }).entries.map((e: any) => e.text))
    .toContainEqual(expect.stringContaining("404 (Not Found)"));
  const prices = pinrailJson(["browser", "network", "--grep", "prices.json"], { env }).requests.at(-1);
  const read = pinrailJson(["browser", "request", prices.id, "--body"], { env });
  expect(read.response_body).toEqual({ text: "", cut: false, length: 0 });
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
  const refused = pinrail(["browser", "dom"], { env });
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain("moved to another site");

  await panel.getByRole("button", { name: `Share ${moved}` }).click();
  await expect(panel.getByLabel("Shared tab")).toContainText(`Sharing ${moved} with this session`);
  expect(pinrailJson(["browser", "tabs"], { env }).tabs[0].state).toBe("shared");
  expect(pinrail(["browser", "dom", "h1"], { env }).code).toBe(0);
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
  if (shots) {
    // the browser's debugging bar has just changed the window's size
    await panel.waitForTimeout(500);
    await panel.screenshot({ path: `${shots}/share-shared.png` });
  }
  await panel.getByRole("button", { name: "Send to the agent" }).click();
  await expect(panel.getByTestId("sent-message")).toContainText(offer);
  await expect(panel.getByRole("button", { name: "Send to the agent" })).toHaveCount(0);
  expect(pinrail(["status", "Reading the page"], { env }).stdout).toContain("pinrail browser --help");

  await panel.getByRole("button", { name: "Stop sharing" }).click();
  await expect(panel.getByLabel("Share this tab")).toContainText(`Shared ${host} before`);
  await expect(panel.getByTitle(`You shared ${host} with this session before.`)).toBeVisible();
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
        const born = Date.now();
        this.addEventListener("close", (e) => {
          // why each link closed, for the message of a failure
          const seen = globalThis as unknown as { closes?: unknown[] };
          seen.closes = [...(seen.closes ?? []), { code: e.code, reason: e.reason, after: Date.now() - born }];
        });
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

  const links = await worker.evaluate(() => {
    const seen = globalThis as unknown as { links: number; closes?: unknown[] };
    return { links: seen.links, closes: seen.closes };
  });
  expect(links.links, `links closed: ${JSON.stringify(links.closes ?? [])}`).toBe(1);
  await page.evaluate(() => console.log("still here after the wait"));
  const waited = pinrailJson(["browser", "console", "--wait-for", "still here", "--since", cursor], { env });
  expect(waited.entries[0].text).toBe("still here after the wait");
  expect(pinrail(["browser", "dom", "h1", "--markdown"], { env }).stdout).toBe('h1 "Shop"\n');
});

test("the agent opens pages and runs JavaScript in a tab only once the person allows it", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "actions");
  const { page, panel, env } = shared;
  await share(shared);

  const refused = pinrail(["browser", "eval", "document.title"], { env });
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain("actions");

  await panel.getByText(/^Options and activity/).click();
  const allow = panel.getByRole("checkbox", { name: "Let the agent open pages and run JavaScript in this tab" });
  // the box shows what the worker keeps, a moment after the click
  await allow.click();
  await expect(allow).toBeChecked();
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].actions).toBe(true);
  expect(pinrailJson(["browser", "eval", "document.querySelector('h1').textContent"], { env }).value).toBe("Shop");
  expect(pinrailJson(["browser", "eval", "Promise.resolve(1 + 2)"], { env }).value).toBe(3);
  expect(pinrailJson(["browser", "eval", "missing.thing"], { env }).threw).toContain("ReferenceError");

  const opened = await pinrailWhileLoading(["browser", "navigate", `${site.url}/shop.html?step=2`], env);
  expect(opened.navigated).toBe(`${site.url}/shop.html?step=2`);
  await expect(page).toHaveURL(/step=2/);
  await expect(panel.getByLabel("Shared tab")).toContainText("navigate");
});
