import type { BrowserContext, Page, Worker } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pinrail, pinrailJson, pinrailWhileLoading } from "../helpers/pinrail";
import { scratch } from "../helpers/scratch";
import { loadState } from "../helpers/state";
import { expect, test } from "./fixtures";
import { pair, shareReadOnly } from "./pairing";
import { socketServer } from "./socketServer";

const agent = (id: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id });
const shots = process.env.PANEL_SHOTS;

type Site = { url: string; other: string };
type Shared = { page: Page; panel: Page; env: NodeJS.ProcessEnv; host: string; worker: Worker };

/** Opens the shop page and the panel beside it, at the session of a new agent. */
async function beside(
  context: BrowserContext,
  extensionId: string,
  worker: Worker,
  site: Site,
  name: string,
  scopes: string[] = [],
): Promise<Shared> {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link", ...scopes]);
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

/** Shares the page with the open session, reloading it, and waits for the reload. */
async function share({ page, panel, host }: Pick<Shared, "page" | "panel" | "host">) {
  await shareReadOnly(panel);
  await expect(panel.getByLabel("Share this tab")).toContainText("console messages, network requests");
  if (shots) await panel.screenshot({ path: `${shots}/share-ask.png` });
  // the panel can say the tab is shared while the page still loads
  const reloaded = page.waitForEvent("load");
  await panel.getByRole("button", { name: "Share and reload" }).click();
  await expect(panel.getByLabel("Shared tab")).toContainText(`${host} shared`);
  await reloaded;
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
  await panel.getByTitle("Show what the agent did").click();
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
  await expect(panel.getByRole("button", { name: "More ways to share" })).toBeVisible();
  expect(pinrailJson(["browser", "tabs"], { env }).tabs).toEqual([]);
});

test("a tab shared with two sessions stays shared with one when the other stops", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const first = await beside(context, extensionId, worker, site, "first");
  const { page, panel, env, host } = first;
  await share(first);
  await expect(page.locator("#result")).toHaveText("Prices: 404");

  // a second session opens beside the same tab, which it does not have yet
  const second = agent(`second-${Date.now()}`);
  expect(pinrail(["status", "--start", "Fix the second checkout"], { env: second }).code).toBe(0);
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const other = await context.newPage();
  await other.setViewportSize({ width: 400, height: 720 });
  await other.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await other.getByRole("button", { name: /Fix the second checkout/ }).click();
  const unshared = other.getByLabel("Share this tab");
  await expect(unshared).toContainText("also shared with 1 other session");
  expect(pinrailJson(["browser", "tabs"], { env: second }).tabs).toEqual([]);

  // the site was shared before, so it is added to this session at once; the first keeps it
  await shareReadOnly(other);
  await expect(other.getByLabel("Shared tab")).toContainText(`${host} shared`);
  await expect(other.getByLabel("Shared tab")).toContainText("also shared with 1 other session");
  await expect(panel.getByLabel("Shared tab")).toContainText("also shared with 1 other session");
  // the other session is named by its current name
  expect(pinrail(["status", "--start", "Fix the renamed checkout"], { env }).code).toBe(0);
  const alsoShared = other.getByLabel("Shared tab").getByText("also shared with 1 other session");
  await alsoShared.hover();
  await expect(alsoShared).toHaveAttribute("title", "Also shared with “Fix the renamed checkout”");
  if (shots) await other.screenshot({ path: `${shots}/share-two-sessions.png` });
  expect(pinrailJson(["browser", "tabs"], { env: second }).tabs).toHaveLength(1);
  expect(pinrailJson(["browser", "tabs"], { env }).tabs).toHaveLength(1);

  // the options are each session's own
  const allow = other.getByRole("button", { name: "Allow actions" });
  await allow.click();
  await expect(allow).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByRole("button", { name: "Allow actions" })).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env: second }).tabs[0].actions).toBe(true);
  expect(pinrailJson(["browser", "tabs"], { env }).tabs[0].actions).toBe(false);
  expect(pinrailJson(["browser", "eval", "document.title"], { env: second }).value).toBe("Shop");
  expect(pinrail(["browser", "eval", "document.title"], { env }).stderr).toContain("actions");

  const show = other.getByRole("button", { name: "Hide cookie and authorization headers" });
  await show.click();
  await expect(show).toHaveAttribute("aria-pressed", "false");
  // the request of the reload, after what the first session read before it
  const since = pinrailJson(["browser", "network"], { env }).cursor;
  await page.reload();
  await expect(page.locator("#result")).toHaveText("Prices: 404");
  const latest = () =>
    pinrailJson(["browser", "network", "--grep", "prices.json", "--since", since], { env }).requests.at(-1);
  await expect.poll(() => latest()?.status).toBe(404);
  const prices = latest().id;
  const headers = (env: NodeJS.ProcessEnv) =>
    pinrailJson(["browser", "request", prices, "--headers"], { env }).request_headers.Authorization;
  expect(headers(second)).toBe("Bearer secret-of-the-page");
  expect(headers(env)).toBe("[redacted]");

  // each panel lists what its own agent did
  await expect(other.getByTitle("Show what the agent did")).toContainText("Ran 1 script · read");
  await other.getByTitle("Show what the agent did").click();
  await expect(other.getByRole("list", { name: "What the agent did" })).toContainText("eval");
  await panel.getByTitle("Show what the agent did").click();
  const own = panel.getByRole("list", { name: "What the agent did" });
  await expect(own).toContainText("network --grep");
  // its own eval, refused, and not the other session's, which ran
  await expect(own.getByRole("listitem").filter({ hasText: "eval" })).toHaveCount(1);
  await expect(own.getByRole("listitem").filter({ hasText: "eval" })).toContainText("Refused");

  // the first session stops: the second keeps the tab and reads on
  await panel.getByRole("button", { name: "Stop sharing" }).click();
  await expect(panel.getByLabel("Share this tab")).toContainText("also shared with 1 other session");
  await expect(other.getByLabel("Shared tab")).not.toContainText("also shared");
  expect(pinrailJson(["status", "Still checking"], { env }).browser_notice).toContain("is no longer shared with you.");
  expect(pinrailJson(["browser", "tabs"], { env }).tabs).toEqual([]);
  expect(pinrailJson(["browser", "tabs"], { env: second }).tabs).toHaveLength(1);
  await page.evaluate(() => console.log("after the first session stopped"));
  const read = pinrailJson(["browser", "console", "--wait-for", "after the first session stopped"], { env: second });
  expect(read.matched).toBe(true);
  expect(pinrail(["browser", "dom", "h1", "--markdown"], { env: second }).stdout).toBe('h1 "Shop"\n');
});

test("a paused tab stays shared with all its sessions when sharing the new site fails", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const first = await beside(context, extensionId, worker, site, "rollback");
  const { page, panel, env } = first;
  await share(first);
  const second = agent(`rollback-second-${Date.now()}`);
  expect(pinrail(["status", "--start", "Check the moved rollback"], { env: second }).code).toBe(0);
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const other = await context.newPage();
  await other.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await other.getByRole("button", { name: /Check the moved rollback/ }).click();
  await shareReadOnly(other);
  await expect(other.getByLabel("Shared tab")).toContainText("also shared with 1 other session");

  await page.locator("#elsewhere").click();
  const moved = new URL(site.other).host;
  await expect(panel.getByLabel("Shared tab")).toContainText(`Paused · moved to ${moved}`);
  // the browser refuses to run the capture scripts in the new site's page, once
  await worker.evaluate(() => {
    const real = chrome.scripting.executeScript.bind(chrome.scripting);
    chrome.scripting.executeScript = ((..._args: Parameters<typeof real>) => {
      chrome.scripting.executeScript = real;
      return Promise.reject(new Error("refused for the test"));
    }) as typeof real;
  });
  await panel.getByRole("button", { name: "Share", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("refused for the test");
  // both sessions still have the paused tab
  await expect(panel.getByLabel("Shared tab")).toContainText(`Paused · moved to ${moved}`);
  await expect(other.getByLabel("Shared tab")).toContainText(`Paused · moved to ${moved}`);
  expect(pinrailJson(["browser", "tabs"], { env }).tabs[0].state).toBe("paused");
  expect(pinrailJson(["browser", "tabs"], { env: second }).tabs[0].state).toBe("paused");

  // sharing it again works, for the first session alone
  await panel.getByRole("button", { name: "Share", exact: true }).click();
  await expect(panel.getByLabel("Shared tab")).toContainText(`${moved} shared`);
  expect(pinrailJson(["browser", "tabs"], { env }).tabs[0].state).toBe("shared");
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env: second }).tabs).toEqual([]);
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
  expect(reloaded.failed_requests).toContainEqual(
    expect.objectContaining({ url: expect.stringContaining("prices.json"), status: 404 }),
  );
  // the bodies of a request are kept by the debugger, in full capture only
  await expect(page.locator("#result")).toHaveText("Prices: 404");
  const light = pinrailJson(["browser", "network", "--grep", "prices.json"], { env }).requests.at(-1);
  const refused = pinrail(["browser", "request", light.id, "--body"], { env });
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain("full capture");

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
  const full = shared.panel.getByRole("button", { name: "Full capture" });
  await full.click();
  await expect(full).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].capture).toBe("full");
  expect(await attached()).toBe(true);
  await page.reload();
  await expect(page.locator("#result")).toHaveText("Prices: 404");
  // what the browser itself logs, such as a failed request
  await expect
    .poll(() => pinrailJson(["browser", "console", "--level", "error"], { env }).entries.map((e: any) => e.text))
    .toContainEqual(expect.stringContaining("404 (Not Found)"));
  // the browser gives the body once the response has finished loading, of
  // the request after the reload, which can be listed a moment after its error
  await expect
    .poll(() => {
      const prices = pinrailJson(["browser", "network", "--grep", "prices.json"], { env }).requests.at(-1);
      return pinrailJson(["browser", "request", prices.id, "--body"], { env }).response_body;
    })
    .toEqual({ text: "", cut: false, length: 0 });
});

test("in full capture, an agent reads the messages of the page's WebSocket", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  // the server answers a join with a message that is not valid JSON
  const server = await socketServer((message) => (message.includes("join") ? '{"price": 12,' : "{}"));
  try {
    const shared = await beside(context, extensionId, worker, site, "socket");
    const { page, panel, env } = shared;
    await share(shared);
    const full = panel.getByRole("button", { name: "Full capture" });
    await full.click();
    await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].capture).toBe("full");

    await page.evaluate(
      (url) =>
        new Promise<void>((resolve) => {
          const socket = new WebSocket(url);
          socket.onopen = () => socket.send(JSON.stringify({ op: "join", room: "prices" }));
          socket.onmessage = () => resolve();
        }),
      server.url,
    );
    // the events reach the app a moment after the page saw them
    const listed = () => pinrailJson(["browser", "network", "--grep", "/live"], { env }).requests.at(-1);
    await expect.poll(listed).toMatchObject({ type: "websocket", frames_sent: 1, frames_received: 1 });
    const socket = listed();
    const read = pinrailJson(["browser", "frames", socket.id], { env });
    expect(read.frames).toMatchObject([
      { direction: "sent", opcode: 1, text: '{"op":"join","room":"prices"}' },
      { direction: "received", opcode: 1, text: '{"price": 12,' },
    ]);
    const printed = pinrail(["browser", "frames", socket.id, "--markdown"], { env }).stdout;
    expect(printed).toContain("received  ");
    expect(printed).toContain('{"price": 12,');
    expect(printed).toContain(`Next: pinrail browser frames ${socket.id} --since ${read.cursor}`);
    expect(pinrailJson(["browser", "frames", socket.id, "--since", read.cursor], { env }).frames).toEqual([]);
  } finally {
    server.close();
  }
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
  await expect(panel.getByLabel("Shared tab")).toContainText(`Paused · moved to ${moved}`);
  if (shots) await panel.screenshot({ path: `${shots}/share-paused.png` });
  expect(pinrailJson(["browser", "tabs"], { env }).tabs[0].state).toBe("paused");
  // nothing of the other site reached the app
  expect(pinrailJson(["browser", "console", "--since", cursor], { env }).entries).toEqual([]);
  const requests = pinrailJson(["browser", "network"], { env }).requests;
  expect(requests.filter((r: any) => r.url?.startsWith(site.other))).toEqual([]);
  const refused = pinrail(["browser", "dom"], { env });
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain("moved to another site");

  await panel.getByRole("button", { name: "Share", exact: true }).click();
  await expect(panel.getByLabel("Shared tab")).toContainText(moved);
  expect(pinrailJson(["browser", "tabs"], { env }).tabs[0].state).toBe("shared");
  expect(pinrail(["browser", "dom", "h1"], { env }).code).toBe(0);
});

test("the agent learns about shared tabs automatically without Tell agent, and can share a site again", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "tell");
  const { panel, env, host } = shared;
  await share(shared);
  await expect(panel.getByRole("button", { name: "Tell agent" })).toHaveCount(0);
  await expect(
    panel.getByTitle(`Sharing ${host} with this session. The agent learns about this tab with your next message.`),
  ).toBeVisible();
  if (shots) {
    // the browser's debugging bar has just changed the window's size
    await panel.waitForTimeout(500);
    await panel.screenshot({ path: `${shots}/share-shared.png` });
  }

  // the prompt hook tells the agent about the tab beside the panel once, and nothing while it is unchanged
  const { url } = loadState();
  const reportPrompt = async (prompt: string) => {
    const res = await fetch(`${url}/api/v1/sessions/claude-code/${env.CLAUDE_CODE_SESSION_ID}/reports`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: "prompt",
        at: new Date().toISOString(),
        detail: { prompt },
        accepts_context: true,
      }),
    });
    return { status: res.status, body: res.status === 200 ? await res.json() : null };
  };
  await expect
    .poll(async () => (await reportPrompt("Why is the price 404?")).body?.additional_context)
    .toContain('Sent from the shared tab "Shop"');
  expect((await reportPrompt("Check the button")).status).toBe(204);

  // a message from the side panel goes as written, since the agent knows the tab
  const box = panel.getByRole("textbox", { name: "Message to the agent" });
  await box.click();
  await box.pressSequentially("Check the price");
  await panel.getByRole("button", { name: "Send" }).click();
  await expect(panel.getByTestId("waiting-message")).toContainText("Check the price");
  const delivered = pinrailJson(["status", "Reading the page"], { env });
  expect(delivered.messages[0].text).toBe("Check the price");
  expect(delivered.browser_notice).toBeUndefined();

  // stopping sharing notifies once and offers to share the tab
  await panel.getByRole("button", { name: "Stop sharing" }).click();
  await expect(panel.getByRole("button", { name: "More ways to share" })).toBeVisible();
  const stopped = pinrailJson(["status", "Still checking"], { env });
  expect(stopped.browser_notice).toContain("is no longer shared with you.");
  const afterStopped = pinrailJson(["status", "Quiet now"], { env });
  expect(afterStopped.browser_notice).toBeUndefined();
  if (shots) await panel.screenshot({ path: `${shots}/share-again.png` });

  // a site shared before shares at once, and closing the panel clears active_tab so prompt hooks go quiet
  await shareReadOnly(panel);
  await expect(panel.getByLabel("Shared tab")).toContainText(`${host} shared`);
  await expect
    .poll(async () => (await reportPrompt("Back on the page")).body?.additional_context)
    .toContain('Sent from the shared tab "Shop"');
  expect(pinrailJson(["browser", "tabs"], { env }).tabs).toHaveLength(1);
  await panel.close();
  await expect.poll(async () => (await reportPrompt("After closing panel")).status).toBe(204);
});

test("a shared tab that stays idle for minutes is still read over the same link", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  test.setTimeout(150_000);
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
        const seen = globalThis as unknown as { closes?: unknown[]; traffic?: string[] };
        // when each message went and came, in seconds since the link opened, for the message of a failure
        const at = () => ((Date.now() - born) / 1000).toFixed(1);
        seen.traffic = [];
        const send = this.send.bind(this);
        this.send = (data) => {
          seen.traffic!.push(`>${at()} ${String(data).slice(0, 12)}`);
          send(data);
        };
        this.addEventListener("message", (e) => seen.traffic!.push(`<${at()} ${String(e.data).slice(0, 12)}`));
        this.addEventListener("close", (e) => {
          // why each link closed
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
  // lets an idle service worker live (30 seconds), than the extension waits
  // to hear from the app (45 seconds) and than the app lets a link stay
  // silent (60 seconds)
  await page.waitForTimeout(75_000);

  const links = await worker.evaluate(() => {
    const seen = globalThis as unknown as { links: number; closes?: unknown[]; traffic?: string[] };
    return { links: seen.links, closes: seen.closes, traffic: seen.traffic };
  });
  expect(
    links.links,
    `links closed: ${JSON.stringify(links.closes ?? [])}; traffic of the last: ${(links.traffic ?? []).join(", ")}`,
  ).toBe(1);
  await page.evaluate(() => console.log("still here after the wait"));
  const waited = pinrailJson(["browser", "console", "--wait-for", "still here", "--since", cursor], { env });
  expect(waited.entries[0].text).toBe("still here after the wait");
  expect(pinrail(["browser", "dom", "h1", "--markdown"], { env }).stdout).toBe('h1 "Shop"\n');
});

/**
 * Checks that dom --html and eval print the first 64 KB of a large page,
 * and save all of it with --out.
 */
async function savesAll(page: Page, env: NodeJS.ProcessEnv) {
  const length = await page.evaluate(() => {
    const big = document.createElement("section");
    big.id = "big";
    big.textContent = "Ünïcode row. ".repeat(20_000);
    document.body.append(big);
    return big.outerHTML.length;
  });
  expect(length).toBeGreaterThan(200_000);
  const printed = pinrailJson(["browser", "dom", "#big", "--html"], { env });
  expect(printed).toMatchObject({ cut: true, length });
  expect(printed.html).toHaveLength(64 * 1024);
  const dir = scratch("pinrail-out-");
  const html = path.join(dir, "big.html");
  expect(pinrailJson(["browser", "dom", "#big", "--html", "--out", html], { env })).toMatchObject({
    path: html,
    cut: false,
    length,
  });
  expect(fs.readFileSync(html, "utf8")).toBe(await page.locator("#big").evaluate((big) => big.outerHTML));
  const text = path.join(dir, "big.txt");
  const value = pinrailJson(["browser", "eval", "document.getElementById('big').textContent", "--out", text], { env });
  expect(value).toMatchObject({ type: "string", path: text, cut: false });
  expect(fs.readFileSync(text, "utf8")).toBe("Ünïcode row. ".repeat(20_000));
  await page.evaluate(() => document.getElementById("big")?.remove());
}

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

  const allow = panel.getByRole("button", { name: "Allow actions" });
  // the toggle shows what the worker keeps, a moment after the click
  await allow.click();
  await expect(allow).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].actions).toBe(true);
  expect(pinrailJson(["browser", "eval", "document.querySelector('h1').textContent"], { env }).value).toBe("Shop");
  expect(pinrailJson(["browser", "eval", "Promise.resolve(1 + 2)"], { env }).value).toBe(3);
  expect(pinrailJson(["browser", "eval", "missing.thing"], { env }).threw).toContain("ReferenceError");
  await savesAll(page, env);

  const opened = await pinrailWhileLoading(["browser", "navigate", `${site.url}/shop.html?step=2`], env);
  expect(opened.navigated).toBe(`${site.url}/shop.html?step=2`);
  await expect(page).toHaveURL(/step=2/);
  await panel.getByTitle("Show what the agent did").click();
  await expect(panel.getByLabel("Shared tab")).toContainText("navigate");
});

test("the agent slows a tab's network and CPU once actions are allowed, and the person stops it", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "throttled");
  const { page, panel, env } = shared;
  await share(shared);
  const fetched = () =>
    page.evaluate(() =>
      fetch(location.href, { cache: "no-store" }).then(
        () => "ok",
        () => "failed",
      ),
    );

  const refused = pinrail(["browser", "throttle", "--network", "offline"], { env });
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain("actions");

  const allow = panel.getByRole("button", { name: "Allow actions" });
  await allow.click();
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].actions).toBe(true);
  expect(pinrailJson(["browser", "throttle", "--network", "offline"], { env })).toMatchObject({
    network: "offline",
    cpu: 1,
  });
  expect(await fetched()).toBe("failed");
  const slowed = panel.getByRole("status", { name: "Slowed by the agent" });
  await expect(slowed).toContainText("Offline");

  // it outlasts the agent's other commands, which let the debugger go
  expect(pinrail(["browser", "dom", "h1"], { env }).code).toBe(0);
  expect(await fetched()).toBe("failed");

  // a call replaces the last, and --off sets both back
  expect(pinrailJson(["browser", "throttle", "--network", "slow-4g", "--cpu", "4"], { env })).toMatchObject({
    network: "slow-4g",
    cpu: 4,
  });
  await expect(slowed).toContainText("Slow 4G · CPU 4× slower");
  if (shots) await panel.screenshot({ path: `${shots}/share-throttle.png` });
  expect(await fetched()).toBe("ok");
  expect(pinrailJson(["browser", "throttle", "--off"], { env })).toMatchObject({ network: null, cpu: 1 });
  await expect(slowed).toHaveCount(0);

  // the person stops it from the side panel
  expect(pinrail(["browser", "throttle", "--network", "offline"], { env }).code).toBe(0);
  await slowed.getByRole("button", { name: "Stop" }).click();
  await expect(slowed).toHaveCount(0);
  expect(await fetched()).toBe("ok");
});

test("styles include inherited custom properties, clean shorthands and Vite stylesheet sources", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "styles-detail");
  const { page, env } = shared;
  await share(shared);

  await page.evaluate(() => {
    const style = document.createElement("style");
    style.type = "text/css";
    style.setAttribute("data-vite-dev-id", "/app/src/styles.css");
    style.textContent = [
      ":root {",
      "  --brand: #1f9d55;",
      "}",
      ".theme-scope {",
      "  --brand: #f97316;",
      "}",
      ".promo-banner {",
      "  display: flex;",
      "  gap: 12px;",
      "  padding: 14px 18px;",
      "  border-radius: 10px;",
      "  background: var(--brand);",
      "  color: #fff;",
      "}",
    ].join("\n");
    document.head.appendChild(style);
    const section = document.createElement("section");
    section.className = "theme-scope";
    const banner = document.createElement("div");
    banner.className = "promo-banner";
    banner.textContent = "New";
    section.appendChild(banner);
    document.body.appendChild(section);
  });

  const detail = pinrailJson(["browser", "styles", "div.promo-banner"], { env });
  expect(detail.computed).toEqual({
    display: "flex",
    gap: "12px",
    padding: "14px 18px",
    "border-radius": "10px",
    "background-color": "rgb(249, 115, 22)",
    color: "rgb(255, 255, 255)",
    "--brand": "#f97316",
  });
  expect(detail.rules).toEqual([
    {
      selector: ".promo-banner",
      source: "/app/src/styles.css:7",
      properties: {
        display: "flex",
        gap: "12px",
        padding: "14px 18px",
        "border-radius": "10px",
        background: "var(--brand)",
        color: "#fff",
      },
    },
  ]);
  expect(detail.inherited).toEqual([
    {
      selector: ":root",
      source: "/app/src/styles.css:1",
      properties: { "--brand": "#1f9d55" },
    },
    {
      selector: ".theme-scope",
      source: "/app/src/styles.css:4",
      properties: { "--brand": "#f97316" },
    },
  ]);

  const md = pinrail(["browser", "styles", "div.promo-banner", "--markdown"], { env }).stdout;
  expect(md).toContain("border-radius: 10px");
  expect(md).toContain("--brand: #f97316");
  expect(md).toContain("Inherited rules, the later ones winning:");
  expect(md).toContain("`.theme-scope`  /app/src/styles.css:4");
});

test("source reads an element's framework component and file without attaching the debugger", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "source");
  const { page, env } = shared;
  await share(shared);

  await page.evaluate(() => {
    function PromoBanner() {}
    function StylesPage() {}
    const banner = document.createElement("div");
    banner.className = "promo-banner";
    banner.textContent = "New";
    Object.assign(banner, {
      __reactFiber$test: {
        type: "div",
        return: {
          type: PromoBanner,
          _debugSource: { fileName: "/app/src/PromoBanner.tsx", lineNumber: 14, columnNumber: 3 },
          return: { type: StylesPage, return: null },
        },
      },
    });
    document.body.appendChild(banner);
  });

  // Track debugger.attach calls in the service worker to prove `source` never attaches it.
  await worker.evaluate(() => {
    const tracked = globalThis as unknown as { pinrailAttachCount?: number };
    tracked.pinrailAttachCount = 0;
    const real = chrome.debugger.attach.bind(chrome.debugger);
    chrome.debugger.attach = ((...args: Parameters<typeof chrome.debugger.attach>) => {
      tracked.pinrailAttachCount = (tracked.pinrailAttachCount ?? 0) + 1;
      return real(...args);
    }) as typeof chrome.debugger.attach;
  });

  const found = pinrailJson(["browser", "source", "div.promo-banner"], { env });
  expect(found).toEqual({
    selector: "div.promo-banner",
    matches: 1,
    component: {
      framework: "react",
      names: ["PromoBanner", "StylesPage"],
      file: "/app/src/PromoBanner.tsx",
      line: 14,
      column: 3,
    },
  });

  const md = pinrail(["browser", "source", "div.promo-banner", "--markdown"], { env }).stdout;
  expect(md).toBe(
    [
      "Component of `div.promo-banner`:",
      "  Component: PromoBanner in StylesPage",
      "  Source: /app/src/PromoBanner.tsx:14:3",
      "  Framework: react",
      "",
    ].join("\n"),
  );

  // React 19: the stack points into the module the dev server compiled,
  // whose source map gives the line in the source file
  const origin = new URL(page.url()).origin;
  const map = { version: 3, sources: ["Cart.tsx"], names: [], mappings: ";;AAOI" };
  await context.route(`${origin}/app/src/Cart.tsx*`, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export {};\n\n  jsxDEV("button");\n//# sourceMappingURL=data:application/json;base64,${btoa(JSON.stringify(map))}`,
    }),
  );
  await page.evaluate((origin) => {
    function Cart() {}
    const button = document.createElement("button");
    button.className = "remove";
    const stack = `Error: react-stack-top-frame\n    at Cart (${origin}/app/src/Cart.tsx?t=1:3:11)`;
    Object.assign(button, {
      __reactFiber$test: { type: "button", _debugStack: { stack }, return: { type: Cart, return: null } },
    });
    document.body.appendChild(button);
  }, origin);
  // the page fetches the module from the route, which answers only while
  // the test's process is free
  expect((await pinrailWhileLoading(["browser", "source", "button.remove"], env)).component).toEqual({
    framework: "react",
    names: ["Cart"],
    file: "/app/src/Cart.tsx",
    line: 8,
    column: 5,
  });

  // a Phoenix component, between the comments LiveView writes around it
  await page.evaluate(() => {
    const section = document.createElement("section");
    section.innerHTML = [
      "<!-- @caller lib/shop_web/live/cart_live.ex:31 (shop) -->",
      "<!-- <ShopWeb.CoreComponents.button> lib/shop_web/components/core_components.ex:123 (shop) -->",
      '<button class="pay">Pay</button>',
      "<!-- </ShopWeb.CoreComponents.button> -->",
    ].join("");
    document.body.appendChild(section);
  });
  expect(pinrailJson(["browser", "source", "button.pay"], { env }).component).toEqual({
    framework: "phoenix",
    names: ["ShopWeb.CoreComponents.button"],
    file: "lib/shop_web/components/core_components.ex",
    line: 123,
    column: null,
    caller: { file: "lib/shop_web/live/cart_live.ex", line: 31 },
  });

  // Plain HTML without framework metadata returns component: null
  const plain = pinrailJson(["browser", "source", "button.checkout"], { env });
  expect(plain).toEqual({ selector: "button.checkout", matches: 1, component: null });

  // Missing element and invalid selector return errors matching dom/styles
  const missing = pinrail(["browser", "source", ".no-such-element"], { env });
  expect(missing.code).toBe(2);
  expect(missing.stderr).toContain("No element matches .no-such-element.");
  const invalid = pinrail(["browser", "source", "div..foo"], { env });
  expect(invalid.code).toBe(2);
  expect(invalid.stderr).toContain("not a valid selector");

  const attaches = await worker.evaluate(
    () => (globalThis as unknown as { pinrailAttachCount?: number }).pinrailAttachCount,
  );
  expect(attaches).toBe(0);
});

test.describe("with another extension's frame on the page", () => {
  test.use({ otherExtension: true });

  test("the agent reads, pictures, reloads and runs JavaScript in the tab", async ({
    context,
    extensionId,
    site,
    worker,
  }) => {
    const shared = await beside(context, extensionId, worker, site, "framed");
    const { page, panel, env } = shared;
    await share(shared);
    await expect(page.locator("iframe[src^='chrome-extension://']")).toBeAttached();

    const outline = pinrail(["browser", "dom", "ul.items", "--markdown"], { env });
    expect(outline.stderr).toBe("");
    expect(outline.stdout).toBe(["ul.items", '  li "Notebook"', '  li "Pencil"', ""].join("\n"));
    expect(pinrailJson(["browser", "dom", "ul.items li", "--html"], { env })).toMatchObject({
      html: "<li>Notebook</li>",
      matches: 2,
    });
    // Chrome pictures the tab in front of its window without the debugger
    await page.bringToFront();
    const out = path.join(scratch("pinrail-shot-"), "view.png");
    const taken = pinrail(["browser", "screenshot", "--out", out], { env });
    expect(taken.stderr).toBe("");
    expect(fs.readFileSync(out).subarray(1, 4).toString()).toBe("PNG");
    expect((await pinrailWhileLoading(["browser", "reload", "--wait"], env)).loaded).toBe(true);

    // what needs Chrome's debugger says what stops it
    const styles = pinrail(["browser", "styles", ".checkout"], { env });
    expect(styles.code).toBe(1);
    expect(styles.stderr).toContain("Another extension (");
    expect(styles.stderr).toContain("pinrail browser styles needs the debugger");

    const allow = panel.getByRole("button", { name: "Allow actions" });
    await allow.click();
    await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].actions).toBe(true);
    expect(pinrailJson(["browser", "eval", "document.querySelector('h1').textContent"], { env }).value).toBe("Shop");
    expect(pinrailJson(["browser", "eval", "Promise.resolve(1 + 2)"], { env }).value).toBe(3);
    expect(pinrailJson(["browser", "eval", "missing.thing"], { env }).threw).toContain("ReferenceError");
    // a script of several statements, from a file, gives the value of its last one
    const script = path.join(scratch("pinrail-eval-"), "count.js");
    fs.writeFileSync(script, 'const items = document.querySelectorAll("ul.items li");\nitems.length;\n');
    expect(pinrailJson(["browser", "eval", "--file", script], { env }).value).toBe(2);
    await savesAll(page, env);
    const opened = await pinrailWhileLoading(["browser", "navigate", `${site.url}/shop.html?step=2`], env);
    expect(opened).toMatchObject({ navigated: `${site.url}/shop.html?step=2`, loaded: true });
    await expect(page).toHaveURL(/step=2/);

    // full capture holds the debugger, so the side panel says what stops it
    await panel.getByRole("button", { name: "Full capture" }).click();
    await expect(panel.getByText(/has a frame on this page, so Chrome blocks/)).toBeVisible();
    await expect(panel.getByRole("button", { name: "Full capture" })).toHaveAttribute("aria-pressed", "false");
  });
});

test("a session started from the side panel gets the tab beside it shared", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const { page, panel, env, host } = await beside(context, extensionId, worker, site, "started", ["runs:control"]);
  // a project an agent worked in, which is not in a temporary folder: the
  // app leaves those out of the recent ones
  const { url, dataDir } = loadState();
  const folder = path.join(path.dirname(dataDir), `shop-${Date.now()}`);
  fs.mkdirSync(folder);
  execFileSync("git", ["init", "--quiet"], { cwd: folder });
  const earlier = pinrail(["status", "--start", "Set up the shop"], { env: agent(path.basename(folder)), cwd: folder });
  expect(earlier.code).toBe(0);
  // the session the start makes, as the app would answer
  const { sessions } = (await (await fetch(`${url}/api/v1/sessions`)).json()) as {
    sessions: { id: string; agent_session: string | null }[];
  };
  const id = sessions.find((s) => s.agent_session === env.CLAUDE_CODE_SESSION_ID)!.id;
  await panel.route(/\/api\/v1\/agents\/startable/, (route) =>
    route.fulfill({
      json: {
        agents: [
          {
            id: "claude-code",
            name: "Claude Code",
            program: "claude",
            installed: true,
            version: "2.0",
            preferred: true,
          },
        ],
      },
    }),
  );
  let started: any = null;
  await panel.route(/\/api\/v1\/runs$/, (route) => {
    started = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: {
        run: {
          id: "run_1",
          host: "local",
          agent: "claude-code",
          state: "starting",
          terminal: null,
          folder,
        },
        session: { agent: "claude-code", id, agent_session: env.CLAUDE_CODE_SESSION_ID },
      },
    });
  });

  await panel.getByRole("button", { name: "All sessions" }).click();
  await panel.getByRole("button", { name: "New session" }).click();
  // the app lists the recent folders and one is chosen: the shop's, or a
  // newer one from the agents' own history on the computer running the tests
  const picker = panel.getByRole("button", { name: "Folder", exact: true });
  await expect(picker).not.toContainText("Choose a folder");
  await picker.click();
  await panel
    .getByRole("option")
    .filter({ has: panel.getByText(folder, { exact: true }) })
    .click();
  // the site shares with actions, unless it was shared another way before
  const how = panel.getByRole("button", { name: `How to share ${host}` });
  await expect(how).toContainText("With actions");
  await how.click();
  await expect(panel.getByRole("option", { name: /^Share with actions/ })).toHaveAttribute("aria-selected", "true");
  if (shots) await panel.screenshot({ path: `${shots}/new-session-share.png` });
  await panel.getByRole("option", { name: /^Share read only/ }).click();
  await expect(how).toContainText("Read only");
  await panel.getByRole("textbox", { name: "Task" }).fill("Why is the price missing?");
  await panel.getByRole("button", { name: "Start" }).click();

  await expect.poll(() => started?.folder).toBe(folder);
  await expect
    .poll(() => started?.browser_tab)
    .toEqual({
      tab: expect.any(Number),
      url: page.url(),
      title: "Shop",
      browser: "Chromium",
    });
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs.length).toBe(1);
  expect(pinrailJson(["browser", "tabs"], { env }).tabs[0]).toMatchObject({ url: page.url(), state: "shared" });
  // the extension stores the choice just after it shares the tab
  const stored = () =>
    worker.evaluate(async () => ({
      shares: (await chrome.storage.session.get("shares")).shares,
      levels: (await chrome.storage.local.get("siteShareLevels")).siteShareLevels,
    }));
  await expect
    .poll(async () => {
      const { shares, levels } = await stored();
      const share = Object.values((shares ?? {}) as Record<string, { sessions: { actions?: boolean }[] }>)[0];
      return { actions: share?.sessions[0]?.actions, levels: Object.values((levels ?? {}) as Record<string, string>) };
    })
    .toEqual({ actions: false, levels: ["read"] });
});

test("a pick on the new session page shows in the task, and reaches the agent once it starts", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const { page, panel, env } = await beside(context, extensionId, worker, site, "picked", [
    "runs:control",
    "sessions:files",
  ]);
  const { url } = loadState();
  const { sessions } = (await (await fetch(`${url}/api/v1/sessions`)).json()) as {
    sessions: { id: string; agent_session: string | null }[];
  };
  const id = sessions.find((s) => s.agent_session === env.CLAUDE_CODE_SESSION_ID)!.id;
  await panel.route(/\/api\/v1\/agents\/startable/, (route) =>
    route.fulfill({
      json: {
        agents: [
          {
            id: "claude-code",
            name: "Claude Code",
            program: "claude",
            installed: true,
            version: "2.0",
            preferred: true,
          },
        ],
      },
    }),
  );
  await panel.route(/\/api\/v1\/folders\/recent/, (route) =>
    route.fulfill({
      json: {
        folders: [{ folder: os.tmpdir(), repo: null, branch: null, exists: true, used_at: new Date().toISOString() }],
      },
    }),
  );
  let started: any = null;
  await panel.route(/\/api\/v1\/runs$/, (route) => {
    started = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: {
        run: {
          id: "run_1",
          host: "local",
          agent: "claude-code",
          state: "starting",
          terminal: null,
          folder: os.tmpdir(),
        },
        session: { agent: "claude-code", id, agent_session: env.CLAUDE_CODE_SESSION_ID },
      },
    });
  });

  // the message goes after its picks are saved, and can arrive a moment later
  await panel.route(/\/messages$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });

  await panel.getByRole("button", { name: "All sessions" }).click();
  await panel.getByRole("button", { name: "New session" }).click();
  const box = panel.getByRole("textbox", { name: "Task" });
  await box.click();
  await box.pressSequentially("Why is");
  await page.bringToFront();
  await panel.getByRole("button", { name: "Pick" }).click();
  await expect(page.locator("pinrail-picker")).toBeAttached();
  await page.locator("button.checkout").click();
  await expect(box.getByLabel(/^Pick 1: button\.checkout/)).toBeVisible();
  if (shots) await panel.screenshot({ path: `${shots}/new-session-pick.png` });
  await panel.getByRole("button", { name: "Start" }).click();

  // the agent starts without a task, and has it with its pick as a message
  await expect.poll(() => started).not.toBeNull();
  expect(started.task).toBeUndefined();
  await expect
    .poll(async () => (await (await fetch(`${url}/api/v1/sessions/claude-code/${id}/browser/picks`)).json()).picks)
    .toEqual([expect.objectContaining({ number: 1, selector: expect.stringContaining("button.checkout") })]);
  // the message is delivered with the first status after it arrives
  await expect
    .poll(() => JSON.parse(pinrail(["status", "Reading the task"], { env }).stdout).messages[0]?.text ?? "")
    .toMatch(/^Why is <pinrail-pick n="1" label="button\.checkout/);
});

test("a session starts on the remote host chosen in the side panel", async ({ context, extensionId, site, worker }) => {
  const { panel } = await beside(context, extensionId, worker, site, "remote", ["runs:control"]);
  const claude = { id: "claude-code", name: "Claude Code", program: "claude", installed: true, version: "2.0" };
  const codex = { id: "codex", name: "Codex", program: "codex", installed: false, version: null };
  await panel.route(/\/api\/v1\/agents\/startable/, (route) =>
    route.fulfill({
      json: {
        agents: [
          { ...claude, preferred: true },
          { ...codex, preferred: false, names_session: false, reports: false },
        ],
      },
    }),
  );
  // the app's list has this computer alone: a remote host needs a machine
  const real = panel.waitForResponse(/\/api\/v1\/hosts\/startable/);
  await panel.getByRole("button", { name: "All sessions" }).click();
  await panel.getByRole("button", { name: "New session" }).click();
  expect((await (await real).json()).hosts).toMatchObject([{ id: "local", kind: "local", ready: true, agents: [] }]);
  await expect(panel.getByRole("button", { name: "Folder", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Host", exact: true })).toHaveCount(0);

  await panel.route(/\/api\/v1\/hosts\/startable/, (route) =>
    route.fulfill({
      json: {
        hosts: [
          { id: "local", name: "This computer", kind: "local", icon: null, system: null, ready: true, agents: [] },
          { id: "h_1", name: "build-box", kind: "ssh", icon: null, system: "linux", ready: true, agents: [] },
          { id: "h_2", name: "gpu-lab", kind: "ssh", icon: "gpu", system: "linux", ready: false, agents: [] },
        ],
      },
    }),
  );
  let connected = "absent";
  await panel.route(/\/api\/v1\/hosts\/h_1\/agents/, (route) =>
    route.fulfill({ json: { agents: [{ id: "codex", name: "Codex", found: true, skill: "", state: connected }] } }),
  );
  await panel.route(/\/api\/v1\/folders\/recent\?host=h_1/, (route) => route.fulfill({ json: { folders: [] } }));
  await panel.route(/\/api\/v1\/hosts\/h_1\/folders/, (route) => {
    const asked = new URL(route.request().url()).searchParams.get("path")!;
    return route.fulfill({ json: { path: asked.replace("~", "/home/me"), parent: null, folders: [] } });
  });
  let started: any = null;
  await panel.route(/\/api\/v1\/runs$/, (route) => {
    started = route.request().postDataJSON();
    return route.fulfill({ status: 500, json: { error: "stop here" } });
  });

  const open = async () => {
    await panel.getByRole("button", { name: "All sessions" }).click();
    await panel.getByRole("button", { name: "New session" }).click();
    await panel.getByRole("button", { name: "Host", exact: true }).click();
  };
  await open();
  await expect(panel.getByRole("option", { name: /gpu-lab/ })).toBeDisabled();
  if (shots) await panel.screenshot({ path: `${shots}/new-session-host.png` });
  await panel.getByRole("option", { name: /build-box/ }).click();
  // the host has Codex alone, which it must connect first, and starts in its home folder
  await expect(panel.getByRole("button", { name: "Agent", exact: true })).toContainText("Codex");
  await expect(panel.getByRole("button", { name: "Folder", exact: true })).toContainText("me");
  await expect(panel.getByText(/Connect Codex on build-box first/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Start" })).toBeDisabled();
  if (shots) await panel.screenshot({ path: `${shots}/new-session-host-unconnected.png` });

  connected = "connected";
  await open();
  await panel.getByRole("option", { name: /build-box/ }).click();
  await panel.getByRole("button", { name: "Folder", exact: true }).click();
  await panel.keyboard.type("~/code/shop");
  await panel.keyboard.press("Enter");
  await expect(panel.getByRole("button", { name: "Folder", exact: true })).toContainText("shop");
  await panel.getByRole("button", { name: "How to share" }).click();
  await panel.getByRole("option", { name: /^Don't share/ }).click();
  if (shots) await panel.screenshot({ path: `${shots}/new-session-host-chosen.png` });
  await panel.getByRole("button", { name: "Start" }).click();
  await expect.poll(() => started).toMatchObject({ host: "h_1", agent: "codex", folder: "/home/me/code/shop" });
});

test("a session started with Don't share leaves the tab unshared", async ({ context, extensionId, site, worker }) => {
  const { panel, host } = await beside(context, extensionId, worker, site, "unshared", ["runs:control"]);
  await panel.route(/\/api\/v1\/agents\/startable/, (route) =>
    route.fulfill({
      json: {
        agents: [
          {
            id: "claude-code",
            name: "Claude Code",
            program: "claude",
            installed: true,
            version: "2.0",
            preferred: true,
          },
        ],
      },
    }),
  );
  let started: any = null;
  await panel.route(/\/api\/v1\/runs$/, (route) => {
    started = route.request().postDataJSON();
    return route.fulfill({ status: 500, json: { error: "stop here" } });
  });
  await panel.getByRole("button", { name: "All sessions" }).click();
  await panel.getByRole("button", { name: "New session" }).click();
  await panel.getByRole("button", { name: "Folder", exact: true }).click();
  await panel.keyboard.type(os.tmpdir());
  await panel.keyboard.press("Enter");
  const how = panel.getByRole("button", { name: `How to share ${host}` });
  await how.click();
  await panel.getByRole("option", { name: /^Don't share/ }).click();
  await expect(how).toContainText("Not shared");
  await panel.getByRole("button", { name: "Start" }).click();
  await expect.poll(() => started).not.toBeNull();
  expect(started.browser_tab).toBeUndefined();

  // no folder starts a chat
  started = null;
  await panel.getByRole("button", { name: "Folder", exact: true }).click();
  await panel.getByRole("option", { name: /^No folder/ }).click();
  await expect(panel.getByRole("button", { name: "Folder", exact: true })).toContainText("No folder");
  await panel.getByRole("button", { name: "Start" }).click();
  await expect.poll(() => started).toMatchObject({ chat: true });
  expect(started.folder).toBeUndefined();
});

test.describe(() => {
  // laid out at the window's size, to which the debugger's emulation goes back
  test.use({ windowSize: true });

  test("a screenshot of an element shows that element when the browser is zoomed", async ({
    context,
    extensionId,
    site,
    worker,
  }) => {
    await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
    const env = agent(`zoomed-${Date.now()}`);
    expect(pinrail(["status", "--start", "Fix the zoomed rows"], { env }).code).toBe(0);
    const page = await context.newPage();
    await page.goto(`${site.url}/rows.html`);
    const tabId = await worker.evaluate(
      async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
      page.url(),
    );
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
    await panel.getByRole("button", { name: /Fix the zoomed rows/ }).click();
    await share({ page, panel, host: new URL(site.url).host });
    // zoomed out, as a page on a Retina screen at 50% reports a pixel ratio of 1
    await worker.evaluate(async (id) => chrome.tabs.setZoom(id!, 0.5), tabId);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(0.5);

    const out = path.join(scratch("pinrail-shot-"), "row.png");
    expect(pinrail(["browser", "screenshot", "li:nth-child(3)", "--out", out], { env }).code).toBe(0);
    const seen = await page.evaluate(async (png) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const drawn = canvas.getContext("2d")!;
      drawn.drawImage(image, 0, 0);
      const at = (x: number, y: number) =>
        Array.from(drawn.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3)).join(",");
      const { width, height } = document.querySelector("li:nth-child(3)")!.getBoundingClientRect();
      const w = image.width;
      const h = image.height;
      return {
        size: [w, h],
        expected: [Math.round(width * devicePixelRatio), Math.round(height * devicePixelRatio)],
        colors: [at(w / 4, h / 2), at(w / 2, h / 2), at((3 * w) / 4, h / 2)],
      };
    }, fs.readFileSync(out).toString("base64"));
    // the third row, once, at its size: blue across
    expect(seen.size).toEqual(seen.expected);
    expect(seen.colors).toEqual(["0,0,255", "0,0,255", "0,0,255"]);
  });
});

test.describe(() => {
  // a screenshot pictures what the window paints, which an emulated, taller page would leave out
  test.use({ windowSize: true });

  test("screenshots show late images, a tall element once, and a sticky header only at the top of the page", async ({
    context,
    extensionId,
    site,
    worker,
  }) => {
    await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
    const env = agent(`shots-${Date.now()}`);
    expect(pinrail(["status", "--start", "Fix the screenshots"], { env }).code).toBe(0);
    const page = await context.newPage();
    await page.goto(`${site.url}/shots.html`);
    const tabId = await worker.evaluate(
      async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
      page.url(),
    );
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
    await panel.getByRole("button", { name: /Fix the screenshots/ }).click();
    await share({ page, panel, host: new URL(site.url).host });
    await page.bringToFront();
    // sharing reloads the page
    await expect
      .poll(() =>
        page
          .evaluate(() => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).type)
          .catch(() => ""),
      )
      .toBe("reload");
    await page.waitForLoadState();
    const dir = scratch("pinrail-shot-");
    /** The colour down the middle of a screenshot, every 10 CSS pixels, as "r,g,b". */
    const column = async (args: string[]) => {
      const out = path.join(dir, `${args.join("-").replace(/\W+/g, "")}.png`);
      const taken = pinrail(["browser", "screenshot", ...args, "--out", out], { env });
      expect(taken.code, taken.stderr).toBe(0);
      return page.evaluate(async (png) => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const drawn = canvas.getContext("2d")!;
        drawn.drawImage(image, 0, 0);
        const ratio = devicePixelRatio;
        const colors: string[] = [];
        for (let y = 5; y * ratio < image.height; y += 10)
          colors.push(
            Array.from(drawn.getImageData(Math.floor(50 * ratio), Math.floor(y * ratio), 1, 1).data.slice(0, 3)).join(
              ",",
            ),
          );
        return colors;
      }, fs.readFileSync(out).toString("base64"));
    };
    /** Colours as runs of the same one, such as "255,0,0×15". */
    const runs = (colors: string[]) =>
      colors.reduce<string[]>((all, color, i) => {
        if (color === colors[i - 1]) all[all.length - 1] = `${color}×${Number(all.at(-1)!.split("×")[1]) + 1}`;
        else all.push(`${color}×1`);
        return all;
      }, []);

    // each row once, in order, and no header
    const rows = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#rows div"), (row) =>
        getComputedStyle(row).backgroundColor.slice(4, -1).replace(/ /g, ""),
      ),
    );
    for (const args of [["#rows"], ["#rows", "--width", "phone"]]) {
      const seen = await column(args);
      expect(runs(seen), args.join(" ")).toEqual(rows.map((color) => `${color}×15`));
    }

    // the image below the fold loads late, and still shows
    const picture = await column(["#picture"]);
    expect(picture.slice(0, 20)).toEqual(Array(20).fill("0,128,0"));
    expect(picture.slice(20)).toEqual(Array(20).fill("255,0,0"));

    // the whole page has its header once, at its top, and is scrolled back after
    const scrolled = await page.evaluate(() => scrollY);
    const whole = await column(["--full-page"]);
    expect(runs(whole).slice(0, 2)).toEqual(["0,0,0×6", "221,221,221×120"]);
    expect(whole.slice(6).filter((color) => color === "0,0,0")).toEqual([]);
    expect(await page.evaluate(() => scrollY)).toBe(scrolled);
  });
});

/**
 * Puts the pick markers, the picker's highlight and the recording's bar on a
 * tab, and makes the agent's outline appear just before Chrome takes each
 * screenshot, as when the outline of the command before is late.
 */
async function drawOverPage(worker: Worker, tabId: number) {
  await worker.evaluate(async (tabId) => {
    const inject = (file: string) => chrome.scripting.executeScript({ target: { tabId }, files: [file] });
    const drawn = () =>
      chrome.scripting.executeScript({
        target: { tabId },
        func: () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      });
    await inject("markers.js");
    const marker = { number: 1, selector: "#box", rect: { x: 0, y: 0, width: 100, height: 100 } };
    await chrome.tabs.sendMessage(tabId, { type: "set-markers", markers: [marker] });
    await inject("recorder.js");
    await chrome.tabs.sendMessage(tabId, { type: "recording-hint", shown: true });
    await inject("picker.js");

    const late = async () => {
      await inject("spotlight.js");
      await chrome.tabs.sendMessage(tabId, { type: "show-spotlight", label: "Late", selector: "#box" });
      await drawn();
      (globalThis as any).outlined = ((globalThis as any).outlined ?? 0) + 1;
    };
    const visible = chrome.tabs.captureVisibleTab.bind(chrome.tabs) as (...args: unknown[]) => Promise<string>;
    (chrome.tabs as any).captureVisibleTab = async (...args: unknown[]) => {
      await late();
      return visible(...args);
    };
    if (!chrome.debugger) return;
    const command = chrome.debugger.sendCommand.bind(chrome.debugger) as (...args: unknown[]) => Promise<object>;
    (chrome.debugger as any).sendCommand = async (...args: unknown[]) => {
      if (args[1] === "Page.captureScreenshot") await late();
      return command(...args);
    };
  }, tabId);
}

/** How many times the outline appeared just before a screenshot. */
const outlined = (worker: Worker) => worker.evaluate(() => (globalThis as any).outlined ?? 0);

/** How many pixels of a picture are not white. */
function notWhite(page: Page, url: string) {
  return page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const drawn = canvas.getContext("2d")!;
    drawn.drawImage(image, 0, 0);
    const { data } = drawn.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    // a JPEG's white can be a shade off
    for (let i = 0; i < data.length; i += 4) if (Math.min(data[i], data[i + 1], data[i + 2]) < 250) count++;
    return count;
  }, url);
}

test.describe(() => {
  test.use({ granted: ["debugger"], windowSize: true });

  test("an agent's screenshots leave out what Pinrail draws on the page", async ({
    context,
    extensionId,
    site,
    worker,
  }) => {
    await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
    const name = `Picture the page ${Date.now()}`;
    const env = agent(`clean-shots-${Date.now()}`);
    expect(pinrail(["status", "--start", name], { env }).code).toBe(0);
    const page = await context.newPage();
    await page.goto(`${site.url}/blank.html`);
    const tabId = (await worker.evaluate(
      async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
      page.url(),
    ))!;
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
    await panel.getByRole("button", { name: new RegExp(name) }).click();
    await share({ page, panel, host: new URL(site.url).host });
    await page.bringToFront();
    await drawOverPage(worker, tabId);
    const drawings = page.locator("pinrail-markers, pinrail-recording, pinrail-picker");
    await expect(drawings).toHaveCount(3);

    const dir = scratch("pinrail-shot-");
    for (const args of [[], ["#box"], ["--full-page"], ["--width", "phone"], ["#box", "--width", "phone"]]) {
      const before = await outlined(worker);
      const out = path.join(dir, `${args.join("").replace(/\W/g, "") || "tab"}.png`);
      const taken = pinrail(["browser", "screenshot", ...args, "--out", out], { env });
      expect(taken.code, taken.stderr).toBe(0);
      expect(await outlined(worker), args.join(" ")).toBeGreaterThan(before);
      const url = `data:image/png;base64,${fs.readFileSync(out).toString("base64")}`;
      expect(await notWhite(page, url), args.join(" ")).toBe(0);
    }
    // the person sees them again after
    await expect(drawings).toHaveCount(3);
    for (const drawing of await drawings.all()) await expect(drawing).toHaveCSS("visibility", "visible");
  });
});

test("the screenshots of a recording and of a pick leave out what Pinrail draws on the page", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const page = await context.newPage();
  await page.goto(`${site.url}/blank.html`);
  const tabId = (await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  ))!;
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await panel.getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.locator("pinrail-recording")).toBeAttached();
  await page.bringToFront();
  await page.locator("#box").click();
  await expect.poll(async () => (await keptSteps(worker)).map((step) => step.shot)).toEqual([true]);
  await drawOverPage(worker, tabId);

  // the picker takes the click, which the recording has as well
  await page.locator("#box").click();
  await expect.poll(async () => (await keptSteps(worker)).map((step) => step.shot)).toEqual([true, true]);
  const recorded = await worker.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const opened = indexedDB.open("pinrail-recording", 2);
        opened.onsuccess = () => {
          const listed = opened.result.transaction("steps").objectStore("steps").getAll();
          listed.onsuccess = () => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.readAsDataURL(listed.result.at(-1).shot);
          };
          listed.onerror = () => reject(listed.error);
        };
        opened.onerror = () => reject(opened.error);
      }),
  );
  expect(await notWhite(page, recorded)).toBe(0);

  const picked = () =>
    worker.evaluate(
      async () => ((await chrome.storage.session.get("pickPageShot")).pickPageShot as { dataUrl: string })?.dataUrl,
    );
  await expect.poll(picked).toEqual(expect.any(String));
  expect(await notWhite(page, await picked())).toBe(0);
  expect(await outlined(worker)).toBeGreaterThan(1);
});

/**
 * Makes a tab leave the front, or go to another address, just before Chrome
 * takes the next screenshot, and come back right after it with `back`.
 * Chrome pictures what is in front by then.
 */
async function leaveDuringScreenshot(
  worker: Worker,
  tabId: number,
  away: { tab?: number; url?: string },
  back: boolean,
) {
  await worker.evaluate(
    async ({ tabId, away, back }) => {
      const scope = globalThis as any;
      scope.takeVisible ??= chrome.tabs.captureVisibleTab.bind(chrome.tabs);
      scope.left = 0;
      const { url } = await chrome.tabs.get(tabId);
      const drawn = (tabId: number) =>
        chrome.scripting.executeScript({
          target: { tabId },
          func: () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
        });
      const go = async (tabId: number, change: chrome.tabs.UpdateProperties) => {
        const loaded = new Promise<void>((resolve) => {
          if (!change.url) return resolve();
          chrome.tabs.onUpdated.addListener(function listener(id, changed) {
            if (id !== tabId || changed.status !== "complete") return;
            chrome.tabs.onUpdated.removeListener(listener);
            resolve();
          });
        });
        await chrome.tabs.update(tabId, change);
        await loaded;
        await drawn(tabId);
      };
      (chrome.tabs as any).captureVisibleTab = async (...args: unknown[]) => {
        (chrome.tabs as any).captureVisibleTab = scope.takeVisible;
        if (away.tab) await go(away.tab, { active: true });
        else await go(tabId, { url: away.url });
        try {
          return await scope.takeVisible(...args);
        } finally {
          scope.left++;
          if (back) await go(tabId, away.tab ? { active: true } : { url });
        }
      };
    },
    { tabId, away, back },
  );
}

/** How many screenshots Chrome took while the tab was away: one, or none yet. */
const takenAway = (worker: Worker) => worker.evaluate(() => (globalThis as any).left as number);

const idOf = (worker: Worker, page: Page) =>
  worker.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)!.id!, page.url());

test.describe(() => {
  test.use({ granted: ["debugger"] });

  test("a light share's screenshot never shows another tab or another site", async ({
    context,
    extensionId,
    site,
    worker,
  }) => {
    await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
    const name = `Picture one tab ${Date.now()}`;
    const env = agent(`one-tab-${Date.now()}`);
    expect(pinrail(["status", "--start", name], { env }).code).toBe(0);
    const red = await context.newPage();
    await red.goto(`${site.other}/red.html`);
    const page = await context.newPage();
    await page.goto(`${site.url}/blank.html`);
    const tabId = await idOf(worker, page);
    const redId = await idOf(worker, red);
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
    await panel.getByRole("button", { name: new RegExp(name) }).click();
    await share({ page, panel, host: new URL(site.url).host });
    const out = path.join(scratch("pinrail-shot-"), "tab.png");

    // the debugger, which pictures the tab itself, takes the place of a dropped picture
    for (const back of [false, true]) {
      await page.bringToFront();
      await leaveDuringScreenshot(worker, tabId, { tab: redId }, back);
      const taken = pinrail(["browser", "screenshot", "--out", out], { env });
      expect(taken.code, taken.stderr).toBe(0);
      expect(await takenAway(worker)).toBe(1);
      expect(await notWhite(page, `data:image/png;base64,${fs.readFileSync(out).toString("base64")}`)).toBe(0);
      fs.rmSync(out);
    }

    // a tab that went to another site has no picture, and the error does not say where it went
    for (const back of [true, false]) {
      await page.bringToFront();
      await leaveDuringScreenshot(worker, tabId, { url: `${site.other}/red.html` }, back);
      const refused = await pinrailWhileLoading(["browser", "screenshot", "--out", out], env).then(
        () => null,
        (error: Error) => error.message,
      );
      expect(await takenAway(worker)).toBe(1);
      expect(refused).toContain("went to another site");
      expect(refused).not.toContain(new URL(site.other).host);
      expect(fs.existsSync(out)).toBe(false);
    }
  });
});

test("a recording's screenshots never show another tab or another site", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const red = await context.newPage();
  await red.goto(`${site.other}/red.html`);
  const page = await context.newPage();
  await page.goto(`${site.url}/blank.html`);
  const tabId = await idOf(worker, page);
  const redId = await idOf(worker, red);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await panel.getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.locator("pinrail-recording")).toBeAttached();
  const clicks = async () => (await keptSteps(worker)).filter((step) => step.kind === "click").map((step) => step.shot);
  await page.bringToFront();
  await page.locator("#box").click();
  await expect.poll(clicks).toEqual([true]);

  for (const away of [{ tab: redId }, { url: `${site.other}/red.html` }]) {
    for (const back of [true, false]) {
      await page.bringToFront();
      const before = await clicks();
      await leaveDuringScreenshot(worker, tabId, away, back);
      await page.locator("#box").click();
      await expect.poll(() => takenAway(worker)).toBe(1);
      await expect.poll(async () => (await clicks()).length).toBe(before.length + 1);
      if (back) {
        // the screenshot would be stored by the time the one of a later step is
        await page.bringToFront();
        await page.locator("#box").click();
        await expect.poll(clicks).toEqual([...before, false, true]);
      }
    }
    if ("url" in away) break;
  }
  // the recording ends on the other site, with the last click without a screenshot
  await panel.getByRole("button", { name: "Stop", exact: true }).click();
  await expect.poll(async () => (await keptSteps(worker, "drafts")).length).toBeGreaterThan(0);
  const steps = (await keptSteps(worker, "drafts")).filter((step) => step.kind === "click");
  expect(steps.map((step) => step.shot)).toEqual([true, false, true, false, false, true, false]);
});

test("the pictures of picks and messages never show another tab or another site", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const red = await context.newPage();
  await red.goto(`${site.other}/red.html`);
  const page = await context.newPage();
  await page.goto(`${site.url}/blank.html`);
  const tabId = await idOf(worker, page);
  const redId = await idOf(worker, red);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  const crops = () =>
    worker.evaluate(async () =>
      Object.entries(await chrome.storage.session.get(null))
        .filter(([key]) => key.startsWith("pickCrop"))
        .map(([, crop]) => crop),
    );

  for (const [i, away] of [{ tab: redId }, { url: `${site.other}/red.html` }].entries()) {
    await page.bringToFront();
    await leaveDuringScreenshot(worker, tabId, away, true);
    // what the panel asks for when it sends a message with picks
    const captured = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "capture" }));
    expect(captured).toMatchObject({ ok: false, needsPermission: false });
    expect(captured.error).not.toContain(new URL(site.other).host);

    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(page.locator("pinrail-picker")).toBeAttached();
    await leaveDuringScreenshot(worker, tabId, away, true);
    await page.locator("#box").click();
    await expect.poll(async () => (await crops()).length).toBe(i + 1);
    expect((await crops()).every((crop) => (crop as { error?: string }).error === "failed")).toBe(true);
    expect(await worker.evaluate(async () => (await chrome.storage.session.get("pickPageShot")).pickPageShot)).toBe(
      undefined,
    );
    await page.keyboard.press("Escape");
  }

  // Chrome refuses the first capture, and the tab leaves during the second
  await page.bringToFront();
  await leaveDuringScreenshot(worker, tabId, { tab: redId }, true);
  await worker.evaluate(() => {
    const leaving = chrome.tabs.captureVisibleTab;
    (chrome.tabs as any).captureVisibleTab = async () => {
      (chrome.tabs as any).captureVisibleTab = leaving;
      throw new Error("This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.");
    };
  });
  const again = await panel.evaluate(() => chrome.runtime.sendMessage({ type: "capture" }));
  expect(await takenAway(worker)).toBe(1);
  expect(again).toMatchObject({ ok: false });
});

test("Follow agent outlines elements the agent reads, scrolls off-screen targets, stays out of screenshots, and toggles off", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "follow");
  const { page, panel, env } = shared;
  await share(shared);

  const settingsBtn = panel.getByRole("button", { name: "Settings" });
  await settingsBtn.click();
  const followToggle = panel.getByRole("menu", { name: "Settings" }).getByRole("menuitemcheckbox", {
    name: /Follow agent/,
  });
  await expect(followToggle).toHaveAttribute("aria-checked", "true");
  await panel.keyboard.press("Escape");

  // styles command outlines the target element with a descriptive label
  expect(pinrail(["browser", "styles", "button.checkout"], { env }).code).toBe(0);
  const spotlight = page.locator("pinrail-spotlight");
  await expect(spotlight).toBeAttached();
  await expect(spotlight).toHaveAttribute("aria-hidden", "true");
  await expect(spotlight).toHaveAttribute("data-label", "Claude · reading button.checkout styles");
  await expect(spotlight).toHaveAttribute("data-selector", "button.checkout");

  // dom command updates the spotlight to the new target
  expect(pinrail(["browser", "dom", "h1"], { env }).code).toBe(0);
  await expect(spotlight).toHaveAttribute("data-label", "Claude · reading h1");
  await expect(spotlight).toHaveAttribute("data-selector", "h1");

  // off-screen target scrolls smoothly into view when inspected
  await page.evaluate(() => {
    const spacer = document.createElement("div");
    spacer.style.height = "2400px";
    const far = document.createElement("div");
    far.className = "far-below";
    far.textContent = "Target below the fold";
    far.style.width = "160px";
    far.style.height = "40px";
    far.style.background = "rgb(255, 0, 0)";
    document.body.append(spacer, far);
    window.scrollTo(0, 0);
  });
  expect(pinrail(["browser", "source", "div.far-below"], { env }).code).toBe(0);
  await expect(spotlight).toHaveAttribute("data-label", "Claude · reading div.far-below source");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);

  // screenshot clears any active spotlight before capturing, then spotlights the captured element
  const out = path.join(scratch("pinrail-follow-shot-"), "far.png");
  expect(pinrail(["browser", "screenshot", "div.far-below", "--out", out], { env }).code).toBe(0);
  await expect(spotlight).toHaveAttribute("data-label", "Claude · capturing div.far-below");
  const emeraldPixels = await page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let hits = 0;
    for (let i = 0; i < data.length; i += 4) {
      // #10b981 (16, 185, 129), the spotlight accent colour
      if (Math.abs(data[i] - 16) < 25 && Math.abs(data[i + 1] - 185) < 25 && Math.abs(data[i + 2] - 129) < 25) hits++;
    }
    return hits;
  }, fs.readFileSync(out).toString("base64"));
  expect(emeraldPixels).toBe(0);

  // eval referencing a selector highlights that element
  await panel.getByRole("button", { name: "Allow actions" }).click();
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].actions).toBe(true);
  expect(pinrailJson(["browser", "eval", "document.querySelector('h1').textContent"], { env }).value).toBe("Shop");
  await expect(spotlight).toHaveAttribute("data-label", "Claude · running JS on h1");
  await expect(spotlight).toHaveAttribute("data-selector", "h1");

  // toggling Follow agent off in the Settings menu clears the active spotlight and prevents new ones
  await settingsBtn.click();
  await followToggle.click();
  await expect(followToggle).toHaveAttribute("aria-checked", "false");
  await panel.keyboard.press("Escape");
  await expect(spotlight).toHaveCount(0);
  expect(pinrail(["browser", "styles", "button.checkout"], { env }).code).toBe(0);
  await page.waitForTimeout(200);
  await expect(spotlight).toHaveCount(0);

  // extension options page stays synced with the Settings menu toggle
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  const checkbox = options.locator("#follow-agent");
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await settingsBtn.click();
  await expect(followToggle).toHaveAttribute("aria-checked", "true");
  await panel.keyboard.press("Escape");
  expect(pinrail(["browser", "dom", "button.checkout"], { env }).code).toBe(0);
  await expect(spotlight).toHaveAttribute("data-label", "Claude · reading button.checkout");
});

test("storage reads cookies, localStorage, sessionStorage and IndexedDB with redaction and without the debugger in light mode", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "storage");
  const { page, panel, env } = shared;
  await share(shared);
  await expect(page.locator("#result")).toHaveText("Prices: 404");

  // Seed cookies, localStorage, sessionStorage and an IndexedDB database on the shared page
  await page.evaluate(async () => {
    document.cookie = "session_id=secret123; path=/";
    document.cookie = "theme=dark; path=/";
    localStorage.clear();
    localStorage.setItem("theme", "dark");
    localStorage.setItem("auth_token", "tok_abc123");
    localStorage.setItem("profile", JSON.stringify({ name: "Sam", access_token: "hidden_tok" }));
    sessionStorage.clear();
    sessionStorage.setItem("step", "2");
    await new Promise<void>((resolve, reject) => {
      const del = indexedDB.deleteDatabase("shop-db");
      del.onsuccess = () => resolve();
      del.onerror = () => reject(del.error);
      del.onblocked = () => resolve();
    });
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open("shop-db", 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("cart", { keyPath: "id" });
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("cart", "readwrite");
        tx.objectStore("cart").put({ id: 1, item: "Notebook" });
        tx.objectStore("cart").put({ id: 2, item: "Pencil" });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });

  // Track chrome.debugger.attach calls to verify light-mode storage never attaches the debugger
  await worker.evaluate(() => {
    const tracked = globalThis as unknown as { pinrailStorageAttaches?: number };
    tracked.pinrailStorageAttaches = 0;
    const real = chrome.debugger.attach.bind(chrome.debugger);
    chrome.debugger.attach = ((...args: Parameters<typeof chrome.debugger.attach>) => {
      tracked.pinrailStorageAttaches = (tracked.pinrailStorageAttaches ?? 0) + 1;
      return real(...args);
    }) as typeof chrome.debugger.attach;
  });

  const light = pinrailJson(["browser", "storage"], { env });
  expect(light).toMatchObject({
    origin: new URL(site.url).origin,
    capture: "light",
    redacted: true,
    http_only_included: false,
  });
  expect(light.cookies.entries).toEqual([
    { name: "session_id", value: "[redacted]", redacted: true },
    { name: "theme", value: "[redacted]", redacted: true },
  ]);
  expect(light.local.entries).toEqual([
    { key: "auth_token", value: "[redacted]", redacted: true },
    { key: "profile", value: "[redacted]", redacted: true },
    { key: "theme", value: "dark" },
  ]);
  expect(light.session.entries).toEqual([{ key: "step", value: "2" }]);
  expect(light.indexeddb.databases).toEqual([{ name: "shop-db", version: 1, stores: [{ name: "cart", count: 2 }] }]);

  const md = pinrail(["browser", "storage", "--markdown"], { env }).stdout;
  expect(md).toContain("(redacted; HttpOnly cookies need full capture):");
  expect(md).toContain("session_id = [redacted]");
  expect(md).toContain("theme = dark");
  expect(md).toContain("shop-db v1: cart (2)");
  expect(md).toContain(
    'Turn off "Hide cookie and authorization headers" (the crossed-out eye icon) in the side panel to show them.',
  );

  // Filtering by --kind and --grep
  const filtered = pinrailJson(["browser", "storage", "--kind", "local", "--grep", "theme"], { env });
  expect(filtered.cookies).toBeUndefined();
  expect(filtered.session).toBeUndefined();
  expect(filtered.indexeddb).toBeUndefined();
  expect(filtered.local).toEqual({ entries: [{ key: "theme", value: "dark" }], total: 1, more: false });

  // Invalid --kind returns exit code 2
  const bad = pinrail(["browser", "storage", "--kind", "bogus"], { env });
  expect(bad.code).toBe(2);
  expect(JSON.parse(bad.stderr).message).toContain('Unknown storage kind "bogus"');

  // Prove zero debugger attachments happened in light capture
  const attaches = await worker.evaluate(
    () => (globalThis as unknown as { pinrailStorageAttaches?: number }).pinrailStorageAttaches,
  );
  expect(attaches).toBe(0);

  // Turning off "Hide cookie and authorization headers" reveals cookie & token values
  const hide = panel.getByRole("button", { name: "Hide cookie and authorization headers" });
  await hide.click();
  await expect(hide).toHaveAttribute("aria-pressed", "false");
  const unredacted = pinrailJson(["browser", "storage", "--kind", "cookies,local"], { env });
  expect(unredacted.redacted).toBe(false);
  expect(unredacted.cookies.entries).toEqual([
    { name: "session_id", value: "secret123" },
    { name: "theme", value: "dark" },
  ]);
  expect(unredacted.local.entries).toContainEqual({ key: "auth_token", value: "tok_abc123" });

  // Turning on Full capture reads cookies via CDP with metadata and http_only_included: true
  const full = panel.getByRole("button", { name: "Full capture" });
  await full.click();
  await expect(full).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].capture).toBe("full");
  const fullCookies = pinrailJson(["browser", "storage", "--kind", "cookies"], { env });
  expect(fullCookies.capture).toBe("full");
  expect(fullCookies.http_only_included).toBe(true);
  expect(fullCookies.cookies.entries).toContainEqual(
    expect.objectContaining({
      name: "session_id",
      value: "secret123",
      path: "/",
      http_only: false,
    }),
  );
});

test("an agent checks the accessibility of the page and of an element, without the debugger", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "a11y");
  const { page, env } = shared;
  await share(shared);
  await expect(page.locator("#result")).toHaveText("Prices: 404");
  await worker.evaluate(() => {
    const tracked = globalThis as unknown as { attaches?: number };
    tracked.attaches = 0;
    const real = chrome.debugger.attach.bind(chrome.debugger);
    chrome.debugger.attach = ((...args: Parameters<typeof chrome.debugger.attach>) => {
      tracked.attaches = (tracked.attaches ?? 0) + 1;
      return real(...args);
    }) as typeof chrome.debugger.attach;
  });
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".items")!.style.cssText = "color: #aaa; background: #fff";
    document.querySelector("label")!.remove();
    document.querySelector("#coupon")!.removeAttribute("placeholder");
    document.body.insertAdjacentHTML(
      "beforeend",
      `<img id="banner" src="data:," /><iframe srcdoc="<p>Ad</p>"></iframe>`,
    );
  });

  const cart = pinrailJson(["browser", "a11y", "form.cart"], { env });
  const contrast = cart.problems.find((problem: any) => problem.rule === "color-contrast");
  expect(contrast).toMatchObject({ impact: "serious", wcag: ["1.4.3"], count: 2 });
  expect(contrast.elements[0].fix).toContain("foreground color: #aaaaaa, background color: #ffffff");
  const found = cart.problems.map((problem: any) => problem.rule);
  expect(found).toContain("label");
  expect(found).not.toContain("image-alt");

  const whole = pinrail(["browser", "a11y", "--markdown"], { env });
  expect(whole.stderr).toBe("");
  expect(whole.stdout).toContain("Accessibility problems in the page");
  expect(whole.stdout).toContain("(image-alt; critical; WCAG 1.1.1)");
  expect(whole.stdout).toContain("- `#banner`");
  expect(whole.stdout).toContain("The content of 1 frame was not checked.");
  expect(whole.stdout).not.toContain("pinrail-spotlight");

  const missing = pinrail(["browser", "a11y", ".no-such-element"], { env });
  expect(missing.code).toBe(2);
  expect(missing.stderr).toContain("No element matches .no-such-element.");
  expect(await page.evaluate(() => "axe" in window)).toBe(false);
  expect(await worker.evaluate(() => (globalThis as unknown as { attaches?: number }).attaches)).toBe(0);
});

test("structured actions click, type, press, select, upload, drag, dialog and wait work with trusted events and audit log", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "structured-actions");
  const { page, panel, env } = shared;
  // Let the Pinrail extension answer JS dialogs rather than Playwright's default auto-dismiss handler
  page.on("dialog", () => {});
  await share(shared);
  await expect(page.locator("#result")).toHaveText("Prices: 404");

  // Inject an interactive test playground onto the shared page
  await page.evaluate(() => {
    const log: Record<string, unknown> = {
      clicks: [],
      keyDowns: [],
      inputs: [],
      selectChanges: [],
      uploads: [],
      pointerDrop: false,
      html5Drop: null,
      confirmResult: null,
      promptResult: null,
    };
    (window as unknown as { __act: typeof log }).__act = log;

    const root = document.createElement("section");
    root.id = "act-playground";
    root.innerHTML = `
      <button id="act-btn" type="button">Save draft</button>
      <input id="act-email" type="text" value="old@example.com" />
      <input id="act-pass" type="password" value="" />
      <select id="act-plan">
        <option value="free">Free</option>
        <option value="pro">Pro Plan</option>
        <option value="team">Team</option>
      </select>
      <select id="act-tags" multiple>
        <option value="a">Alpha</option>
        <option value="b">Beta</option>
        <option value="c">Gamma</option>
      </select>
      <input id="act-file" type="file" />
      <div id="ptr-wrap" style="display:flex;gap:24px;margin:12px 0;">
        <div id="ptr-src" style="width:60px;height:40px;background:#3b82f6;">Drag</div>
        <div id="ptr-dst" style="width:80px;height:40px;background:#e5e7eb;">Drop</div>
      </div>
      <div id="h5-wrap" style="display:flex;gap:24px;margin:12px 0;">
        <div id="h5-src" draggable="true" style="width:60px;height:40px;background:#10b981;">Card</div>
        <div id="h5-dst" style="width:80px;height:40px;background:#fef3c7;">Done</div>
      </div>
      <button id="act-confirm" type="button">Delete item</button>
      <button id="act-prompt" type="button">Ask name</button>
      <div id="act-async-host"></div>
    `;
    document.body.appendChild(root);

    document.getElementById("act-btn")!.addEventListener("click", (e) => {
      (log.clicks as unknown[]).push({
        trusted: e.isTrusted,
        detail: e.detail,
        shift: e.shiftKey,
      });
    });

    const email = document.getElementById("act-email") as HTMLInputElement;
    email.addEventListener("keydown", (e) => {
      (log.keyDowns as unknown[]).push({ key: e.key, trusted: e.isTrusted, ctrl: e.ctrlKey });
    });
    email.addEventListener("input", (e) => {
      (log.inputs as unknown[]).push({ value: email.value, trusted: e.isTrusted });
    });

    const plan = document.getElementById("act-plan") as HTMLSelectElement;
    plan.addEventListener("change", () => {
      (log.selectChanges as unknown[]).push(plan.value);
    });
    const tags = document.getElementById("act-tags") as HTMLSelectElement;
    tags.addEventListener("change", () => {
      (log.selectChanges as unknown[]).push(Array.from(tags.selectedOptions).map((o) => o.value));
    });

    const fileInput = document.getElementById("act-file") as HTMLInputElement;
    fileInput.addEventListener("change", () => {
      (log.uploads as unknown[]).push(Array.from(fileInput.files ?? []).map((f) => f.name));
    });

    // Pointer/mouse drag listeners
    let dragging = false;
    document.getElementById("ptr-src")!.addEventListener("mousedown", (e) => {
      if (e.isTrusted) dragging = true;
    });
    document.getElementById("ptr-dst")!.addEventListener("mouseup", (e) => {
      if (dragging && e.isTrusted) log.pointerDrop = true;
      dragging = false;
    });

    // HTML5 draggable listeners
    const h5Src = document.getElementById("h5-src")!;
    const h5Dst = document.getElementById("h5-dst")!;
    h5Src.addEventListener("dragstart", (e) => {
      e.dataTransfer?.setData("text/plain", "card-42");
    });
    h5Dst.addEventListener("dragover", (e) => e.preventDefault());
    h5Dst.addEventListener("drop", (e) => {
      e.preventDefault();
      log.html5Drop = e.dataTransfer?.getData("text/plain") || "dropped";
    });

    // Dialog buttons
    document.getElementById("act-confirm")!.addEventListener("click", () => {
      log.confirmResult = window.confirm("Delete item?");
    });
    document.getElementById("act-prompt")!.addEventListener("click", () => {
      log.promptResult = window.prompt("Your name?", "default");
    });
  });

  // Track chrome.debugger.attach to verify `wait` never attaches the debugger in light capture
  await worker.evaluate(() => {
    const tracked = globalThis as unknown as { pinrailWaitAttaches?: number };
    tracked.pinrailWaitAttaches = 0;
    const real = chrome.debugger.attach.bind(chrome.debugger);
    chrome.debugger.attach = ((...args: Parameters<typeof chrome.debugger.attach>) => {
      tracked.pinrailWaitAttaches = (tracked.pinrailWaitAttaches ?? 0) + 1;
      return real(...args);
    }) as typeof chrome.debugger.attach;
  });

  // Before Allow actions: action commands are refused, while `wait` works read-only with 0 debugger attaches
  expect(pinrail(["browser", "click", "#act-btn"], { env }).code).toBe(2);
  expect(pinrail(["browser", "type", "#act-email", "hi"], { env }).code).toBe(2);
  expect(pinrail(["browser", "press", "Enter"], { env }).code).toBe(2);
  expect(pinrail(["browser", "select", "#act-plan", "pro"], { env }).code).toBe(2);
  expect(pinrail(["browser", "drag", "#ptr-src", "#ptr-dst"], { env }).code).toBe(2);
  expect(pinrail(["browser", "dialog", "accept"], { env }).code).toBe(2);

  // Schedule an async toast and wait for it read-only
  await page.evaluate(() => {
    setTimeout(() => {
      const toast = document.createElement("div");
      toast.className = "async-toast";
      toast.textContent = "Ready to go";
      document.getElementById("act-async-host")!.appendChild(toast);
    }, 250);
  });
  const waited = pinrailJson(["browser", "wait", ".async-toast", "--text", "Ready", "--visible", "--timeout", "5"], {
    env,
  });
  expect(waited.matched).toBe(true);
  expect(waited.element_text).toBe("Ready to go");

  // Wait for --gone after removing the toast
  await page.evaluate(() => {
    setTimeout(() => document.querySelector(".async-toast")?.remove(), 200);
  });
  const gone = pinrailJson(["browser", "wait", ".async-toast", "--gone", "--timeout", "5"], { env });
  expect(gone.matched).toBe(true);

  // Wait timeout exits with code 4
  const timedOut = pinrail(["browser", "wait", ".never-appears", "--timeout", "1"], { env });
  expect(timedOut.code).toBe(4);

  const waitAttaches = await worker.evaluate(
    () => (globalThis as unknown as { pinrailWaitAttaches?: number }).pinrailWaitAttaches,
  );
  expect(waitAttaches).toBe(0);

  // Turn on Allow actions for the session
  const allow = panel.getByRole("button", { name: "Allow actions" });
  await allow.click();
  await expect(allow).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].actions).toBe(true);

  // 1. Click with Shift modifier & double-click: trusted events
  const clicked = pinrailJson(["browser", "click", "#act-btn", "--modifiers", "Shift"], { env });
  expect(clicked).toMatchObject({ selector: "#act-btn", button: "left", clicks: 1, text: "Save draft" });
  expect(pinrail(["browser", "click", "#act-btn", "--double"], { env }).code).toBe(0);

  // 2. Type with --clear and --submit into text input, plus password input
  const typed = pinrailJson(["browser", "type", "#act-email", "ada@example.com", "--clear", "--submit"], { env });
  expect(typed).toMatchObject({ selector: "#act-email", length: 15, cleared: true, submitted: true, secret: false });
  expect(await page.locator("#act-email").inputValue()).toBe("ada@example.com");

  const secretTyped = pinrailJson(["browser", "type", "#act-pass", "s3cr3t-pass"], { env });
  expect(secretTyped.secret).toBe(true);
  expect(await page.locator("#act-pass").inputValue()).toBe("s3cr3t-pass");

  // 3. Press a chord on #act-email
  const pressed = pinrailJson(["browser", "press", "Control+k", "--selector", "#act-email"], { env });
  expect(pressed).toEqual({ key: "Control+k", selector: "#act-email" });

  // 4. Select single (by label) and multiple options
  const selOne = pinrailJson(["browser", "select", "#act-plan", "Pro Plan", "--by", "label"], { env });
  expect(selOne.selected).toEqual([{ value: "pro", label: "Pro Plan", index: 1 }]);
  const selMany = pinrailJson(["browser", "select", "#act-tags", "a", "c"], { env });
  expect(selMany.selected.map((o: any) => o.value)).toEqual(["a", "c"]);

  // 5. Upload a local file via DOM.setFileInputFiles
  const uploadPath = path.join(scratch("pinrail-upload-"), "demo-report.txt");
  fs.writeFileSync(uploadPath, "hello upload");
  const uploaded = pinrailJson(["browser", "upload", "#act-file", uploadPath], { env });
  expect(uploaded.files).toMatchObject([{ name: "demo-report.txt", size: 12 }]);

  // and from its content, as for an agent on another machine
  const content = "from a server";
  const sha256 = createHash("sha256").update(content).digest("hex");
  const { url: app } = loadState();
  const stored = await fetch(`${app}/api/v1/attachments/${sha256}`, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream" },
    body: content,
  });
  expect(stored.ok).toBe(true);
  const sent = await fetch(`${app}/api/v1/sessions/claude-code/${env.CLAUDE_CODE_SESSION_ID}/browser/commands`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      command: "upload",
      params: {
        selector: "#act-file",
        files: ["/srv/server.txt"],
        attachments: [{ name: "server.txt", sha256, media_type: "text/plain" }],
      },
    }),
  });
  expect(await sent.json()).toMatchObject({ files: [{ name: "server.txt", size: 13, type: "text/plain" }] });
  expect(await page.evaluate(() => (document.getElementById("act-file") as HTMLInputElement).files![0].text())).toBe(
    content,
  );

  // 6. Drag: pointer-event drag AND HTML5 draggable drop
  const ptrDrag = pinrailJson(["browser", "drag", "#ptr-src", "#ptr-dst", "--steps", "6"], { env });
  expect(ptrDrag).toMatchObject({ source: "#ptr-src", target: "#ptr-dst", html5: false });
  const h5Drag = pinrailJson(["browser", "drag", "#h5-src", "#h5-dst", "--steps", "6"], { env });
  expect(h5Drag).toMatchObject({ source: "#h5-src", target: "#h5-dst", html5: true });

  // 7. JS dialogs: confirm() and prompt() do not deadlock click, and dialog accept answers them
  const confirmClick = pinrailJson(["browser", "click", "#act-confirm"], { env });
  expect(confirmClick.dialog).toMatchObject({ type: "confirm", message: "Delete item?" });
  const acceptedConfirm = pinrailJson(["browser", "dialog", "accept"], { env });
  expect(acceptedConfirm).toMatchObject({ handled: true, action: "accept", type: "confirm", message: "Delete item?" });

  const promptClick = pinrailJson(["browser", "click", "#act-prompt"], { env });
  expect(promptClick.dialog).toMatchObject({ type: "prompt", message: "Your name?" });
  const acceptedPrompt = pinrailJson(["browser", "dialog", "accept", "--text", "Ada Lovelace"], { env });
  expect(acceptedPrompt).toMatchObject({ handled: true, action: "accept", type: "prompt", text: "Ada Lovelace" });

  // Calling dialog when none is open returns clean not_found error (exit 2)
  const noDialog = pinrail(["browser", "dialog", "dismiss"], { env });
  expect(noDialog.code).toBe(2);
  expect(JSON.parse(noDialog.stderr).error).toBe("not_found");

  // Verify the page received genuine trusted events and dialog answers
  const results = await page.evaluate(() => (window as unknown as { __act: any }).__act);
  expect(results.clicks[0]).toEqual({ trusted: true, detail: 1, shift: true });
  expect(results.clicks.some((c: any) => c.trusted && c.detail === 2)).toBe(true);
  expect(results.keyDowns.some((k: any) => k.key === "Enter" && k.trusted)).toBe(true);
  expect(results.keyDowns.some((k: any) => k.key === "k" && k.ctrl && k.trusted)).toBe(true);
  expect(results.inputs.some((i: any) => i.value === "ada@example.com" && i.trusted)).toBe(true);
  expect(results.selectChanges).toEqual(["pro", ["a", "c"]]);
  expect(results.uploads).toEqual([["demo-report.txt"], ["server.txt"]]);
  expect(results.pointerDrop).toBe(true);
  expect(results.html5Drop).toBe("card-42");
  expect(results.confirmResult).toBe(true);
  expect(results.promptResult).toBe("Ada Lovelace");

  // Verify debugger detached cleanly in light mode after dialogs closed
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  await expect
    .poll(() =>
      worker.evaluate(
        (id) =>
          chrome.debugger.sendCommand({ tabId: id }, "Runtime.evaluate", { expression: "1" }).then(
            () => true,
            () => false,
          ),
        tabId,
      ),
    )
    .toBe(false);

  // Verify side panel activity log shows auditable labels and never leaks password or upload directory
  await panel.getByTitle("Show what the agent did").click();
  const showAll = panel.getByRole("button", { name: /^Show all/ });
  if (await showAll.isVisible()) await showAll.click();
  const activityText = await panel.getByRole("list", { name: "What the agent did" }).innerText();
  expect(activityText).toContain("Clicked #act-btn");
  expect(activityText).toContain("Typed into #act-pass (11 chars)");
  expect(activityText).not.toContain("s3cr3t-pass");
  expect(activityText).toContain("Uploaded demo-report.txt to #act-file");
  expect(activityText).not.toContain("pinrail-upload-");
  expect(activityText).toContain("Accepted dialog");
});

test.describe(() => {
  // laid out at the window's size, to which the debugger's emulation goes back
  test.use({ windowSize: true });

  test("screenshots of a page at several widths and in each color scheme", async ({
    context,
    extensionId,
    site,
    worker,
  }) => {
    await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
    const env = agent(`widths-${Date.now()}`);
    const title = `Check the themes ${Date.now()}`;
    expect(pinrail(["status", "--start", title], { env }).code).toBe(0);
    const page = await context.newPage();
    await page.goto(`${site.url}/themes.html`);
    const tabId = await worker.evaluate(
      async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
      page.url(),
    );
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
    await panel.getByRole("button", { name: new RegExp(title) }).click();
    await share({ page, panel, host: new URL(site.url).host });
    await page.bringToFront();
    const before = await page.evaluate(() => ({
      width: innerWidth,
      dark: matchMedia("(prefers-color-scheme: dark)").matches,
    }));

    const dir = scratch("pinrail-shots-");
    const taken = pinrailJson(
      ["browser", "screenshot", "--width", "390,1024", "--scheme", "light,dark", "--out", dir],
      {
        env,
      },
    );
    const names = ["390-light.png", "390-dark.png", "1024-light.png", "1024-dark.png"];
    expect(taken.map((shot: any) => [path.basename(shot.path), shot.width])).toEqual(
      names.map((name) => [name, Number(name.split("-")[0])]),
    );
    // each picture at its width, in the page's colours for that width and scheme
    const seen = await page.evaluate(
      async (pngs) => {
        const out = [];
        for (const png of pngs) {
          const image = new Image();
          image.src = `data:image/png;base64,${png}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const drawn = canvas.getContext("2d")!;
          drawn.drawImage(image, 0, 0);
          out.push({
            width: Math.round(image.width / devicePixelRatio),
            color: Array.from(drawn.getImageData(10, 10, 1, 1).data.slice(0, 3)).join(","),
          });
        }
        return out;
      },
      names.map((name) => fs.readFileSync(path.join(dir, name)).toString("base64")),
    );
    expect(seen).toEqual([
      { width: 390, color: "255,0,0" },
      { width: 390, color: "255,0,0" },
      { width: 1024, color: "255,255,255" },
      { width: 1024, color: "0,0,0" },
    ]);
    // the tab is as it was
    expect(
      await page.evaluate(() => ({ width: innerWidth, dark: matchMedia("(prefers-color-scheme: dark)").matches })),
    ).toEqual(before);

    // one width alone writes the file named
    const one = path.join(dir, "phone.png");
    expect(pinrailJson(["browser", "screenshot", "--width", "phone", "--out", one], { env })).toMatchObject({
      path: one,
      width: 390,
    });
  });
});

test("a screenshot right after a change to the page shows the change", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
  const name = `Try a colour ${Date.now()}`;
  const env = agent(`repaint-${Date.now()}`);
  expect(pinrail(["status", "--start", name], { env }).code).toBe(0);
  const page = await context.newPage();
  await page.goto(`${site.url}/themes.html`);
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await panel.getByRole("button", { name: new RegExp(name) }).click();
  await share({ page, panel, host: new URL(site.url).host });
  await panel.getByRole("button", { name: "Allow actions" }).click();
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].actions).toBe(true);
  await page.bringToFront();

  const dir = scratch("pinrail-repaint-");
  const colors = ["255,0,0", "0,128,0", "0,0,255", "255,255,0", "0,255,255"];
  const pngs: string[] = [];
  for (const [i, color] of colors.entries()) {
    // the page stays busy for a moment after the change, as a large page does
    const busy = "setTimeout(() => { const end = Date.now() + 400; while (Date.now() < end); })";
    pinrailJson(["browser", "eval", `document.body.style.background = "rgb(${color})"; ${busy}`], { env });
    const out = path.join(dir, `${i}.png`);
    pinrailJson(["browser", "screenshot", "--out", out], { env });
    pngs.push(fs.readFileSync(out).toString("base64"));
  }
  const seen = await page.evaluate(async (pngs) => {
    const out = [];
    for (const png of pngs) {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const drawn = canvas.getContext("2d")!;
      drawn.drawImage(image, 0, 0);
      out.push(Array.from(drawn.getImageData(10, 10, 1, 1).data.slice(0, 3)).join(","));
    }
    return out;
  }, pngs);
  expect(seen).toEqual(colors);
});

test("a recorded tab's steps before the person's message are replayed with their screenshots", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
  const name = `Check what happened ${Date.now()}`;
  const env = agent(`replay-${Date.now()}`);
  expect(pinrail(["status", "--start", name], { env }).code).toBe(0);
  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html`);
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await panel.getByRole("button", { name: new RegExp(name) }).click();
  await share({ page, panel, host: new URL(site.url).host });

  // nothing is recorded until the person turns it on
  const off = pinrail(["browser", "replay"], { env });
  expect(off.code).toBe(2);
  expect(off.stderr).toContain("turns recording on");
  const record = panel.getByRole("button", { name: "Record what happens" });
  await record.click();
  await expect(record).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByLabel("Shared tab")).toContainText("shared · recording");
  if (shots) await panel.screenshot({ path: `${shots}/share-recording.png` });
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].recording).toBe(true);

  await page.bringToFront();
  await page.locator("input.search").fill("red shoes");
  await page.locator("input.search").press("Enter");
  // the steps within a moment share a screenshot: the click comes after
  // the typing's, so that it has one of its own
  const early = scratch("pinrail-replay-");
  const last = () => pinrailJson(["browser", "replay", "--out", early], { env }).steps.at(-1);
  await expect.poll(last).toMatchObject({ kind: "press", shot: expect.any(String) });
  await page.locator("button.save").click();
  // a link to another page of the site, followed at once
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "/themes.html";
    link.textContent = "Themes";
    document.body.prepend(link);
  });
  await page.getByRole("link", { name: "Themes" }).click();
  await page.waitForURL(/themes\.html/);
  // the screenshot of the last step is taken a moment after it
  await expect.poll(last).toMatchObject({ kind: "navigation", shot: expect.any(String) });

  // the person sends a message; what they do after it is not part of the replay
  const box = panel.getByRole("textbox", { name: "Message to the agent" });
  await box.click();
  await box.pressSequentially("Check what happened");
  await panel.getByRole("button", { name: "Send" }).click();
  await expect(box).toHaveText("");
  await page.bringToFront();
  await page.locator("body").click();

  const dir = scratch("pinrail-replay-");
  const replay = pinrailJson(["browser", "replay", "--out", dir], { env });
  expect(replay.marked).toBe(true);
  expect(
    replay.steps.map((step: any) => [step.kind, step.selector ?? step.key ?? null, step.text ?? step.label ?? null]),
  ).toEqual([
    ["type", "input.search", "red shoes"],
    ["press", "input.search", null],
    ["click", "button.save", "Save changes"],
    ["click", "a", "Themes"],
    ["navigation", null, null],
  ]);
  expect(replay.steps[4].url).toBe(`${site.url}/themes.html`);
  // the click and the page change each have a screenshot, however close together
  const shot = replay.steps[2].shot;
  expect(shot).toBe(path.join(dir, "03-click.jpg"));
  expect(fs.readFileSync(shot).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  expect(replay.steps[3].shot).toBe(path.join(dir, "04-click.jpg"));
  expect(replay.steps[4].shot).toBe(path.join(dir, "05-navigation.jpg"));
  const text = pinrail(["browser", "replay", "--out", dir, "--markdown"], { env }).stdout;
  expect(text).toContain('Typed "red shoes" into `input.search` "Search"');
  expect(text).toContain('Clicked `button.save` "Save changes"');

  // turning recording off forgets what was recorded
  await panel.bringToFront();
  await record.click();
  await expect(record).toHaveAttribute("aria-pressed", "false");
  expect(pinrail(["browser", "replay"], { env }).code).toBe(2);
});

test("a replay asked for right after a click has the click's screenshot", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
  const name = `Check the click ${Date.now()}`;
  const env = agent(`replay-click-${Date.now()}`);
  expect(pinrail(["status", "--start", name], { env }).code).toBe(0);
  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html`);
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await panel.getByRole("button", { name: new RegExp(name) }).click();
  await share({ page, panel, host: new URL(site.url).host });
  const record = panel.getByRole("button", { name: "Record what happens" });
  await record.click();
  await expect(record).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].recording).toBe(true);

  await page.bringToFront();
  await page.locator("button.save").click();
  const dir = scratch("pinrail-replay-");
  let click: any;
  await expect
    .poll(() => (click = pinrailJson(["browser", "replay", "--out", dir], { env }).steps.at(-1)))
    .toMatchObject({ kind: "click" });
  expect(click.shot).toEqual(expect.any(String));
});

/** The steps the extension keeps of recorded tabs, or those of its stopped recordings, and whether each has its screenshot. */
function keptSteps(worker: Worker, store: "steps" | "drafts" = "steps") {
  return worker.evaluate(
    (store) =>
      new Promise<{ kind: string; shot: boolean }[]>((resolve, reject) => {
        type Saved = { kind: string; shot?: Blob };
        const opened = indexedDB.open("pinrail-recording", 2);
        opened.onsuccess = () => {
          const listed = opened.result.transaction(store).objectStore(store).getAll();
          listed.onsuccess = () => {
            const steps: Saved[] =
              store === "steps" ? listed.result : listed.result.flatMap((draft: { steps: Saved[] }) => draft.steps);
            resolve(steps.map((step) => ({ kind: step.kind, shot: step.shot instanceof Blob })));
          };
          listed.onerror = () => reject(listed.error);
        };
        opened.onerror = () => reject(opened.error);
      }),
    store,
  );
}

test("the Record button adds a recording of a tab to the message, which the agent reads", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "sessions:files", "browser:link"]);
  const name = `Fix what I recorded ${Date.now()}`;
  const env = agent(`recording-${Date.now()}`);
  expect(pinrail(["status", "--start", name], { env }).code).toBe(0);
  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html`);
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await panel.getByRole("button", { name: new RegExp(name) }).click();

  // the screenshots of a recording that was never sent, left after Chrome restarted
  const drafts = () =>
    worker.evaluate(
      () =>
        new Promise<string[]>((resolve, reject) => {
          const opened = indexedDB.open("pinrail-recording", 2);
          opened.onsuccess = () => {
            const listed = opened.result.transaction("drafts").objectStore("drafts").getAllKeys();
            listed.onsuccess = () => resolve(listed.result.map(String));
            listed.onerror = () => reject(listed.error);
          };
          opened.onerror = () => reject(opened.error);
        }),
    );
  await worker.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const opened = indexedDB.open("pinrail-recording", 2);
        opened.onupgradeneeded = () => {
          const steps = opened.result.createObjectStore("steps", { keyPath: "id", autoIncrement: true });
          steps.createIndex("tab", ["tabId", "at"]);
          opened.result.createObjectStore("drafts", { keyPath: "id" });
        };
        opened.onsuccess = () => {
          const transaction = opened.result.transaction("drafts", "readwrite");
          transaction.objectStore("drafts").put({ id: "left-behind", steps: [] });
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        };
      }),
  );

  // the tab is not shared; the page is slow to show the recording's hint,
  // and what the person does meanwhile is recorded all the same
  await worker.evaluate(() => {
    const send = chrome.tabs.sendMessage.bind(chrome.tabs) as (...args: unknown[]) => Promise<unknown>;
    (chrome.tabs as any).sendMessage = async (...args: unknown[]) => {
      if ((args[1] as { type?: string })?.type === "recording-hint")
        await new Promise((later) => setTimeout(later, 1000));
      return send(...args);
    };
  });
  const record = panel.getByRole("button", { name: "Record", exact: true });
  await record.click();
  const stop = panel.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toHaveAttribute("aria-pressed", "true");
  if (shots) await panel.screenshot({ path: `${shots}/record-button.png` });

  await page.bringToFront();
  await page.locator("input.search").fill("red shoes");
  await page.locator("input.search").press("Enter");
  await page.locator("button.save").click();
  // at a person's pace: Chrome takes two screenshots a second at most
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "/themes.html";
    link.textContent = "Themes";
    document.body.prepend(link);
  });
  await page.getByRole("link", { name: "Themes" }).click();
  await page.waitForURL(/themes\.html/);
  // the panel is a tab here, and Chrome takes no screenshot of the page once
  // the panel is in front of it: every step has its screenshot before that
  await expect
    .poll(async () => (await keptSteps(worker)).map((step) => [step.kind, step.shot]))
    .toEqual([
      ["type", true],
      ["press", true],
      ["click", true],
      ["click", true],
      ["navigation", true],
    ]);

  await panel.bringToFront();
  await stop.click();
  await expect(record).toHaveAttribute("aria-pressed", "false");
  // only the new recording's screenshots are kept, once they are saved
  await expect.poll(drafts).toEqual([expect.not.stringMatching(/^left-behind$/)]);
  const box = panel.getByRole("textbox", { name: "Message to the agent" });
  const pill = box.getByLabel(/^Recording: 5 steps · \d+ s$/);
  await expect(pill).toBeVisible();
  // what the person does after the recording is not part of it
  await page.bringToFront();
  await page.locator("body").click();
  await panel.bringToFront();
  await box.click();
  await box.press("End");
  await box.pressSequentially("Saving fails");
  if (shots) await panel.screenshot({ path: `${shots}/record-pill.png` });
  await panel.getByRole("button", { name: "Send" }).click();
  await expect(box).toHaveText("");
  await expect.poll(drafts).toEqual([]);
  await expect(panel.getByLabel(/^Recording 1: 5 steps/)).toBeVisible();
  if (shots) await panel.screenshot({ path: `${shots}/record-sent.png` });

  const recording = pinrailJson(["browser", "recording"], { env });
  expect(recording.number).toBe(1);
  expect(
    recording.steps.map((step: any) => [step.kind, step.selector ?? step.key ?? null, step.text ?? step.label ?? null]),
  ).toEqual([
    ["type", "input.search", "red shoes"],
    ["press", "input.search", null],
    ["click", "button.save", "Save changes"],
    ["click", "a", "Themes"],
    ["navigation", null, null],
  ]);
  // each screenshot is a file of the session
  for (const step of recording.steps.slice(2)) {
    expect(fs.readFileSync(step.shot).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  }
  // a click on a button or a link also has the page as it was before it
  for (const step of recording.steps.slice(2, 4)) {
    expect(fs.readFileSync(step.before).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  }
  expect(recording.steps[0].before ?? null).toBeNull();
  const text = pinrail(["browser", "recording", "1", "--markdown"], { env }).stdout;
  expect(text).toContain('Clicked `button.save` "Save changes"');
  expect(text).toContain("The tab is not shared with this session");
});

test("the panel lists a command by the title the agent gave it, and the action the app refused", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "titled");
  const { panel, env } = shared;
  await share(shared);
  expect(pinrail(["browser", "dom", "h1", "--title", "Read the heading"], { env }).code).toBe(0);
  // actions are not allowed on the tab, so the app refuses the script
  expect(pinrail(["browser", "eval", "document.title", "--title", "Count the rows"], { env }).code).not.toBe(0);

  await panel.getByTitle("Show what the agent did").click();
  const activity = panel.getByRole("list", { name: "What the agent did" });
  await expect(activity.getByRole("listitem")).toContainText(["Count the rows", "Read the heading"]);
  // the refusal says why, and the heading counts it apart
  await expect(activity.getByRole("listitem").first()).toContainText("Refused: actions are not allowed on this tab");
  await expect(activity.getByRole("listitem").last()).toContainText("dom h1");
  await expect(panel.getByTitle("Hide what the agent did")).toContainText("Read 1× · 1 refused");

  // once actions are allowed, the script runs and is counted as one
  await panel.getByRole("button", { name: "Allow actions" }).click();
  await expect(panel.getByRole("button", { name: "Allow actions" })).toHaveAttribute("aria-pressed", "true");
  const script = "const rows = [...document.querySelectorAll('li')];\nrows.map((row) => row.textContent);";
  expect(pinrail(["browser", "eval", script, "--title", "List the items"], { env }).code).toBe(0);
  await expect(activity.getByRole("listitem").first()).toContainText("List the items");
  await expect(activity.getByRole("listitem").first()).toContainText("eval · 2 lines");
  // how long the command took, which a busy computer can make a second or more
  await expect(activity.getByRole("listitem").first()).toContainText(/\d+ items? · (\d+ ms|\d+\.\d s)/);
  await expect(panel.getByTitle("Hide what the agent did")).toContainText("Ran 1 script · read 1× · 1 refused");

  // the script's row opens into its code and the start of its result
  const opener = activity.getByRole("button", { name: "List the items" });
  await opener.click();
  await expect(opener).toHaveAttribute("aria-expanded", "true");
  await expect(activity.getByLabel("Script")).toContainText("document.querySelectorAll('li')");
  await expect(activity.getByLabel("Script").locator(".hljs-keyword").first()).toHaveText("const");
  const preview = await activity.getByLabel("Result").innerText();
  expect(preview).toMatch(/^\[".*"\]$/);
  // the result opens whole, laid out, in a tab of its own
  const [opened] = await Promise.all([
    context.waitForEvent("page"),
    activity.getByRole("button", { name: "Open the result" }).click(),
  ]);
  await expect(opened.locator("body")).toContainText(JSON.parse(preview)[0]);
  expect(await opened.locator("body").innerText()).toContain('[\n  "');
  await opened.close();
  if (process.env.PANEL_SHOTS) await panel.screenshot({ path: `${process.env.PANEL_SHOTS}/activity-rows.png` });
});

test("an agent scrolls the shared tab without actions, and hovers an element once they are allowed", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "pointer");
  const { page, panel, env } = shared;
  // sharing reloads the tab: the elements go in once it has loaded again
  const reloaded = page.waitForEvent("load");
  await share(shared);
  await reloaded;
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = "#menu:hover { background: rgb(255, 0, 0); } #tip { display: none; }";
    document.head.append(style);
    const menu = Object.assign(document.createElement("div"), { id: "menu", textContent: "Menu" });
    const tip = Object.assign(document.createElement("div"), { id: "tip", textContent: "Opened" });
    menu.addEventListener("mouseenter", () => (tip.style.display = "block"));
    const spacer = Object.assign(document.createElement("div"), { style: "height: 3000px" });
    const far = Object.assign(document.createElement("p"), { id: "far", textContent: "The end" });
    document.body.append(menu, tip, spacer, far);
  });

  // scrolling only moves the view, so it needs no permission for actions
  const into = pinrailJson(["browser", "scroll", "#far"], { env });
  expect(into).toMatchObject({ selector: "#far", matches: 1 });
  expect(into.y).toBeGreaterThan(2000);
  expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(into.y);
  expect(await page.evaluate(() => document.querySelector("#far")!.getBoundingClientRect().top)).toBeLessThan(
    await page.evaluate(() => innerHeight),
  );
  expect(pinrailJson(["browser", "scroll", "--to", "top"], { env }).y).toBe(0);
  expect(pinrailJson(["browser", "scroll", "--by", "500"], { env }).y).toBe(500);
  expect(pinrailJson(["browser", "scroll", "--to", "bottom"], { env }).y).toBe(
    await page.evaluate(() => document.documentElement.scrollHeight - innerHeight),
  );
  const missing = pinrail(["browser", "scroll", "#nowhere"], { env });
  expect(missing.code).not.toBe(0);
  expect(missing.stderr).toContain("No element matches #nowhere");

  // hovering is an action
  expect(pinrail(["browser", "hover", "#menu"], { env }).stderr).toContain("actions");
  await panel.getByRole("button", { name: "Allow actions" }).click();
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].actions).toBe(true);
  const hovered = pinrailJson(["browser", "hover", "#menu"], { env });
  expect(hovered).toMatchObject({ selector: "#menu", matches: 1, tag: "div", text: "Menu" });
  await expect(page.locator("#tip")).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.querySelector("#menu")!).backgroundColor)).toBe(
    "rgb(255, 0, 0)",
  );
  expect(pinrail(["browser", "hover", "#menu", "--markdown"], { env }).stdout).toContain(
    `Hovered over \`#menu\` ("Menu").`,
  );
  expect(pinrail(["browser", "scroll", "--to", "top", "--markdown"], { env }).stdout).toContain(
    "The page is scrolled to 0 of",
  );

  await panel.getByTitle("Show what the agent did").click();
  const activity = panel.getByRole("list", { name: "What the agent did" });
  await expect(activity).toContainText("Hovered over #menu");
  await panel.getByRole("button", { name: /^Show all/ }).click();
  await expect(activity).toContainText("scroll #far");
});

test.describe(() => {
  // laid out at the window's size, to which the debugger's emulation goes back
  test.use({ windowSize: true });

  test("an agent reads the page at another screen width, and the tab goes back as it was", async ({
    context,
    extensionId,
    site,
    worker,
  }) => {
    const shared = await beside(context, extensionId, worker, site, "widths");
    const { page, panel, env } = shared;
    const reloaded = page.waitForEvent("load");
    await share(shared);
    await reloaded;
    const before = await page.evaluate(() => innerWidth);
    await page.evaluate(() => {
      const style = document.createElement("style");
      style.textContent = "#wide { width: 600px } @media (max-width: 500px) { #wide { display: none } }";
      document.head.append(style);
      const wide = Object.assign(document.createElement("button"), { id: "wide", textContent: "Only on wide screens" });
      document.body.append(wide);
    });
    await panel.getByRole("button", { name: "Allow actions" }).click();
    await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs[0].actions).toBe(true);

    const width = "[innerWidth, getComputedStyle(document.querySelector('#wide')).display]";
    expect(pinrailJson(["browser", "eval", width, "--width", "phone"], { env }).value).toEqual([390, "none"]);
    expect(pinrailJson(["browser", "eval", width], { env }).value).toEqual([before, "inline-block"]);

    const styles = pinrailJson(["browser", "styles", "#wide", "--property", "display", "--width", "390"], { env });
    expect(styles.computed.display).toBe("none");
    expect(pinrail(["browser", "styles", "#wide", "--width", "390", "--markdown"], { env }).stdout).toContain(
      "At 390 px wide",
    );

    const narrow = pinrail(["browser", "dom", "--a11y", "--width", "390", "--markdown"], { env }).stdout;
    expect(narrow).toContain("At 390 px wide");
    expect(narrow).not.toContain("Only on wide screens");
    expect(pinrail(["browser", "dom", "--a11y", "--markdown"], { env }).stdout).toContain("Only on wide screens");

    // the person's tab is as it was
    expect(await page.evaluate(() => innerWidth)).toBe(before);
    await expect(page.locator("#wide")).toBeVisible();
  });
});

test("the side panel and the app show the framework of a development build", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "framework");
  const { page, panel } = shared;
  // the shop page has no framework
  await expect(panel.getByLabel("Share this tab")).toContainText(shared.host);
  await expect(panel.locator(".share-framework")).toHaveCount(0);

  await page.evaluate(() => {
    function Checkout() {}
    Object.assign(document.querySelector("button.checkout")!, {
      __reactFiber$test: { type: "button", return: { type: Checkout, return: null } },
    });
  });
  // the panel looks again a moment after the page loads
  await expect(panel.getByLabel("Share this tab").locator(".share-framework")).toHaveText("React", {
    timeout: 10_000,
  });
  if (shots) await panel.screenshot({ path: `${shots}/share-framework.png` });

  // and after the site once the tab is shared
  await share(shared);
  await expect(panel.getByLabel("Shared tab").locator(".share-framework")).toHaveText("React");
  // the app is told, for the session's header, once the page shared again draws its components
  await page.evaluate(() => {
    function Checkout() {}
    Object.assign(document.querySelector("button.checkout")!, {
      __reactFiber$test: { type: "button", return: { type: Checkout, return: null } },
    });
  });
  await expect
    .poll(() => pinrailJson(["browser", "tabs"], { env: shared.env }).tabs[0]?.framework, { timeout: 15_000 })
    .toBe("react");
  if (shots) {
    await panel.emulateMedia({ colorScheme: "dark" });
    await panel.screenshot({ path: `${shots}/share-framework-dark.png` });
  }
});

test("source asks the debugger for where a component is defined and for an element's event listeners", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const shared = await beside(context, extensionId, worker, site, "listeners");
  const { page, env } = shared;
  await share(shared);
  const origin = new URL(page.url()).origin;
  await context.route(`${origin}/app/src/cart.js`, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: [
        "// the cart",
        "window.Summary = function Summary() {",
        "  return null;",
        "};",
        'document.querySelector("button.checkout").addEventListener("click", function onCheckout() {',
        '  console.log("checkout");',
        "});",
      ].join("\n"),
    }),
  );
  await page.evaluate(async () => {
    const script = document.createElement("script");
    script.src = "/app/src/cart.js";
    await new Promise((resolve) => {
      script.onload = resolve;
      document.head.append(script);
    });
    // a React component with no file or stack recorded, as some builds leave it
    const summary = document.createElement("div");
    summary.className = "summary";
    Object.assign(summary, {
      __reactFiber$test: {
        type: "div",
        return: { type: (window as unknown as { Summary: () => null }).Summary, return: null },
      },
    });
    document.body.append(summary);
  });

  // without --debugger, light capture reads the page alone
  const plain = await pinrailWhileLoading(["browser", "source", "button.checkout"], env);
  expect(plain).toEqual({ selector: "button.checkout", matches: 1, component: null });

  const defined = await pinrailWhileLoading(["browser", "source", "div.summary", "--debugger"], env);
  expect(defined.component).toMatchObject({
    framework: "react",
    names: ["Summary"],
    file: "/app/src/cart.js",
    line: 2,
  });

  const listened = await pinrailWhileLoading(["browser", "source", "button.checkout", "--debugger"], env);
  expect(listened.component).toBeNull();
  expect(listened.listeners).toContainEqual(
    expect.objectContaining({ type: "click", file: "/app/src/cart.js", line: 5 }),
  );
});

/** Records a page with the side panel's Record button, with the page in front. */
async function recordPage(context: BrowserContext, extensionId: string, site: { url: string }, worker: Worker) {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "sessions:files", "browser:link"]);
  const name = `Record until Escape ${Date.now()}`;
  const env = agent(`recording-esc-${Date.now()}`);
  expect(pinrail(["status", "--start", name], { env }).code).toBe(0);
  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html`);
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await panel.getByRole("button", { name: new RegExp(name) }).click();

  const record = panel.getByRole("button", { name: "Record", exact: true });
  await record.click();
  await expect(panel.getByRole("button", { name: "Stop", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.bringToFront();
  await expect(page.locator("pinrail-recording")).toBeAttached();
  const box = panel.getByRole("textbox", { name: "Message to the agent" });
  return { page, record, pill: box.getByLabel(/^Recording: 1 step · \d+ s$/) };
}

/** Makes Chrome take a second over each screenshot, as on a busy computer. Answers how many it was asked for. */
async function slowScreenshots(worker: Worker) {
  await worker.evaluate(() => {
    const take = chrome.tabs.captureVisibleTab.bind(chrome.tabs) as (...args: unknown[]) => Promise<string>;
    const scope = globalThis as unknown as { asked: number };
    scope.asked = 0;
    (chrome.tabs as any).captureVisibleTab = async (...args: unknown[]) => {
      scope.asked++;
      await new Promise((later) => setTimeout(later, 1000));
      return take(...args);
    };
  });
  return () => worker.evaluate(() => (globalThis as unknown as { asked: number }).asked);
}

test("Escape on the page stops the Record button's recording", async ({ context, extensionId, site, worker }) => {
  const { page, record, pill } = await recordPage(context, extensionId, site, worker);
  if (shots) await page.screenshot({ path: `${shots}/record-hint.png` });
  await page.locator("button.save").click();
  await expect.poll(async () => (await keptSteps(worker)).map((step) => step.shot)).toEqual([true]);
  await page.keyboard.press("Escape");

  await expect(page.locator("pinrail-recording")).not.toBeAttached();
  await expect(record).toHaveAttribute("aria-pressed", "false");
  // Escape stopped the recording and is not one of its steps
  await expect(pill).toBeVisible();
});

test("a recording stopped right after a click has the click", async ({ context, extensionId, site, worker }) => {
  const { page, pill } = await recordPage(context, extensionId, site, worker);
  const asked = await slowScreenshots(worker);
  await page.locator("button.save").click();
  // the screenshot of the page before the click is being taken
  await expect.poll(asked).toBe(1);
  await page.keyboard.press("Escape");
  await expect(pill).toBeVisible();
  expect(await keptSteps(worker, "drafts")).toEqual([{ kind: "click", shot: true }]);
});

test("a recording stopped while a screenshot is taken has the screenshot", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const { page, pill } = await recordPage(context, extensionId, site, worker);
  const asked = await slowScreenshots(worker);
  await page.locator("button.save").click();
  // the screenshot of the page after the click is being taken
  await expect.poll(asked).toBe(2);
  await page.keyboard.press("Escape");
  await expect(pill).toBeVisible();
  expect(await keptSteps(worker, "drafts")).toEqual([{ kind: "click", shot: true }]);
});

test("the Share button shares with actions, and remembers how each site was shared", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const { panel, host } = await beside(context, extensionId, worker, site, "levels");
  const row = panel.getByLabel("Share this tab");
  const actions = panel.getByRole("button", { name: "Allow actions" });
  const stop = panel.getByRole("button", { name: "Stop sharing" });

  // a site shared for the first time is explained, with what actions allow
  await panel.getByRole("button", { name: "Share with actions" }).click();
  await expect(row).toContainText("act in the tab");
  await panel.getByRole("button", { name: "Share and reload" }).click();
  await expect(panel.getByLabel("Shared tab")).toContainText(`${host} shared`);
  await expect(actions).toHaveAttribute("aria-pressed", "true");
  // this computer is not a production site
  await expect(panel.getByLabel("Shared tab")).not.toContainText("production");
  await stop.click();

  // the menu shares another way, at once for a site shared before
  await panel.getByRole("button", { name: "More ways to share" }).click();
  if (shots) await panel.screenshot({ path: `${shots}/share-menu.png` });
  await expect(panel.getByRole("menuitemradio", { name: /^Share with actions/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await panel.getByRole("menuitemradio", { name: /^Share read only/ }).click();
  await expect(panel.getByLabel("Shared tab")).toContainText(`${host} shared`);
  await expect(actions).toHaveAttribute("aria-pressed", "false");
  await stop.click();
  // and the button offers the way the site was shared last
  await expect(panel.getByRole("button", { name: "Share read only" })).toBeVisible();

  // turning on full capture on a shared tab is remembered too
  await panel.getByRole("button", { name: "Share read only" }).click();
  await panel.getByRole("button", { name: "Full capture" }).click();
  await expect(panel.getByRole("button", { name: "Full capture" })).toHaveAttribute("aria-pressed", "true");
  await stop.click();
  await expect(panel.getByRole("button", { name: "Share for debugging" })).toBeVisible();
});

test("the production site warning can be dismissed for a site, and turned off in the settings", async ({
  context,
  extensionId,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link", "runs:control"]);
  await context.route("https://shop.acme.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Shop</title><h1>Shop</h1>" }),
  );
  const page = await context.newPage();
  await page.goto("https://shop.acme.com/");
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 400, height: 720 });
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await panel.getByRole("button", { name: "New session" }).click();
  const warning = panel.getByText("shop.acme.com looks like a production site.");
  await expect(warning).toBeVisible();
  if (shots) await panel.screenshot({ path: `${shots}/production-warning.png` });

  // dismissed, it stays hidden for the site
  await panel.getByRole("button", { name: "Dismiss the warning for shop.acme.com" }).click();
  await expect(warning).toHaveCount(0);
  await panel.reload();
  await panel.getByRole("button", { name: "New session" }).click();
  await expect(panel.getByRole("textbox", { name: "Task" })).toBeVisible();
  await expect(warning).toHaveCount(0);

  // turning the warnings off and on again shows the dismissed ones
  const settings = panel.getByRole("button", { name: "Settings" });
  const toggle = panel.getByRole("menuitemcheckbox", { name: /Warn about production sites/ });
  await settings.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  if (shots) await panel.screenshot({ path: `${shots}/production-warning-setting.png` });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await panel.keyboard.press("Escape");
  await expect(warning).toBeVisible();

  // turned off, no warning shows
  await settings.click();
  await toggle.click();
  await panel.keyboard.press("Escape");
  await expect(warning).toHaveCount(0);
});
