// A Settings section that throws while it renders: Settings shows what
// failed in its place, and the other sections stay usable.

import { expect, test } from "../fixtures";

test("a Settings section that fails to render leaves the other sections usable", async ({ page }) => {
  // a project the Projects section cannot draw: its repositories are not a list
  const broken = { id: "broken", name: "Broken", color: null, emoji: null, image: null, repos: 5 };
  await page.route(/\/api\/v1\/projects$/, (route) => route.fulfill({ json: { projects: [broken], loose: [] } }));
  await page.goto("/#/projects");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(settings.getByRole("heading", { name: "This page could not be shown" })).toBeVisible();

  // another section, which does not read the projects
  await settings.getByRole("button", { name: "General" }).click();
  await expect(settings.getByRole("heading", { name: "General" })).toBeVisible();
  await expect(settings.getByRole("heading", { name: "This page could not be shown" })).toHaveCount(0);

  // back on the section that failed, Settings tries to draw it again
  await page.unroute(/\/api\/v1\/projects$/);
  await settings.getByRole("button", { name: "Projects" }).click();
  await expect(settings.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
});
