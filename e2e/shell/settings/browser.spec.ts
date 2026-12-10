// Settings › Browser: the switch that lets agents open tabs of their own.

import path from "node:path";
import { expect, test } from "../fixtures";
import { core, settingSaved, settingsDialog } from "../helpers";

test.afterEach(async ({ request }) => {
  await request.patch(`${core}/api/v1/settings`, { data: { browser: { agent_tabs: false } } });
});

test("Let agents open tabs is off until the person turns it on", async ({ page, request }) => {
  await page.goto("/#/");
  await page.keyboard.press("ControlOrMeta+,");
  await settingsDialog(page)
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: "Browser", exact: true })
    .click();
  const toggle = settingsDialog(page).getByRole("switch", { name: "Let agents open tabs" });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await settingSaved(request, (s) => s.browser.agent_tabs, true);
  if (process.env.PINRAIL_SHOTS)
    await settingsDialog(page).screenshot({ path: path.join(process.env.PINRAIL_SHOTS, "browser-settings.png") });
});
