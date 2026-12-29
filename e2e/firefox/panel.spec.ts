import { pinrail } from "../helpers/pinrail";
import { attribute, expect, press, test, text } from "./fixtures";

test("the panel connects, lists the sessions and sends one a message", async ({ panel }) => {
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: `firefox-${Date.now()}` };
  expect(pinrail(["status", "--start", "Fix the Firefox checkout"], { env }).code).toBe(0);
  await press(panel, "Fix the Firefox checkout");
  const focused = () =>
    panel.evaluate(() => {
      const box = document.querySelector<HTMLElement>('[role="textbox"]');
      box?.focus();
      return box !== null;
    });
  await expect.poll(focused).toBe(true);
  await panel.keyboard.type("Check the coupon too");
  await panel.keyboard.press("Enter");
  // the agent gets the message with its next status
  await expect
    .poll(() => pinrail(["status", "Looking at the coupon"], { env }).stdout)
    .toContain("Check the coupon too");
});

test("a click picks the element, with its picture, and the page does not take it", async ({ firefox, panel, site }) => {
  const page = await firefox.newPage();
  await page.goto(`${site.url}/picker.html`);
  // the panel picks on the tab in front, as it does from the sidebar
  await page.bringToFront();
  await press(panel, "Pick");
  await page.waitForSelector("pinrail-picker");
  await page.click(".save");
  await expect.poll(() => attribute(panel, "#selector", "data-selector")).toBe("button.save");
  expect(await text(page, "#clicks")).toBe("Clicks: 0");
  // Firefox gives the extension a picture of the page
  const picture = await panel.evaluate(async () => (await chrome.runtime.sendMessage({ type: "capture" })) as unknown);
  expect(JSON.stringify(picture)).toContain("data:image/png");
});
