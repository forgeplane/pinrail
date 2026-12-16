import type { BrowserContext, Page, Worker } from "@playwright/test";
import { loadState } from "../helpers/state";
import { expect, test } from "./fixtures";

type Site = { url: string; other: string };

/** Opens the test page and the panel, and presses the panel's Pick button for the page. */
async function startPicking(context: BrowserContext, extensionId: string, site: Site) {
  // the panel shows Pick only while it finds an app: the test's, not one
  // that may run on this computer's default port
  const { port } = loadState();
  await context.serviceWorkers()[0].evaluate((port) => chrome.storage.local.set({ port }), port);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html?remote=${encodeURIComponent(`${site.other}/frame.html`)}`);
  // the panel picks on the active tab, as it does from the side of the window
  await page.bringToFront();
  await panel.getByRole("button", { name: "Pick" }).click();
  await expect(page.locator("pinrail-picker")).toBeAttached();
  return { page, panel, selector: panel.locator("#selector") };
}

function lastPick(worker: Worker) {
  return worker.evaluate(async () => (await chrome.storage.session.get("lastPick")).lastPick);
}

/** Drags from one corner of a rectangle around the two elements to the other. */
async function dragAround(page: Page, first: string, last: string) {
  const from = (await page.locator(first).boundingBox())!;
  const to = (await page.locator(last).boundingBox())!;
  await page.mouse.move(from.x - 4, from.y - 4);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2);
  await page.mouse.move(to.x + to.width + 4, to.y + to.height + 4);
  await page.mouse.up();
}

test("a click picks the element, and the panel shows its selector", async ({ context, extensionId, site, worker }) => {
  const { page, selector } = await startPicking(context, extensionId, site);
  await page.locator(".save").click();
  // the button's id is generated, so its class names it
  await expect(selector).toHaveAttribute("data-selector", "button.save");
  expect(await lastPick(worker)).toMatchObject({
    kind: "element",
    tag: "button",
    text: "Save changes",
    role: "button",
    page: { url: page.url(), title: "Settings" },
  });
  // the page did not take the click
  await expect(page.locator("#clicks")).toHaveText("Clicks: 0");
});

test("picking goes on after a pick until Escape", async ({ context, extensionId, site, worker }) => {
  const { page, panel, selector } = await startPicking(context, extensionId, site);
  await expect(panel.getByRole("button", { name: "Pick", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.locator(".save").click();
  await expect(selector).toHaveAttribute("data-selector", "button.save");
  await page.locator(".search").click();
  await expect(selector).toHaveAttribute("data-selector", "input.search");
  await expect(page.locator("pinrail-picker")).toBeAttached();
  const numbers = await worker.evaluate(async () =>
    ((await chrome.storage.session.get("batch")).batch as { number: number }[]).map((b) => b.number),
  );
  expect(numbers).toEqual([1, 2]);
  await page.keyboard.press("Escape");
  await expect(page.locator("pinrail-picker")).not.toBeAttached();
  await expect(panel.getByRole("button", { name: "Pick", exact: true })).toHaveAttribute("aria-pressed", "false");
  // the page did not take the picks' clicks, and takes the next one
  await expect(page.locator("#clicks")).toHaveText("Clicks: 0");
  await page.locator(".save").click();
  await expect(page.locator("#clicks")).toHaveText("Clicks: 1");
});

test("Enter picks the highlighted element", async ({ context, extensionId, site, worker }) => {
  const { page, selector } = await startPicking(context, extensionId, site);
  await page.locator(".save").hover();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(selector).toHaveAttribute("data-selector", "div.actions");
  expect(await lastPick(worker)).toMatchObject({ kind: "element", tag: "div" });
  await expect(page.locator("pinrail-picker")).toBeAttached();
});

test("Pick pressed again stops picking", async ({ context, extensionId, site }) => {
  const { page, panel } = await startPicking(context, extensionId, site);
  await page.locator(".save").click();
  await panel.getByRole("button", { name: "Pick", exact: true }).click();
  await expect(page.locator("pinrail-picker")).not.toBeAttached();
  await expect(panel.getByRole("button", { name: "Pick", exact: true })).toHaveAttribute("aria-pressed", "false");
});

test("Arrow Up moves the pick to the parent, and Arrow Down back to the child", async ({
  context,
  extensionId,
  site,
}) => {
  const { page, selector } = await startPicking(context, extensionId, site);
  const grace = page.locator(".members li").nth(1);
  await grace.hover();
  await page.keyboard.press("ArrowUp");
  await grace.click();
  await expect(selector).toHaveAttribute("data-selector", "ul.members");

  await page.keyboard.press("ArrowDown");
  await grace.click();
  await expect(selector).toHaveAttribute("data-selector", "ul.members > li:nth-of-type(2)");
});

test("the arrow keys walk the pick from the side panel too, which has the keyboard after Pick", async ({
  context,
  extensionId,
  site,
}) => {
  const { page, panel, selector } = await startPicking(context, extensionId, site);
  const grace = page.locator(".members li").nth(1);
  await grace.hover();
  await panel.keyboard.press("ArrowUp");
  await grace.click();
  await expect(selector).toHaveAttribute("data-selector", "ul.members");
});

test("a drag picks a region with the elements it covers", async ({ context, extensionId, site, worker }) => {
  const { page, selector } = await startPicking(context, extensionId, site);
  await dragAround(page, ".search", ".filters");
  await expect(selector).toHaveAttribute("data-selector", /^Region \d+ × \d+, around input\.search, div\.filters$/);
  const pick = await lastPick(worker);
  expect(pick.kind).toBe("region");
  const search = (await page.locator(".search").boundingBox())!;
  expect(pick.rect.x).toBeCloseTo(search.x - 4, 0);
  expect(pick.rect.y).toBeCloseTo(search.y - 4, 0);
});

test("the picker reaches into shadow roots and frames", async ({ context, extensionId, site, worker }) => {
  const { page, selector } = await startPicking(context, extensionId, site);
  await page.locator("user-card .follow").click();
  await expect(selector).toHaveAttribute("data-selector", "user-card >>> button.follow");

  // a frame of the page's origin, which the page's picker serves
  await page.frameLocator(".preview").locator(".inner").click();
  await expect(selector).toHaveAttribute("data-selector", "button.inner");
  expect(await lastPick(worker)).toMatchObject({
    frame: { selector: "iframe.preview", url: `${site.url}/frame.html` },
    page: { url: page.url() },
  });

  // a frame of another origin, which has a picker of its own
  await page.frameLocator(".remote").locator(".note").click();
  await expect(selector).toHaveAttribute("data-selector", "p.note");
  expect(await lastPick(worker)).toMatchObject({
    frame: { selector: null, url: `${site.other}/frame.html` },
    page: { url: page.url(), title: "Settings" },
  });

  // Escape in the page ends picking in that frame too
  await page.keyboard.press("Escape");
  await expect(page.frameLocator(".remote").locator("pinrail-picker")).not.toBeAttached();
});

test("a picker left in the page after the extension reloads lets the page have its clicks", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const { page } = await startPicking(context, extensionId, site);
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  // the extension reloads, as after an update or a development rebuild,
  // and the picker it injected stays in the page
  await worker.evaluate(() => chrome.runtime.reload()).catch(() => {});
  await page.waitForTimeout(1000);

  // the first click finds the extension gone, and the picker steps aside
  await page.locator("button.save").click();
  await expect(page.locator("pinrail-picker")).not.toBeAttached();
  await page.locator("button.save").click();
  await expect(page.locator("#clicks")).toHaveText(/Clicks: [12]/);
  expect(errors.filter((e) => e.includes("Extension context invalidated"))).toEqual([]);
});
