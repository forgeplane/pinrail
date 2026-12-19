// The terminal panel under every page. The list of terminals, the tickets
// and the attach sockets are stood in for here, as the shell's core has no
// terminal host: each "shell" echoes what it receives.

import { expect, test, type Page } from "../fixtures";
import { core, sessionId } from "../helpers";

const isMac = process.platform === "darwin";
const NEW = isMac ? "Meta+T" : "Control+Shift+N";
const HIDE = isMac ? "Meta+J" : "Control+Shift+J";
const CLOSE = isMac ? "Meta+W" : "Control+Shift+W";

let n = 0;

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

type Open = { folder?: string; repo?: string; cols: number; rows: number };

/** Stands in for the terminal host, and records what was opened, closed
 *  and typed, by terminal. */
async function host(page: Page) {
  const shells: Record<string, unknown>[] = [];
  const opened: Open[] = [];
  const received: Record<string, string> = {};
  await page.route(/\/api\/v1\/shells(\/.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: { shells } });
    if (request.method() === "DELETE") {
      const terminal = decodeURIComponent(request.url().split("/").at(-1)!);
      shells.splice(
        shells.findIndex((s) => s.terminal === terminal),
        1,
      );
      return route.fulfill({ status: 204 });
    }
    const body = request.postDataJSON() as Open;
    opened.push(body);
    const shell = {
      terminal: `local:t_${opened.length}`,
      host: "local",
      folder: body.folder ?? "/home/me",
      repo: body.repo ?? null,
      started_at: new Date().toISOString(),
      program: { pid: 1, name: "zsh", args: ["-zsh"] },
      busy: false,
    };
    shells.push(shell);
    return route.fulfill({ status: 201, json: shell });
  });
  await page.route(/\/api\/v1\/terminals\/[^/]+\/tickets/, (route) => route.fulfill({ json: { ticket: "t" } }));
  await page.routeWebSocket(/\/api\/v1\/terminals\/[^/]+\/attach/, (ws) => {
    const terminal = decodeURIComponent(new URL(ws.url()).pathname.split("/")[4]);
    received[terminal] ??= "";
    ws.send(JSON.stringify({ t: "hello", v: 1, role: "controller", cols: 80, rows: 10 }));
    ws.send(JSON.stringify({ t: "snapshot_begin", format: "vt", cols: 80, rows: 10, cut: 0 }));
    ws.send(Buffer.concat([Buffer.from([0x02]), Buffer.from("$ ")]));
    ws.send(JSON.stringify({ t: "snapshot_end" }));
    ws.onMessage((message) => {
      if (typeof message === "string" || message[0] !== 0x10) return;
      received[terminal] += message.subarray(1).toString();
    });
  });
  return { opened, received };
}

/** Opens the page of a session that works in `folder`. */
async function openSession(page: Page, folder: string) {
  const session = `s-panel-${Date.now()}-${++n}`;
  const response = await page.request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { kind: "start", text: "Fix the login redirect", origin: { repo: "acme/api", folder } },
  });
  expect(response.status(), await response.text()).toBeLessThan(300);
  await page.goto(`/#/sessions/claude-code/${await sessionId(page.request, "claude-code", session)}`);
  await expect(page.getByText("Fix the login redirect").first()).toBeVisible();
}

const panel = (page: Page) => page.getByRole("region", { name: "Terminals" });
const tabs = (page: Page) => panel(page).getByRole("tab");
const inPanel = (page: Page) => page.evaluate(() => !!document.activeElement?.closest(".terminal-panel"));
async function ready(page: Page) {
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest(".terminal-surface"))).toBe(true);
  await expect(panel(page).getByRole("status")).toHaveText("You are typing");
}

test("the keys open, switch, hide and close the terminals", async ({ page }) => {
  const { opened, received } = await host(page);
  await openSession(page, "/work/acme-api");

  await page.keyboard.press("ControlOrMeta+J");
  await expect(tabs(page)).toHaveText(["acme-apizsh"]);
  expect(opened[0]).toMatchObject({ folder: "/work/acme-api", repo: "acme/api" });
  await ready(page);
  await page.keyboard.type("ls");
  await expect.poll(() => received["local:t_1"]).toBe("ls");

  await page.keyboard.press(NEW);
  await expect(tabs(page)).toHaveCount(2);
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await ready(page);
  await page.keyboard.type("two");
  await expect.poll(() => received["local:t_2"]).toBe("two");

  await page.keyboard.press("ControlOrMeta+Shift+BracketLeft");
  await expect(tabs(page).first()).toHaveAttribute("aria-selected", "true");
  await ready(page);
  await page.keyboard.type("!");
  await expect.poll(() => received["local:t_1"]).toBe("ls!");

  // hidden, the panel leaves the keyboard to the page
  await page.keyboard.press(HIDE);
  await expect(panel(page)).toBeHidden();
  expect(await inPanel(page)).toBe(false);
  await page.keyboard.press("ControlOrMeta+J");
  await ready(page);

  await page.keyboard.press(CLOSE);
  await expect(tabs(page)).toHaveCount(1);
  await ready(page);
  await page.keyboard.press(CLOSE);
  await expect(panel(page)).toBeHidden();
  expect(received).toEqual({ "local:t_1": "ls!", "local:t_2": "two" });
});

test("the panel stays on its tab on every page and after a reload", async ({ page }) => {
  await host(page);
  await openSession(page, "/work/acme-api");
  await page.getByRole("button", { name: "Show terminals" }).click();
  await ready(page);
  await page.keyboard.press(NEW);
  await expect(tabs(page)).toHaveCount(2);
  await tabs(page).first().click();

  await page.goto("/#/items");
  await expect(tabs(page).first()).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(tabs(page).first()).toHaveAttribute("aria-selected", "true");
  await expect(panel(page).getByRole("status")).toHaveText("You are typing");
  // the window that starts leaves the keyboard to the page
  expect(await inPanel(page)).toBe(false);
});

test("the panel is resized at its edge, and maximized over the page", async ({ page }) => {
  await host(page);
  await page.goto("/#/items");
  await page.getByRole("button", { name: "Show terminals" }).click();
  await ready(page);
  const height = async () => (await panel(page).boundingBox())!.height;
  const before = await height();
  const edge = (await page.getByRole("separator", { name: "Resize the terminals" }).boundingBox())!;
  await page.mouse.move(edge.x + 200, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + 200, edge.y - 76, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await height()) - before)).toBe(80);

  const main = page.locator(".app-main");
  const page_ = await main.boundingBox();
  await page.getByRole("button", { name: "Maximize the terminals" }).click();
  const box = page.locator(".terminal-panel-box");
  await expect.poll(async () => (await box.boundingBox())!.y).toBe(page_!.y);
  // the page under it keeps its size and takes no keys
  expect(await main.boundingBox()).toEqual(page_);
  await expect(main).toHaveAttribute("inert", "");
  await page.getByRole("button", { name: "Restore the terminals" }).click();
  await expect(main).not.toHaveAttribute("inert");
});
