// The Elements pane's Add to picks: the pane marks DevTools' selected
// element in the page and asks the worker to pick it. Playwright cannot
// open DevTools, so the test marks the element as the pane does.

import { expect, test } from "./fixtures";

test("the element DevTools selected is added to the picks, without picking", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html`);
  await page.locator("button.save").evaluate((e) => e.setAttribute("data-pinrail-inspected", ""));
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);

  const picked = await panel.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    return chrome.runtime.sendMessage({ type: "pick-inspected", tabId: tab.id });
  }, page.url());
  expect(picked).toEqual({ ok: true });

  await expect
    .poll(async () => (await worker.evaluate(() => chrome.storage.session.get("batch"))).batch?.[0]?.pick?.selector)
    .toBe("button.save");
  await expect(page.locator("[data-pinrail-inspected]")).toHaveCount(0);
  // the picker was injected to pick, not to start picking
  await page.locator("button.save").click();
  await expect(page.locator("#clicks")).toHaveText("Clicks: 1");
});
