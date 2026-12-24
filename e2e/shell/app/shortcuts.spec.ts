// The keyboard-shortcuts dialog: the keys in sections, those of the page
// first, and every section on request or when searching.

import { expect, test, type Page } from "../fixtures";
import { core } from "../helpers";

const dialog = (page: Page) => page.getByRole("dialog", { name: "Keyboard shortcuts" });
const sections = (page: Page) => dialog(page).getByRole("heading", { level: 3 });

test("? shows the keys of the page in sections, and every section on request", async ({ page }) => {
  await page.goto("/#/items");
  await expect(page.getByRole("heading", { name: "Work items", level: 1 })).toBeVisible();
  await page.keyboard.press("?");
  await expect(sections(page)).toHaveText(["Work items", "General"]);
  await expect(dialog(page)).toContainText("Queue the work item");
  await expect(dialog(page)).not.toContainText("Archive or unarchive the session");

  await dialog(page).getByRole("button", { name: "Show all shortcuts" }).click();
  await expect(sections(page)).toHaveText(["Work items", "General", "Inbox", "Review", "Sessions"]);
  await page.keyboard.press("Escape");

  // another page, other keys
  await page.goto("/#/sessions");
  await page.keyboard.press("?");
  await expect(sections(page)).toHaveText(["Sessions", "General"]);
  await expect(dialog(page)).toContainText("Archive or unarchive the session");
  await expect(dialog(page)).toContainText("Next / previous session");
});

test("a search looks through every section", async ({ page }) => {
  await page.goto("/#/");
  // a key pressed before the window has drawn reaches no handler
  await expect(page.getByRole("heading", { name: /^Inbox/, level: 1 })).toBeVisible();
  await page.keyboard.press("?");
  await expect(sections(page)).toHaveText(["Inbox", "General"]);
  await dialog(page).getByRole("searchbox", { name: "Search shortcuts" }).fill("queue");
  await expect(sections(page)).toHaveText(["Work items"]);
  await expect(dialog(page)).toContainText("Queue the work item");
});

test("Esc leaves a page's search field, so the page's keys work again", async ({ page, request }) => {
  const repo = `esc-${Date.now()}/app`;
  for (const title of ["First", "Second"]) {
    const response = await request.post(`${core}/api/v1/items`, {
      data: { repo, title, by: "claude-code", session: "s-esc" },
    });
    expect(response.status()).toBe(201);
  }
  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}`);
  const field = page.getByLabel("Search work items");
  await field.fill("Fi");
  await field.press("Escape");
  await expect(field).not.toBeFocused();
  await page.keyboard.press("j");
  await expect(field).toHaveValue("Fi");

  // the Sessions page too
  await page.goto("/#/sessions");
  const sessions = page.getByRole("searchbox", { name: /Search sessions/ });
  await sessions.fill("x");
  await sessions.press("Escape");
  await expect(sessions).not.toBeFocused();
});

test("⌘1 to ⌘3 go to the Inbox, Work items and Sessions pages, and ⌘4 opens the projects", async ({ page }) => {
  await page.goto("/#/sessions");
  await expect(page.getByRole("heading", { name: "Sessions", level: 1 })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+2");
  await expect(page).toHaveURL(/#\/items$/);
  await page.keyboard.press("ControlOrMeta+3");
  await expect(page).toHaveURL(/#\/sessions$/);
  await page.keyboard.press("ControlOrMeta+4");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(settings.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page).toHaveURL(/#\/$/);
  // the sidebar's links say their keys
  await page.getByRole("link", { name: /^Work items/ }).hover();
  await expect(page.getByRole("tooltip")).toContainText("2");
});

test("what is typed right after ⌘K lands in the palette's search", async ({ page }) => {
  await page.goto("/#/");
  // the app is busy after the key, as with a long list to draw, so that the
  // next keys wait for it
  await page.evaluate(() =>
    window.addEventListener("keydown", (event) => {
      if (event.key !== "k") return;
      const until = performance.now() + 500;
      while (performance.now() < until);
    }),
  );
  // sent in this order without waiting for the page to answer each
  const { keyboard } = page;
  await Promise.all([
    keyboard.down("ControlOrMeta"),
    keyboard.down("k"),
    keyboard.up("k"),
    keyboard.up("ControlOrMeta"),
    ...[..."inbox"].flatMap((key) => [keyboard.down(key), keyboard.up(key)]),
  ]);
  await expect(page.getByRole("dialog", { name: "Search" }).getByRole("combobox")).toHaveValue("inbox");
});
