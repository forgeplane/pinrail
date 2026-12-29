import { expect, test } from "@playwright/test";

// A card in the plugin gallery opens the plugin's details in a dialog and
// changes the address to the plugin's page.

test("a card opens the plugin in a dialog at the plugin's address", async ({ page }) => {
  await page.goto("/plugins/");
  await page.locator('.plugin-card[data-plugin="canvas"]').click();

  const dialog = page.locator('dialog.plugin-dialog[data-plugin="canvas"]');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { level: 2, name: "Design canvas" })).toBeVisible();
  await expect(page).toHaveURL(/\/plugins\/canvas\/$/);
  await expect(page).toHaveTitle("Design canvas · Pinrail plugins");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/plugins\/$/);
  await expect(page).toHaveTitle("Plugins · Pinrail");
});

test("Back closes the dialog and Forward opens it again", async ({ page }) => {
  await page.goto("/plugins/");
  await page.locator('.plugin-card[data-plugin="list"]').click();
  const dialog = page.locator('dialog.plugin-dialog[data-plugin="list"]');
  await expect(dialog).toBeVisible();

  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/plugins\/$/);

  await page.goForward();
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/plugins\/list\/$/);
});

test("a dialog opened again before its close event arrives stays open", async ({ page }) => {
  await page.goto("/plugins/");
  await page.locator('.plugin-card[data-plugin="list"]').click();
  const dialog = page.locator('dialog.plugin-dialog[data-plugin="list"]');
  await expect(dialog).toBeVisible();

  // the browser sends the event after close() returns: hold it back until
  // Forward has opened the dialog again
  await page.evaluate(() => {
    addEventListener("close", (e) => e.isTrusted && e.stopImmediatePropagation(), { capture: true });
  });
  await page.goBack();
  await expect(dialog).toBeHidden();
  await page.goForward();
  await expect(dialog).toBeVisible();
  await dialog.evaluate((d) => d.dispatchEvent(new Event("close")));

  // long enough for a step back in the history to show
  await page.waitForTimeout(300);
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/plugins\/list\/$/);
  await expect(page).not.toHaveTitle("Plugins · Pinrail");
});

test("a click on the backdrop closes the dialog", async ({ page }) => {
  await page.goto("/plugins/");
  await page.locator('.plugin-card[data-plugin="list"]').click();
  const dialog = page.locator('dialog.plugin-dialog[data-plugin="list"]');
  await expect(dialog).toBeVisible();

  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/plugins\/$/);
});

test("the plugin's address opens its own page", async ({ page }) => {
  await page.goto("/plugins/canvas/");
  await expect(page.getByRole("heading", { level: 1, name: "Design canvas" })).toBeVisible();
  await expect(page.locator("dialog.plugin-dialog")).toHaveCount(0);
});
