// Adding a work item from any page with ⌘⇧C: a dialog with the Work items
// page's quick add, which on that page opens in place.

import { expect, test, type APIRequestContext, type Page } from "../fixtures";
import { core, settled } from "../helpers";

let counter = 0;
const fresh = (name = "repo") => `qd-${Date.now()}-${++counter}/${name}`;

async function add(request: APIRequestContext, repo: string, title: string) {
  const response = await request.post(`${core}/api/v1/items`, {
    data: { repo, title, by: "claude-code", session: "s-quick" },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { key: string };
}

async function listed(request: APIRequestContext, repo: string) {
  const response = await request.get(`${core}/api/v1/items?repo=${encodeURIComponent(repo)}`);
  return ((await response.json()) as { items: { key: string; title: string; repo: string }[] }).items.filter(
    (i) => i.repo === repo,
  );
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "Add a work item" });
const field = (page: Page) => dialog(page).getByRole("textbox", { name: "What needs to be done?" });

test("⌘⇧C adds a work item from any page, which stays where it is", async ({ page, request }) => {
  const repo = fresh("app");
  await add(request, repo, "Existing");
  // the inbox, narrowed to the repository the item goes in
  await page.goto(`/#/?repo=${encodeURIComponent(repo)}`);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();

  await page.keyboard.press("ControlOrMeta+Shift+C");
  await expect(field(page)).toBeFocused();
  await expect(dialog(page).getByRole("button", { name: "Repository" })).toHaveText(repo);

  // ⌘Enter adds it and keeps the dialog for the next one
  await field(page).fill("First from anywhere");
  await field(page).press("ControlOrMeta+Enter");
  await expect(field(page)).toHaveValue("");
  await expect(dialog(page)).toBeVisible();
  await expect.poll(async () => (await listed(request, repo)).map((i) => i.title)).toContain("First from anywhere");

  // Enter adds it and closes the dialog, leaving the page as it was, and
  // a toast names the item
  await field(page).fill("Second from anywhere");
  await field(page).press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  const second = (await listed(request, repo)).find((i) => i.title === "Second from anywhere")!;
  await expect(page.getByText(`${second.key} added`)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();

  // Esc closes it, adding nothing
  await page.goto("/#/sessions");
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await field(page).fill("Never added");
  await field(page).press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect((await listed(request, repo)).map((i) => i.title)).not.toContain("Never added");
});

test("on the Work items page, ⌘⇧C opens the page's own quick add", async ({ page, request }) => {
  const repo = fresh("app");
  await add(request, repo, "Existing");
  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}`);
  await expect(page.getByRole("heading", { name: "Work items", level: 1 })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await expect(
    page.getByTestId("item-quick-box").getByRole("textbox", { name: "What needs to be done?" }),
  ).toBeFocused();
  await expect(dialog(page)).toHaveCount(0);
});

test("the command palette offers to add a work item", async ({ page }) => {
  await page.goto("/#/");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "Search" });
  await palette.getByRole("combobox").fill("Add a work item");
  // the action, not a work item whose title says so
  await palette
    .getByRole("option")
    .filter({ has: page.locator(".palette-title", { hasText: /^Add a work item$/ }) })
    .click();
  await expect(field(page)).toBeFocused();
});

test("from a work item, the quick add starts on its repository", async ({ page, request }) => {
  const other = fresh("other-repo");
  // titles of their own, which the list's search finds among the other
  // tests' items
  const run = `${Date.now()}`;
  const elsewhere = `Elsewhere ${run}`;
  await add(request, other, elsewhere);
  const shown = fresh("item-repo");
  const item = await add(request, shown, `Theme loader ${run}`);
  // the quick add used another repository last
  await page.addInitScript((repo) => localStorage.setItem("pinrail.quickAdd.repo", repo), other);
  const repository = page
    .getByRole("dialog", { name: "Add a work item" })
    .or(page.getByTestId("item-quick-box"))
    .getByRole("button", { name: "Repository" });

  // the item open in the inbox's side panel
  await page.goto(`/#/?open=item:${item.key}`);
  await expect(page.getByTestId("item-panel")).toContainText("Theme loader");
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await expect(repository).toHaveText(shown);
  await page.keyboard.press("Escape");

  // and beside the work items of all repositories
  await page.goto(`/#/items?open=${item.key}`);
  await expect(page.getByTestId("item-panel")).toContainText("Theme loader");
  await page.locator(".work-items input[type=search]").fill(run);
  // another repository's row has the focus
  await page.getByTestId("item-row").filter({ hasText: elsewhere }).hover();
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await expect(repository).toHaveText(shown);
});

test("from a session or a review, the dialog starts on its repository", async ({ page, request }) => {
  const repo = fresh("session-repo");
  const session = `s-qd-${Date.now()}`;
  const started = await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Load the themes", kind: "start", origin: { repo } },
  });
  expect(started.status(), await started.text()).toBe(200);
  await page.goto(`/#/sessions/claude-code/${session}`);
  // the thread's own, which names its repository: the sidebar lists the
  // session's status before the thread has loaded
  await expect(page.getByTestId("thread").getByText("Load the themes").first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await expect(field(page)).toBeFocused();
  await expect(dialog(page).getByRole("button", { name: "Repository" })).toHaveText(repo);
  await field(page).press("Escape");

  const other = fresh("review-repo");
  const sent = await request.post(`${core}/api/v1/reviews`, {
    data: {
      plugin: "list",
      title: "Theme loader",
      origin: { repo: other },
      requested_by: "claude-code",
      payload: { groups: [{ title: "g", items: [{ id: 1, title: "x" }] }] },
    },
  });
  expect(sent.status(), await sent.text()).toBe(201);
  const id = ((await sent.json()) as { id: string }).id;
  await page.goto(`/#/reviews/${id}`);
  await expect(page.getByTestId("review-strip")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await expect(dialog(page).getByRole("button", { name: "Repository" })).toHaveText(other);
  await field(page).press("Escape");
  await request.post(`${core}/api/v1/reviews/${id}/discard`, { data: { reason: "spec cleanup" } });
});

test("the app menu's Add Work Item opens the dialog while a plugin view has the focus", async ({ page, request }) => {
  const repo = fresh("menu-repo");
  const sent = await request.post(`${core}/api/v1/reviews`, {
    data: {
      plugin: "list",
      title: "Menu add",
      origin: { repo },
      requested_by: "claude-code",
      payload: { groups: [{ title: "g", items: [{ id: 1, title: "x" }] }] },
    },
  });
  expect(sent.status(), await sent.text()).toBe(201);
  const id = ((await sent.json()) as { id: string }).id;
  await page.goto(`/#/reviews/${id}`);
  const view = page.frameLocator("iframe").first();
  await view.locator("body").click();
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");

  // a key pressed in the frame never reaches the shell, so the menu's
  // accelerator sends the command, as the native menu does
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("pinrail:command", { detail: "add-item" })));
  await expect(field(page)).toBeFocused();
  await expect(dialog(page).getByRole("button", { name: "Repository" })).toHaveText(repo);
  await field(page).press("Escape");
  await request.post(`${core}/api/v1/reviews/${id}/discard`, { data: { reason: "spec cleanup" } });
});

test("the Enter that confirms an input method's text does not add the item", async ({ page, request }) => {
  const repo = fresh("ime");
  await add(request, repo, "Existing");
  await page.goto(`/#/?repo=${encodeURIComponent(repo)}`);
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await field(page).fill("にほんご");
  // as Chrome reports it, and as WebKit does
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    await field(page).evaluate(
      (el, init) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...init })),
      init,
    );
  }
  // until an add would have been sent, had the Enter started one
  await settled(page, (url) => url.pathname === "/api/v1/items");
  await expect(dialog(page)).toBeVisible();
  expect((await listed(request, repo)).map((i) => i.title)).toEqual(["Existing"]);

  // the next Enter, with the text confirmed, adds it
  await field(page).press("Enter");
  await expect
    .poll(async () => (await listed(request, repo)).map((i) => i.title).sort())
    .toEqual(["Existing", "にほんご"]);
});

test("the quick add takes a description, with files pasted into it", async ({ page, request }) => {
  const repo = fresh("described");
  await add(request, repo, "Existing");
  await page.goto(`/#/?repo=${encodeURIComponent(repo)}`);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await field(page).fill("Fix the login redirect");

  // Tab moves between the title and the description
  const body = dialog(page).getByRole("textbox", { name: "Description" });
  await page.keyboard.press("Tab");
  await expect(body).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.type("It loops after a timeout.");
  // Enter starts a new line in the description
  await page.keyboard.press("Enter");
  await page.keyboard.type("See the screenshot: ");
  await body.evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File(["png"], "redirect loop.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(body).toHaveValue(
    "It loops after a timeout.\nSee the screenshot: ![redirect-loop.png](attachment:redirect-loop.png)",
  );

  // ⌘Enter adds it from the description
  await body.press("ControlOrMeta+Enter");
  await expect(dialog(page)).toHaveCount(0);
  const [added] = (await listed(request, repo)).filter((i) => i.title === "Fix the login redirect");
  const stored = (await (await request.get(`${core}/api/v1/items/${added.key}`)).json()) as {
    body: string;
    files: { name: string }[];
  };
  expect(stored.body).toBe(
    "It loops after a timeout.\nSee the screenshot: ![redirect-loop.png](attachment:redirect-loop.png)",
  );
  expect(stored.files.map((f) => f.name)).toEqual(["redirect-loop.png"]);
});

test("⌘⇧Enter in the description adds the item and starts another", async ({ page, request }) => {
  const repo = fresh("more");
  await add(request, repo, "Existing");
  await page.goto(`/#/?repo=${encodeURIComponent(repo)}`);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await field(page).fill("First with a description");
  const body = dialog(page).getByRole("textbox", { name: "Description" });
  await body.fill("Some detail.");
  await body.press("ControlOrMeta+Shift+Enter");
  // the dialog stays, emptied, for the next one
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("");
  await expect(body).toHaveValue("");
  await expect
    .poll(async () => (await listed(request, repo)).map((i) => i.title))
    .toContain("First with a description");
});
