// The theme toggle in the side panel moves every page of the extension
// from the system's appearance to light, to dark, and back.

import { expect, test } from "./fixtures";

test("the theme toggle switches the side panel and the options page", async ({ context, extensionId }) => {
  const panel = await context.newPage();
  await panel.emulateMedia({ colorScheme: "light" });
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  const root = panel.locator("html");
  await expect(root).toHaveAttribute("data-theme", "light");

  const options = await context.newPage();
  await options.emulateMedia({ colorScheme: "light" });
  await options.goto(`chrome-extension://${extensionId}/options.html`);

  await panel.getByRole("button", { name: "Theme: same as the system" }).click();
  await expect(panel.getByRole("button", { name: "Theme: light" })).toBeVisible();
  await panel.getByRole("button", { name: "Theme: light" }).click();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(panel.locator("body")).toHaveCSS("background-color", "rgb(24, 25, 27)");
  await expect(options.locator("html")).toHaveAttribute("data-theme", "dark");

  // back to the system's appearance, which is light here
  await panel.getByRole("button", { name: "Theme: dark" }).click();
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(options.locator("html")).toHaveAttribute("data-theme", "light");
});
