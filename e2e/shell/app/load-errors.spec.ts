// A list whose load fails says why, rather than showing an empty page.

import { expect, test, type Page } from "../fixtures";

test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

/** An error the core could give. */
const lockedDatabase = { status: 500, json: { error: "internal", message: "The database is locked." } };

/** Answers the requests for `pathname` with that error. */
const failing = (page: Page, pathname: string) =>
  page.route(
    (url) => url.pathname === pathname,
    (route) => route.fulfill(lockedDatabase),
  );

for (const [name, path, url] of [
  ["Sessions page", "/api/v1/sessions", "/#/sessions"],
  ["history", "/api/v1/reviews", "/#/?tab=history"],
  ["Work items page", "/api/v1/items", "/#/items"],
] as const)
  test(`the ${name} says when its list cannot be loaded`, async ({ page }) => {
    await failing(page, path);
    await page.goto(url);
    await expect(page.locator(".notice-danger")).toContainText("The database is locked.");
  });

test("the quick add says when it cannot load the repositories", async ({ page }) => {
  // the route is there before the page loads: a request sent right after a
  // page gets its first route can still reach the core
  let fails = false;
  await page.route(
    (url) => url.pathname === "/api/v1/projects",
    (route) => (fails ? route.fulfill(lockedDatabase) : route.continue()),
  );
  await page.goto("/#/");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  fails = true;
  await page.keyboard.press("ControlOrMeta+Shift+C");
  const dialog = page.getByRole("dialog", { name: "Add a work item" });
  await expect(dialog.locator(".notice-danger")).toContainText("The database is locked.");
});
