// Shares a tab of Firefox with an agent, from the panel.

import type { Page } from "puppeteer-core";
import { pinrail } from "../helpers/pinrail";
import { expect, openPanel, press, text } from "./fixtures";

type Site = { url: string; other: string };

/** Opens a test page, the shop's unless `page` names another, and the panel beside it at the session of a new agent. */
export async function beside(page: Page, panel: Page, site: Site, name: string, { page: file = "shop.html" } = {}) {
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: `firefox-${name}-${Date.now()}` };
  expect(pinrail(["status", "--start", `Fix the ${name} checkout`], { env }).code).toBe(0);
  await page.goto(`${site.url}/${file}`);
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
export async function share(page: Page, panel: Page, how: string) {
  await press(panel, "More ways to share");
  await press(panel, how);
  const reloaded = page.waitForNavigation();
  await press(panel, "Share and reload");
  await expect.poll(() => text(panel, '[aria-label="Shared tab"]')).toContain("shared");
  await reloaded;
}
