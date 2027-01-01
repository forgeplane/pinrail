// The Work items page: rows, grouping, nested and flat, the filters, the
// quick add, the keys and live updates. Every test works in repositories of
// its own and opens the page filtered to them, since the worker's core is
// shared.

import { expect, test, type APIRequestContext, type JSHandle, type Locator, type Page } from "../fixtures";
import { core, pickIn, settingSaved, settingsDialog, settingsSection, settled, shellOrigin } from "../helpers";

let counter = 0;
/** A repository no other test uses. Its names sort in the order they are made. */
const fresh = (name = "repo") => `wi-${Date.now()}-${String(++counter).padStart(4, "0")}/${name}`;

/** Adds an item as an agent would, and returns it. */
async function add(
  request: APIRequestContext,
  repo: string,
  title: string,
  extra: Record<string, unknown> = {},
  by = "claude-code",
) {
  const response = await request.post(`${core}/api/v1/items`, {
    data: { repo, title, by, session: "s-shell", ...extra },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { key: string; id: string };
}

/** Changes an item as an agent would. */
async function edit(request: APIRequestContext, key: string, change: Record<string, unknown>, session = "s-shell") {
  const response = await request.patch(`${core}/api/v1/items/${key}`, {
    data: { by: "claude-code", session, ...change },
  });
  expect(response.status(), await response.text()).toBe(200);
}

const rows = (page: Page) => page.getByTestId("item-row");
const row = (page: Page, key: string) => page.locator(`[data-testid="item-row"][data-key="${key}"]`);
/** Starts dragging an item's row, as the browser's drag and drop does, and
 *  returns the transfer and a function that ends the drag. The drag ends on
 *  the row that was picked up, held on to: an item moved to another
 *  repository has a new key, and the page may show it in its new place
 *  before the drag ends. */
async function dragRow(page: Page, key: string) {
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  const picked = await row(page, key).elementHandle();
  await picked!.dispatchEvent("dragstart", { dataTransfer: transfer });
  return { transfer, end: () => picked!.dispatchEvent("dragend", { dataTransfer: transfer }) };
}
/** Drops what is dragged on a group's heading, once the page offers it as a
 *  target, which it does just after the drag starts. */
async function dropOnHeading(heading: Locator, transfer: JSHandle<DataTransfer>) {
  await expect(heading).toHaveClass(/is-drop-target/);
  await heading.dispatchEvent("drop", { dataTransfer: transfer });
}
/** The rows' keys, read once: compare them with expect.poll, since the list
 *  loads after the page and changes after each action. */
const keys = (page: Page) => rows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-key")));

/** Chooses `option` in a submenu of the Filter or the Display menu, which
 *  closes the menu. */
async function pick(page: Page, menu: "Filter" | "Display options", submenu: string, option: string) {
  await page.getByRole("button", { name: menu, exact: true }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${submenu}`) }).click();
  await page.getByRole("menuitemradio", { name: option, exact: true }).click();
  await page.getByRole("menu").first().waitFor({ state: "detached" });
}

/** The page, filtered to one repository, or to a project with `project:`. */
async function open(page: Page, scope: string, extra = "") {
  const param = scope.startsWith("project:") ? `project=${scope.slice(8)}` : `repo=${encodeURIComponent(scope)}`;
  await page.goto(`/#/items?${param}${extra}`);
  await expect(page.getByRole("heading", { name: "Work items", level: 1 })).toBeVisible();
}

// the layout and the nesting are settings the core keeps: each test leaves
// the defaults for the next
test.afterEach(async ({ request }) => {
  await request.patch(`${core}/api/v1/settings`, {
    data: {
      items: {
        layout: "project",
        nesting: "nested",
        ordering: "oldest",
        fold_closed: true,
        show_next: false,
        count_nested: false,
        search: "text",
      },
    },
  });
});

test("a row shows the status, key, title, what waits, what blocks it, its progress and who holds it", async ({
  page,
  request,
}) => {
  const repo = fresh("rows");
  const parent = await add(request, repo, "Custom themes");
  const part = await add(request, repo, "Theme file format", { parent: parent.key });
  // claimed before it waits for another: a blocked item cannot be claimed
  const held = await add(request, repo, "Load themes", { parent: parent.key });
  await edit(request, held.key, { claim: "claim" });
  await edit(request, held.key, { depends_on: [part.key] });
  await add(request, repo, "Theme picker");
  const reviewed = await add(request, repo, "Reviewed");
  const sent = await request.post(`${core}/api/v1/reviews`, {
    data: {
      plugin: "list",
      title: "Loader",
      origin: { repo },
      requested_by: "claude-code",
      items: [reviewed.key],
      payload: { groups: [{ title: "g", items: [{ id: 1, title: "x" }] }] },
    },
  });
  expect(sent.status()).toBe(201);
  await open(page, repo);
  await page.screenshot({ path: test.info().outputPath("rows.png") });

  const heldRow = row(page, held.key);
  await expect(heldRow).toContainText(held.key);
  await expect(heldRow).toContainText("Load themes");
  await expect(heldRow.getByTestId("item-blocked")).toHaveText(`blocked by ${part.key}`);
  await expect(heldRow.getByRole("img", { name: "In progress" })).toBeVisible();
  await expect(heldRow.locator(".item-claim .agent-icon")).toBeVisible();
  await expect(row(page, parent.key).locator(".item-progress")).toHaveText("0/2");
  await expect(row(page, reviewed.key).getByTestId("item-waiting")).toHaveText("waiting on you");
  await expect(row(page, part.key).getByRole("img", { name: "Open" })).toBeVisible();

  // a closed item is shown dimmed, with every status
  await edit(request, part.key, { status: "done" });
  await open(page, repo, "&status=all");
  await expect(row(page, part.key)).toHaveClass(/is-closed/);
  await expect(row(page, part.key).getByRole("img", { name: "Done" })).toBeVisible();
  await expect(row(page, parent.key).locator(".item-progress")).toHaveText("1/2");
  // the inbox is shared with the other tests
  await request.post(`${core}/api/v1/reviews/${((await sent.json()) as { id: string }).id}/discard`, {
    data: { reason: "spec cleanup" },
  });
});

test("sub-items are nested under their parent and fold with it, or flat, naming their parent", async ({
  page,
  request,
}) => {
  const repo = fresh("tree");
  const parent = await add(request, repo, "Release");
  const child = await add(request, repo, "Notes", { parent: parent.key });
  const grandchild = await add(request, repo, "Proofread", { parent: child.key });
  await open(page, repo);
  await expect.poll(() => keys(page)).toEqual([parent.key, child.key, grandchild.key]);
  // each level is indented further
  const indent = async (key: string) => row(page, key).evaluate((e) => parseFloat(getComputedStyle(e).paddingLeft));
  expect(await indent(child.key)).toBeGreaterThan(await indent(parent.key));
  expect(await indent(grandchild.key)).toBeGreaterThan(await indent(child.key));

  await page.getByRole("button", { name: `Hide the sub-items of ${parent.key}`, exact: true }).click();
  await expect.poll(() => keys(page)).toEqual([parent.key]);
  await page.getByRole("button", { name: `Show the sub-items of ${parent.key}`, exact: true }).click();
  await expect.poll(() => keys(page)).toEqual([parent.key, child.key, grandchild.key]);

  await pick(page, "Display options", "Sub-items", "Flat");
  await settingSaved(request, (s) => s.items.nesting, "flat");
  await expect(row(page, child.key).locator(".item-parent")).toHaveText(`in ${parent.key}`);
  expect(await indent(child.key)).toBe(await indent(parent.key));
  // the choice is kept
  await page.reload();
  await page.getByRole("button", { name: "Display options" }).click();
  await expect(page.getByRole("menuitem", { name: /^Sub-items/ })).toContainText("Flat");
  await page.keyboard.press("Escape");
  await expect(row(page, grandchild.key).locator(".item-parent")).toHaveText(`in ${child.key}`);
});

test("nested, a sub-item whose parent the filters hide names its parent", async ({ page, request }) => {
  const repo = fresh("orphan");
  const parent = await add(request, repo, "Parent");
  const child = await add(request, repo, "Child", { parent: parent.key });
  await edit(request, parent.key, { claim: "claim" });
  // open items only: the parent, in progress, is left out
  await open(page, repo, "&status=open");
  await expect.poll(() => keys(page)).toEqual([child.key]);
  await expect(row(page, child.key).locator(".item-parent")).toHaveText(`in ${parent.key}`);
});

test("a sub-item's parent shows beside its title, clear of its marks", async ({ page, request }) => {
  const repo = fresh("parentmarks");
  const parent = await add(request, repo, "Support more agents");
  const first = await add(request, repo, "Take hosted agents' status from OSC 7501");
  const child = await add(request, repo, "Add the OpenCode adapter", {
    parent: parent.key,
    depends_on: [first.key],
  });
  await edit(request, parent.key, { claim: "claim" });
  await edit(request, first.key, { claim: "claim" });
  // a narrow window, with the sidebar hidden
  await page.setViewportSize({ width: 560, height: 600 });
  await open(page, repo, "&status=open");
  await expect.poll(() => keys(page)).toEqual([child.key]);
  const shown = row(page, child.key);
  const [named, blocked] = [
    await shown.locator(".item-parent").boundingBox(),
    await shown.getByTestId("item-blocked").boundingBox(),
  ];
  expect(named!.x + named!.width).toBeLessThanOrEqual(blocked!.x);
  await expect(shown.locator(".item-parent")).toHaveText(`in ${parent.key}`);
});

test("the items are grouped by project, by repository or in one list, and the choice is kept", async ({
  page,
  request,
}) => {
  const api = fresh("api");
  const web = api.replace("/api", "/web");
  const created = await request.post(`${core}/api/v1/projects`, {
    data: { name: `Grouped ${Date.now()}`, repos: [api, web] },
  });
  const project = (await created.json()) as { id: string; name: string };
  const a = await add(request, api, "In the API");
  const w = await add(request, web, "In the site");
  await open(page, `project:${project.id}`);
  const headings = page.getByTestId("inbox-group-heading");
  await expect(headings).toHaveCount(1);
  await expect(headings).toContainText(project.name);
  // in a project of several repositories, each row names its repository
  await expect(row(page, a.key).locator(".item-repo")).toHaveText(api);

  await pick(page, "Display options", "Grouping", "Repository");
  await settingSaved(request, (s) => s.items.layout, "repository");
  await expect(headings).toHaveCount(2);
  await expect(row(page, a.key).locator(".item-repo")).toHaveCount(0);

  await pick(page, "Display options", "Grouping", "None");
  await settingSaved(request, (s) => s.items.layout, "list");
  await expect(headings).toHaveCount(0);
  await expect(row(page, w.key).locator(".item-repo")).toHaveText(web);
  await page.reload();
  await page.getByRole("button", { name: "Display options" }).click();
  await expect(page.getByRole("menuitem", { name: /^Grouping/ })).toContainText("None");
  await page.keyboard.press("Escape");
  await request.delete(`${core}/api/v1/projects/${project.id}`);
});

test("the filters narrow the items by status, author, what waits and words, and clear together", async ({
  page,
  request,
}) => {
  const repo = fresh("filters");
  const ready = await add(request, repo, "Ready theme work");
  const blocked = await add(request, repo, "Blocked", { depends_on: [ready.key] });
  const done = await add(request, repo, "Done already");
  await edit(request, done.key, { status: "done" });
  const mine = await add(request, repo, "By another agent", {}, "codex");
  // the person adds from the app's window
  const person = await request.post(`${core}/api/v1/items`, {
    data: { repo, title: "Mine, from the app" },
    headers: { origin: shellOrigin },
  });
  const personKey = ((await person.json()) as { key: string }).key;
  await open(page, repo);
  await expect.poll(() => keys(page)).toEqual([ready.key, blocked.key, mine.key, personKey]);

  // by default the list shows the items open or in progress, which it calls
  // open, and no chip says so: only the repository is a filter
  const chips = page.getByTestId("filter-chip");
  await expect(chips).toHaveCount(1);
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /^Status/ })).toContainText("Open");
  await page.keyboard.press("Escape");
  const choose = (label: string, option: string) => pick(page, "Filter", label, option);
  await choose("Status", "Ready");
  await expect(chips.filter({ hasText: "Status" })).toHaveText("Status: Ready");
  await expect.poll(() => keys(page)).toEqual([ready.key, mine.key, personKey]);
  await choose("Status", "Blocked");
  await expect.poll(() => keys(page)).toEqual([blocked.key]);
  await choose("Status", "Done");
  await expect.poll(() => keys(page)).toEqual([done.key]);
  await choose("Status", "Open");
  // back to the default, the status chip goes
  await expect(chips.filter({ hasText: "Status" })).toHaveCount(0);
  await choose("Created by", "You");
  await expect.poll(() => keys(page)).toEqual([personKey]);
  // a chip removes its filter
  await chips.filter({ hasText: "Created by" }).getByRole("button", { name: "Remove the Created by filter" }).click();
  await expect.poll(() => keys(page)).toEqual([ready.key, blocked.key, mine.key, personKey]);
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Waiting on you" }).click();
  await expect(page.getByText("No matching work items")).toBeVisible();
  await expect(chips).toHaveText(["Project or repository: " + repo, "Waiting on you"]);
  await page.getByRole("button", { name: "Clear filters" }).click();
  // clearing drops the repository too; the list holds others' items now
  await expect(page).not.toHaveURL(/repo=/);
  await open(page, repo);
  // `/` goes to the search, and every word must match
  await page.locator("body").click({ position: { x: 600, y: 5 } });
  await page.keyboard.press("/");
  await expect(page.getByLabel("Search work items")).toBeFocused();
  await page.keyboard.type("theme ready");
  await expect.poll(() => keys(page)).toEqual([ready.key]);
});

test("the search ranks the full text or looks in the titles only, and the choice is kept", async ({
  page,
  request,
}) => {
  const repo = fresh("search");
  const word = `zorbex${Date.now()}`;
  const titled = await add(request, repo, `Load the ${word} files`);
  const described = await add(request, repo, "Settings file", { body: `It names the ${word} folder.` });
  const commented = await add(request, repo, "Cache");
  const answer = await request.post(`${core}/api/v1/items/${commented.key}/comments`, {
    data: { body: `The ${word} cache is per process.`, by: "claude-code", session: "s-shell" },
  });
  expect(answer.status()).toBe(201);
  const closed = await add(request, repo, `Old ${word} loader`);
  await edit(request, closed.key, { status: "done" });
  await add(request, repo, "Unrelated");

  await open(page, repo);
  const mode = page.getByTestId("search-mode");
  await expect(mode).toHaveAttribute("aria-label", "Search in: Full text");
  await page.getByLabel("Search work items").fill(word);
  // the title's match first, the closed one under its own heading, and
  // where each matched under its title
  // the description's and the comment's matches count the same
  const ranked = async () => {
    const found = await keys(page);
    return [found[0], [...found.slice(1, 3)].sort(), ...found.slice(3)];
  };
  const expected = [titled.key, [described.key, commented.key].sort(), closed.key];
  await expect.poll(ranked).toEqual(expected);
  await expect(page.getByTestId("found-closed")).toHaveText("Closed 1");
  await expect(row(page, described.key).getByTestId("item-snippet")).toHaveText(
    `DescriptionIt names the ${word} folder.`,
  );
  await expect(row(page, described.key).locator("mark")).toHaveText(word);
  await expect(row(page, commented.key).getByTestId("item-snippet")).toContainText("Comment");
  await expect(row(page, titled.key).getByTestId("item-snippet")).toHaveCount(0);

  // the titles only, from the mode's menu, which goes back to the field
  await mode.click();
  await page.getByRole("menuitem", { name: /Titles/ }).click();
  await expect(page.getByLabel("Search work items")).toBeFocused();
  await expect.poll(() => keys(page)).toEqual([titled.key]);
  await settingSaved(request, (s) => s.items.search, "title");

  // kept through a reload, and ⌥T switches back
  await page.reload();
  await expect(mode).toHaveAttribute("aria-label", "Search in: Titles");
  await expect.poll(() => keys(page)).toEqual([titled.key]);
  await page.keyboard.press("Alt+KeyT");
  await expect(mode).toHaveAttribute("aria-label", "Search in: Full text");
  await expect.poll(ranked).toEqual(expected);
  await settingSaved(request, (s) => s.items.search, "text");
});

test("a pick in the Filter or Display menu closes the menu", async ({ page, request }) => {
  const repo = fresh("menus");
  await add(request, repo, "Some work");
  await open(page, repo);
  const menu = (name: string) => page.getByRole("menu", { name });

  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Status/ }).click();
  await page.getByRole("menuitemradio", { name: "On hold", exact: true }).click();
  await expect(menu("Filter work items")).toHaveCount(0);
  await expect(page.getByTestId("filter-chip").filter({ hasText: "Status" })).toHaveText("Status: On hold");

  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Waiting on you" }).click();
  await expect(menu("Filter work items")).toHaveCount(0);

  await page.getByRole("button", { name: "Display options", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Grouping/ }).click();
  await page.getByRole("menuitemradio", { name: "None", exact: true }).click();
  await expect(menu("Display options")).toHaveCount(0);
});

test("the quick add opens with C, adds with Enter, keeps going with ⌘Enter, and cancels with Esc", async ({
  page,
  request,
}) => {
  const repo = fresh("quick");
  const other = repo.replace("/quick", "/other");
  const parent = await add(request, repo, "Parent");
  await add(request, other, "Elsewhere");
  await open(page, repo);
  await row(page, parent.key).hover();
  await page.keyboard.press("c");
  const box = page.getByTestId("item-quick-box");
  const field = box.getByLabel("What needs to be done?");
  await expect(field).toBeFocused();
  // the box's accent border frames the field, which has no border of its own
  const border = (el: typeof field) =>
    el.evaluate((e) => {
      const style = getComputedStyle(e);
      return { width: style.borderTopWidth, color: style.borderTopColor };
    });
  const accent = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--accent)";
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  await expect.poll(() => border(box)).toEqual({ width: "1px", color: accent });
  expect((await border(field)).width).toBe("0px");
  // the keys it takes, each key or combination in a cap of its own
  const hints = box.locator(".key-hint");
  await expect(hints).toHaveText([
    "EnterAdd and open",
    /\+EnterAdd more$/,
    "TabDescription",
    /\+TabRepository$/,
    "EscCancel",
  ]);
  await expect(hints.locator(".key-cap")).toHaveCount(5);
  // it starts in the repository the list is filtered to
  await expect(box.getByRole("button", { name: "Repository", exact: true })).toContainText(repo);
  // an empty title adds nothing
  await page.keyboard.press("Enter");
  await expect(box).toBeVisible();
  await field.fill("Write the notes");
  await page.keyboard.press("Enter");
  await expect(box).toHaveCount(0);
  const added = rows(page).filter({ hasText: "Write the notes" });
  await expect(added).toHaveClass(/is-open/);
  await expect(page).toHaveURL(/open=/);

  // ⌘Enter keeps the field open for the next one
  await page.getByTestId("item-quick-add").click();
  await field.fill("First of two");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();
  await field.fill("Second of two");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(rows(page).filter({ hasText: "of two" })).toHaveCount(2);

  // ⇧Tab changes the repository, Esc closes
  await page.keyboard.press("Shift+Tab");
  await expect(box.getByRole("button", { name: "Repository", exact: true })).not.toContainText(repo);
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);

  // a parent chosen in the box is the new item's parent
  await page.keyboard.press("c");
  await box.getByRole("button", { name: "Parent", exact: true }).click();
  await page.getByRole("option", { name: `${parent.key} Parent` }).click();
  await field.fill("Part of it");
  await page.keyboard.press("Enter");
  await expect(rows(page).filter({ hasText: "Part of it" })).toBeVisible();
  const items = (await (await request.get(`${core}/api/v1/items?repo=${encodeURIComponent(repo)}&q=Part`)).json()) as {
    items: { parent: string; created_by: string }[];
  };
  expect(items.items[0].parent).toBe(parent.key);
  expect(items.items[0].created_by).toBe("person");
});

test("J and K move, and S, D and X claim, close and cancel the focused item, but not while typing", async ({
  page,
  request,
}) => {
  const repo = fresh("keys");
  const first = await add(request, repo, "First");
  const second = await add(request, repo, "Second");
  await open(page, repo);
  await rows(page).first().hover();
  await expect(row(page, first.key)).toHaveClass(/is-focused/);
  await page.keyboard.press("j");
  await expect(row(page, second.key)).toHaveClass(/is-focused/);
  await page.keyboard.press("k");
  await expect(row(page, first.key)).toHaveClass(/is-focused/);

  await page.keyboard.press("s");
  await expect(row(page, first.key).getByRole("img", { name: "In progress" })).toBeVisible();
  await page.keyboard.press("s");
  await expect(row(page, first.key).getByRole("img", { name: "Open" })).toBeVisible();
  await page.keyboard.press("d");
  // done items leave the list of those not closed
  await expect(row(page, first.key)).toHaveCount(0);
  await expect(row(page, second.key)).toHaveClass(/is-focused/);
  await page.keyboard.press("x");
  await expect(row(page, second.key)).toHaveCount(0);
  await open(page, repo, "&status=all");
  await expect(row(page, first.key).getByRole("img", { name: "Done" })).toBeVisible();
  await expect(row(page, second.key).getByRole("img", { name: "Cancelled" })).toBeVisible();

  // typing in the search moves nothing
  await page.getByLabel("Search work items").fill("ds");
  await expect(row(page, first.key)).toHaveCount(0);
  await page.getByLabel("Search work items").fill("");
  // a click outside the field leaves it
  await page.getByRole("heading", { name: "Work items", level: 1 }).click();
  await expect(page.getByLabel("Search work items")).not.toBeFocused();
  await expect(row(page, first.key).getByRole("img", { name: "Done" })).toBeVisible();
});

test("an item an agent adds or changes shows without a reload", async ({ page, request }) => {
  const repo = fresh("live");
  await open(page, repo);
  await expect(page.getByText("No matching work items")).toBeVisible();
  const added = await add(request, repo, "From an agent");
  await expect(row(page, added.key)).toBeVisible();
  await edit(request, added.key, { claim: "claim" });
  await expect(row(page, added.key).getByRole("img", { name: "In progress" })).toBeVisible();
  await request.delete(`${core}/api/v1/items/${added.key}`, { headers: { origin: shellOrigin } });
  await expect(row(page, added.key)).toHaveCount(0);
});

test("the page shows its own changes without waiting for their event", async ({ page, request }) => {
  const repo = fresh("quiet");
  const item = await add(request, repo, "Quiet");
  // a window whose event stream carries nothing
  await page.route("**/api/v1/events*", (route) => route.abort());
  await open(page, repo);
  await row(page, item.key).hover();
  await page.keyboard.press("s");
  await expect(row(page, item.key).getByRole("img", { name: "In progress" })).toBeVisible();
  await page.keyboard.press("c");
  await page.getByLabel("What needs to be done?").fill("Added quietly");
  await page.keyboard.press("Enter");
  await expect(rows(page).filter({ hasText: "Added quietly" })).toBeVisible();
});

test("the sidebar counts the items the page lists when it opens, as they change", async ({ page, request }) => {
  const notClosed = async () =>
    ((await (await request.get(`${core}/api/v1/items`)).json()) as { items: unknown[] }).items.length;
  const before = await notClosed();
  await page.goto("/#/");
  const count = page.getByTestId("items-count");
  const shown = async () => Number((await count.count()) ? await count.textContent() : 0);
  await expect.poll(shown).toBe(before);
  const repo = fresh("count");
  const item = await add(request, repo, "Counted");
  await expect.poll(shown).toBe(before + 1);
  // in progress is still not closed, and is counted on its own too
  const working = page.getByTestId("items-in-progress");
  const inProgress = async () => Number((await working.count()) ? await working.textContent() : 0);
  const workingBefore = await inProgress();
  await edit(request, item.key, { claim: "claim" });
  await expect.poll(inProgress).toBe(workingBefore + 1);
  expect(await shown()).toBe(before + 1);
  await edit(request, item.key, { status: "done" });
  await expect.poll(shown).toBe(before);
  await expect.poll(inProgress).toBe(workingBefore);
  // and the page, opened from it, lists as many
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: /Work items/ })
    .click();
  await expect(page.getByRole("heading", { name: "Work items", level: 1 })).toBeVisible();
  await expect(page.locator(".page-head .inbox-total")).toHaveText(String(await shown()));
});

test("with no items, the page says how to add one", async ({ page }) => {
  // the worker's core has other tests' items: this window is answered with none
  await page.route("**/api/v1/items*", (route) => route.fulfill({ json: { items: [] } }));
  await page.goto("/#/items");
  await expect(page.getByText("No work items yet")).toBeVisible();
  await expect(page.getByText("pinrail items add")).toBeVisible();
});

test("a filter that keeps nothing says so", async ({ page }) => {
  await open(page, fresh("empty"));
  await expect(page.getByText("No matching work items")).toBeVisible();
  await expect(page.getByText("Try a different search or clear the filters.")).toBeVisible();
});

test("what is typed as soon as the quick add opens is kept", async ({ page, request }) => {
  const repo = fresh("fast");
  const parent = await add(request, repo, "Parent");
  const part = await add(request, repo, "Part", { parent: parent.key });
  await add(request, repo, "Next", { parent: parent.key, depends_on: [part.key] });
  await edit(request, part.key, { claim: "claim" });
  const theme = (await (await request.get(`${core}/api/v1/settings`)).json()).appearance.theme;
  // C while the app re-renders for a change of theme and of nesting, then
  // typing at once: opening the field must not clear what is typed. Before
  // the fix, one round in three lost it.
  const fold = page.getByRole("button", { name: `Hide the sub-items of ${parent.key}`, exact: true });
  for (let round = 1; round <= 4; round++) {
    const shade = round % 2 ? "light" : "dark";
    await request.patch(`${core}/api/v1/settings`, { data: { appearance: { theme: shade } } });
    await open(page, repo);
    await expect(rows(page).first()).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", shade);
    await request.patch(`${core}/api/v1/settings`, { data: { items: { nesting: "flat" } } });
    await expect(fold).toHaveCount(0);
    await request.patch(`${core}/api/v1/settings`, { data: { items: { nesting: "nested" } } });
    await page.keyboard.press("c");
    const field = page.getByLabel("What needs to be done?");
    await field.fill(`Round ${round}`);
    // once the list is nested again behind the field
    await expect(fold).toHaveCount(1);
    expect(await field.inputValue(), `round ${round}`).toBe(`Round ${round}`);
    await page.keyboard.press("Escape");
  }
  await request.patch(`${core}/api/v1/settings`, { data: { appearance: { theme } } });
});

test("each choice of the status filter shows its status's icon, and its chip the chosen one's", async ({ page }) => {
  await open(page, fresh("icons"));
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Status/ }).click();
  const listbox = page.getByRole("menu", { name: "Status" });
  for (const [name, mark] of [
    ["Ready", ".item-status.is-open"],
    ["Blocked", ".item-status-blocked"],
    ["In progress", ".item-status.is-in_progress"],
    ["Not started", ".item-status.is-open"],
    ["Done", ".item-status.is-done"],
    ["Cancelled", ".item-status.is-cancelled"],
  ]) {
    // the icon says nothing the name does not: the option keeps its plain name
    const option = listbox.getByRole("menuitemradio", { name, exact: true });
    await expect(option.locator(`.menu-mark ${mark}`)).toBeVisible();
  }
  await listbox.getByRole("menuitemradio", { name: "Done", exact: true }).click();
  await expect(
    page.getByTestId("filter-chip").filter({ hasText: "Status" }).locator(".item-status.is-done"),
  ).toBeVisible();
});

test("an item dragged onto another becomes its sub-item, unless that closes a cycle", async ({ page, request }) => {
  const repo = fresh("drag");
  const parent = await add(request, repo, "Release");
  const child = await add(request, repo, "Notes");
  await open(page, repo);
  const drag = async (from: string, to: string, drop = true) => {
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await row(page, from).dispatchEvent("dragstart", { dataTransfer: transfer });
    await row(page, to).dispatchEvent("dragenter", { dataTransfer: transfer });
    await row(page, to).dispatchEvent("dragover", { dataTransfer: transfer });
    if (drop) await row(page, to).dispatchEvent("drop", { dataTransfer: transfer });
    await row(page, from).dispatchEvent("dragend", { dataTransfer: transfer });
  };
  // the row it would go under is marked while it is over it
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await row(page, child.key).dispatchEvent("dragstart", { dataTransfer: transfer });
  await row(page, parent.key).dispatchEvent("dragover", { dataTransfer: transfer });
  await expect(row(page, parent.key)).toHaveClass(/is-drop/);
  await row(page, child.key).dispatchEvent("dragend", { dataTransfer: transfer });
  await expect(row(page, parent.key)).not.toHaveClass(/is-drop/);

  await drag(child.key, parent.key);
  await expect(page.locator(".toast")).toContainText(`${child.key} is now part of ${parent.key}`);
  await expect(page.getByRole("button", { name: `Hide the sub-items of ${parent.key}`, exact: true })).toBeVisible();
  const item = (await (await request.get(`${core}/api/v1/items/${child.key}`)).json()) as { parent: string };
  expect(item.parent).toBe(parent.key);

  // the parent onto its own sub-item would make it wait for itself
  await drag(parent.key, child.key);
  await expect(page.locator(".toast").last()).toContainText(
    `this would make ${child.key} wait for itself: ${child.key} → ${parent.key} → ${child.key}`,
  );
  const unchanged = (await (await request.get(`${core}/api/v1/items/${parent.key}`)).json()) as { parent: unknown };
  expect(unchanged.parent).toBeNull();
});

test("a sub-item dragged to the top of the list leaves its parent", async ({ page, request }) => {
  const repo = fresh("unparent");
  const parent = await add(request, repo, "Release");
  const child = await add(request, repo, "Notes", { parent: parent.key });
  const alone = await add(request, repo, "Alone");
  await open(page, repo);
  const top = page.getByTestId("item-top-drop");
  // only a sub-item, while it is dragged, can go to the top level
  await expect(top).toHaveCount(0);
  let transfer = await page.evaluateHandle(() => new DataTransfer());
  await row(page, alone.key).dispatchEvent("dragstart", { dataTransfer: transfer });
  await expect(top).toHaveCount(0);
  await row(page, alone.key).dispatchEvent("dragend", { dataTransfer: transfer });

  transfer = await page.evaluateHandle(() => new DataTransfer());
  await row(page, child.key).dispatchEvent("dragstart", { dataTransfer: transfer });
  await expect(top).toHaveText("Drop here to move it to the top level");
  await top.dispatchEvent("dragover", { dataTransfer: transfer });
  await expect(top).toHaveClass(/is-drop/);
  await top.dispatchEvent("drop", { dataTransfer: transfer });
  await row(page, child.key).dispatchEvent("dragend", { dataTransfer: transfer });
  await expect(top).toHaveCount(0);
  await expect(page.locator(".toast")).toContainText(`${child.key} is no longer part of ${parent.key}`);
  const item = (await (await request.get(`${core}/api/v1/items/${child.key}`)).json()) as { parent: unknown };
  expect(item.parent).toBeNull();
  await expect(page.getByRole("button", { name: `Hide the sub-items of ${parent.key}`, exact: true })).toHaveCount(0);
});

test("a sub-item drags with the mouse, onto another item and to the top level", async ({ page, request }) => {
  const repo = fresh("mouse");
  const parent = await add(request, repo, "Release");
  const child = await add(request, repo, "Notes", { parent: parent.key });
  const other = await add(request, repo, "Other");
  await open(page, repo);
  /** Drags a row with the mouse, as a person does, and drops it on what `to` finds once the drag is on. */
  const drag = async (from: string, to: () => ReturnType<typeof row>) => {
    const start = (await row(page, from).boundingBox())!;
    await page.mouse.move(start.x + 40, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(start.x + 60, start.y + start.height / 2 + 10, { steps: 5 });
    const target = (await to().boundingBox())!;
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 });
    await page.mouse.up();
  };
  await drag(child.key, () => row(page, other.key));
  await expect(page.locator(".toast")).toContainText(`${child.key} is now part of ${other.key}`);
  // the list shows it under its new parent before it is dragged again
  await expect(page.getByRole("button", { name: `Hide the sub-items of ${other.key}`, exact: true })).toBeVisible();
  await drag(child.key, () => page.getByTestId("item-top-drop"));
  await expect(page.locator(".toast").last()).toContainText(`${child.key} is no longer part of ${other.key}`);
  const item = (await (await request.get(`${core}/api/v1/items/${child.key}`)).json()) as { parent: unknown };
  expect(item.parent).toBeNull();
});

test("cancelling an item with open sub-items asks first, and cancels them with it", async ({ page, request }) => {
  const repo = fresh("cancel");
  const parent = await add(request, repo, "Release");
  const open1 = await add(request, repo, "Notes", { parent: parent.key });
  const finished = await add(request, repo, "Changelog", { parent: parent.key });
  await edit(request, finished.key, { status: "done" });
  const alone = await add(request, repo, "Alone");
  await open(page, repo);

  // an item with no open sub-item is cancelled at once
  await row(page, alone.key).hover();
  await page.keyboard.press("x");
  await expect(row(page, alone.key)).toHaveCount(0);

  await row(page, parent.key).hover();
  await page.keyboard.press("x");
  const dialog = page.getByRole("dialog", { name: `Cancel ${parent.key}?` });
  await expect(dialog.getByTestId("cancel-item-subs")).toContainText("Its open sub-item is cancelled with it");
  await dialog.getByRole("button", { name: "Keep it" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, parent.key)).toBeVisible();

  await page.keyboard.press("x");
  await dialog.getByRole("button", { name: "Cancel both" }).click();
  await expect(row(page, parent.key)).toHaveCount(0);
  await expect(row(page, open1.key)).toHaveCount(0);
  const status = async (key: string) =>
    ((await (await request.get(`${core}/api/v1/items/${key}`)).json()) as { status: string }).status;
  expect(await status(open1.key)).toBe("cancelled");
  expect(await status(finished.key)).toBe("done");
});

test("the panel asks too before cancelling an item with open sub-items", async ({ page, request }) => {
  const repo = fresh("cancel-panel");
  const parent = await add(request, repo, "Release");
  const a = await add(request, repo, "Notes", { parent: parent.key });
  await add(request, repo, "Tag", { parent: parent.key });
  await open(page, repo, `&open=${parent.key}`);
  const panel = page.getByTestId("item-panel");
  await panel.getByRole("button", { name: "Status", exact: true }).click();
  await page.getByRole("option", { name: "Cancelled", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `Cancel ${parent.key}?` });
  await expect(dialog.getByTestId("cancel-item-subs")).toContainText("Its 2 open sub-items are cancelled with it");
  await dialog.getByRole("button", { name: "Cancel them all" }).click();
  await expect(panel.getByRole("button", { name: "Status", exact: true })).toHaveText("Cancelled");
  // a sub-item's timeline says what took it
  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}&status=all&open=${a.key}`);
  await expect(panel.getByTestId("item-event").last()).toContainText(`cancelled it with ${parent.key}`);
});

test("an item with an open sub-item cannot be marked done, and says which", async ({ page, request }) => {
  const repo = fresh("notdone");
  const parent = await add(request, repo, "Release");
  const child = await add(request, repo, "Notes", { parent: parent.key });
  await open(page, repo);
  await row(page, parent.key).hover();
  await expect(row(page, parent.key)).toHaveClass(/is-focused/);
  await page.keyboard.press("d");
  await expect(page.locator(".toast").last()).toContainText(
    `${parent.key} is not done: its sub-item ${child.key} is still open`,
  );
  await expect(row(page, parent.key).getByRole("img", { name: "Open" })).toBeVisible();
  // once its last sub-item is done, the parent is done with it
  await row(page, child.key).hover();
  await page.keyboard.press("d");
  await expect(row(page, child.key)).toHaveCount(0);
  await expect(row(page, parent.key)).toHaveCount(0);
});

test("the items are ordered as Display options says, sub-items under their parent too, and the choice is kept", async ({
  page,
  request,
}) => {
  const repo = fresh("order");
  const zulu = await add(request, repo, "Zulu");
  const alpha = await add(request, repo, "Alpha");
  const child2 = await add(request, repo, "Yankee", { parent: alpha.key });
  const child1 = await add(request, repo, "Bravo", { parent: alpha.key });
  await edit(request, zulu.key, { claim: "claim" });
  await open(page, repo);
  await expect.poll(() => keys(page)).toEqual([zulu.key, alpha.key, child2.key, child1.key]);

  await pick(page, "Display options", "Ordering", "Title");
  await settingSaved(request, (s) => s.items.ordering, "title");
  await expect.poll(() => keys(page)).toEqual([alpha.key, child1.key, child2.key, zulu.key]);
  await pick(page, "Display options", "Ordering", "Newest first");
  await expect.poll(() => keys(page)).toEqual([alpha.key, child1.key, child2.key, zulu.key]);
  await pick(page, "Display options", "Ordering", "Status");
  // in progress first
  await expect.poll(() => keys(page)).toEqual([zulu.key, alpha.key, child2.key, child1.key]);
  await page.reload();
  await page.getByRole("button", { name: "Display options" }).click();
  await expect(page.getByRole("menuitem", { name: /^Ordering/ })).toContainText("Status");
});

test("a submenu stays open while the pointer crosses another row on its way to it", async ({ page }) => {
  await page.goto("/#/items");
  await page.getByRole("button", { name: "Display options", exact: true }).click();
  const grouping = page.getByRole("menuitem", { name: /^Grouping/ });
  const ordering = page.getByRole("menuitem", { name: /^Ordering/ });
  await grouping.hover();
  const none = page.getByRole("menuitemradio", { name: "None", exact: true });
  await expect(none).toBeVisible();
  // from the right of the Grouping row to the submenu's last option, on
  // the left and below, the pointer crosses the Ordering row
  const [from, over, to] = [await grouping.boundingBox(), await ordering.boundingBox(), await none.boundingBox()];
  const start = { x: from!.x + from!.width - 8, y: from!.y + from!.height / 2 };
  const end = { x: to!.x + to!.width / 2, y: to!.y + to!.height / 2 };
  const crossesAt = start.x + ((over!.y + over!.height / 2 - start.y) / (end.y - start.y)) * (end.x - start.x);
  expect(crossesAt).toBeGreaterThan(over!.x);
  await page.mouse.move(start.x, start.y);
  // a slow move, on a clock the test advances: the pointer is over the
  // Ordering row for longer than a row waits for a pointer that rests on it
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  for (let step = 1; step <= 12; step++) {
    await page.mouse.move(start.x + ((end.x - start.x) * step) / 12, start.y + ((end.y - start.y) * step) / 12);
    await page.clock.runFor(100);
  }
  await page.clock.resume();
  await expect(none).toBeVisible();
  await none.click();
  await settingSaved(page.request, (s) => s.items.layout, "list");
  await page.keyboard.press("Escape");

  // a pointer that stops on the row it crossed opens that row's submenu
  await page.getByRole("button", { name: "Display options", exact: true }).click();
  await grouping.hover();
  await expect(none).toBeVisible();
  await ordering.hover();
  await expect(page.getByRole("menuitemradio", { name: "Newest first", exact: true })).toBeVisible();
});

test("an item dragged to another group's heading moves to its repository", async ({ page, request }) => {
  const api = fresh("api");
  const web = api.replace("/api", "/web");
  const created = await request.post(`${core}/api/v1/projects`, {
    data: { name: `Moves ${Date.now()}`, repos: [api, web] },
  });
  const project = (await created.json()) as { id: string };
  const moved = await add(request, api, "Moves to the site");
  await add(request, web, "Stays in the site");
  await request.patch(`${core}/api/v1/settings`, { data: { items: { layout: "repository" } } });
  await open(page, `project:${project.id}`);
  const heading = (repo: string) => page.getByTestId("inbox-group-heading").filter({ hasText: repo });
  const { transfer, end } = await dragRow(page, moved.key);
  // the other group's heading lights up, and its own does not
  await expect(heading(web)).toHaveClass(/is-drop-target/);
  await expect(heading(api)).not.toHaveClass(/is-drop-target/);
  await heading(web).dispatchEvent("dragover", { dataTransfer: transfer });
  await expect(heading(web)).toHaveClass(/is-drop/);
  await dropOnHeading(heading(web), transfer);
  await end();
  await expect(page.locator(".toast").last()).toContainText(`${moved.key} moved to ${web}`);
  const item = (await (await request.get(`${core}/api/v1/items/${moved.key}`)).json()) as { repo: string };
  expect(item.repo).toBe(web);
});

test("grouped by project, a drop asks which repository of a project with several", async ({ page, request }) => {
  const run = `${Date.now()}`;
  const one = fresh("one");
  const [api, web] = [fresh("api"), fresh("web")];
  const single = (await (
    await request.post(`${core}/api/v1/projects`, { data: { name: `Single ${run}`, repos: [one] } })
  ).json()) as { id: string };
  const several = (await (
    await request.post(`${core}/api/v1/projects`, { data: { name: `Several ${run}`, repos: [api, web] } })
  ).json()) as { id: string };
  const moved = await add(request, one, `Moves ${run}`);
  await add(request, one, `Stays in one ${run}`);
  await add(request, api, `Stays ${run}`);
  // the titles search keeps the groups that a full-text search sets aside
  await request.patch(`${core}/api/v1/settings`, { data: { items: { search: "title" } } });
  await page.goto(`/#/items`);
  await page.locator(".work-items input[type=search]").fill(run);
  const heading = (name: string) => page.getByTestId("inbox-group-heading").filter({ hasText: name });
  await expect(heading(`Several ${run}`)).toBeVisible();

  let drag = await dragRow(page, moved.key);
  // a person drops on a heading they can see
  await heading(`Several ${run}`).scrollIntoViewIfNeeded();
  await dropOnHeading(heading(`Several ${run}`), drag.transfer);
  await drag.end();
  const menu = page.getByRole("menu", { name: "Move to which repository?" });
  await expect(menu.getByRole("menuitem")).toHaveText([api, web]);
  await expect(menu).toBeInViewport({ ratio: 1 });
  await menu.getByRole("menuitem", { name: web }).click();
  await expect(page.locator(".toast").last()).toContainText(`${moved.key} moved to ${web}`);
  let item = (await (await request.get(`${core}/api/v1/items/${moved.key}`)).json()) as { repo: string; key: string };
  expect(item.repo).toBe(web);

  // a project with one repository takes it there at once
  drag = await dragRow(page, item.key);
  await dropOnHeading(heading(`Single ${run}`), drag.transfer);
  await drag.end();
  await expect(page.locator(".toast").last()).toContainText(`moved to ${one}`);
  // back in its first repository it has a new number; its key in the second still finds it
  item = (await (await request.get(`${core}/api/v1/items/${item.key}`)).json()) as { repo: string; key: string };
  expect(item.repo).toBe(one);
  expect(single.id).toBeTruthy();
  expect(several.id).toBeTruthy();
});

test("an item dropped on an item of another repository becomes its sub-item and keeps its repository", async ({
  page,
  request,
}) => {
  const api = fresh("api");
  const web = api.replace("/api", "/web");
  const created = await request.post(`${core}/api/v1/projects`, {
    data: { name: `Nests ${Date.now()}`, repos: [api, web] },
  });
  const project = (await created.json()) as { id: string };
  const moved = await add(request, api, "Nests in the site");
  const parent = await add(request, web, "The site's release");
  await open(page, `project:${project.id}`);
  const { transfer, end } = await dragRow(page, moved.key);
  await row(page, parent.key).dispatchEvent("drop", { dataTransfer: transfer });
  await end();
  await expect(page.locator(".toast").last()).toContainText(`${moved.key} is now part of ${parent.key}`);
  // the same key, in its own repository
  const item = (await (await request.get(`${core}/api/v1/items/${moved.key}`)).json()) as {
    key: string;
    repo: string;
    parent: string | null;
  };
  expect(item.key).toBe(moved.key);
  expect(item.repo).toBe(api);
  expect(item.parent).toBe(parent.key);
});

test("beside the side panel, the quick add keeps its title field wide and its controls inside it", async ({
  page,
  request,
}) => {
  const repo = fresh("forgeplane-pinrail-with-a-long-name");
  const item = await add(request, repo, "Load themes");
  await page.setViewportSize({ width: 1300, height: 700 });
  await open(page, repo, `&open=${item.key}`);
  await expect(page.getByTestId("item-panel")).toBeVisible();
  await page.getByTestId("item-quick-add").click();
  const box = page.getByTestId("item-quick-box");
  const field = box.getByRole("textbox", { name: "What needs to be done?" });
  await expect(field).toBeFocused();
  expect((await field.boundingBox())!.width).toBeGreaterThanOrEqual(200);
  const outer = (await box.boundingBox())!;
  for (const control of await box.getByRole("button").all()) {
    const at = (await control.boundingBox())!;
    expect(at.x).toBeGreaterThanOrEqual(outer.x);
    expect(at.x + at.width, await control.getAttribute("aria-label")).toBeLessThanOrEqual(outer.x + outer.width);
  }
  await page.screenshot({ path: test.info().outputPath("quick-add-beside-panel.png") });
});

test("a narrow quick add keeps Cancel on the title line whatever repository is chosen", async ({ page, request }) => {
  const stamp = Date.now();
  const short = `s${stamp % 1000}/a`;
  const long = `q${stamp}/a-repository-with-a-much-longer-name`;
  await add(request, short, "Short");
  await add(request, long, "Long");
  // a box wide enough for a short name's controls beside the field, but
  // not for a long one's
  await page.setViewportSize({ width: 820, height: 700 });
  await page.goto(`/#/items?repo=${encodeURIComponent(short)}`);
  await page.getByTestId("item-quick-add").click();
  const box = page.getByTestId("item-quick-box");
  const field = box.getByRole("textbox", { name: "What needs to be done?" });
  const cancel = box.getByRole("button", { name: "Cancel" });
  const besideTitle = async () => Math.abs((await cancel.boundingBox())!.y - (await field.boundingBox())!.y) < 10;
  // Cancel stays beside the title for a short name and a long one
  for (const repo of [short, long, short]) {
    await box.getByRole("button", { name: "Repository" }).click();
    await page.getByRole("option", { name: repo, exact: true }).click();
    await expect(box.getByRole("button", { name: "Repository" })).toContainText(repo.slice(0, 8));
    expect(await besideTitle(), repo).toBe(true);
  }
});

test("beside the side panel, the list keeps at least 560px", async ({ page, request }) => {
  const repo = fresh("wide");
  const item = await add(request, repo, "Load themes");
  // a panel dragged wide on another page
  await page.addInitScript(() => localStorage.setItem("pinrail.inbox.panel", "900"));
  await page.setViewportSize({ width: 1300, height: 700 });
  await open(page, repo, `&open=${item.key}`);
  await expect(page.getByTestId("work item-panel")).toBeVisible();
  const list = page.locator(".work-items-side");
  expect((await list.boundingBox())!.width).toBeGreaterThanOrEqual(560);

  // dragging the edge stops there too
  const edge = page.getByRole("separator", { name: "Resize the work item panel" });
  const at = (await edge.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(300, at.y + at.height / 2, { steps: 5 });
  await page.mouse.up();
  expect((await list.boundingBox())!.width).toBeGreaterThanOrEqual(560);
});

test("H puts the focused item on hold and takes it off, and the status filter has On hold", async ({
  page,
  request,
}) => {
  const repo = fresh("hold");
  const first = await add(request, repo, "First");
  const second = await add(request, repo, "Second");
  await open(page, repo, "&status=all");
  await row(page, first.key).hover();
  await page.keyboard.press("h");
  await expect(row(page, first.key).getByRole("img", { name: "On hold" })).toBeVisible();
  await expect
    .poll(
      async () =>
        ((await (await request.get(`${core}/api/v1/items/${first.key}`)).json()) as { status: string }).status,
    )
    .toBe("on_hold");

  // Open shows it with the others, and On hold shows it alone
  await open(page, repo);
  await expect(row(page, first.key).getByRole("img", { name: "On hold" })).toBeVisible();
  await expect(row(page, second.key)).toBeVisible();
  await open(page, repo, "&status=on_hold");
  await expect(rows(page)).toHaveCount(1);
  await row(page, first.key).hover();
  await page.keyboard.press("h");
  await expect(row(page, first.key)).toHaveCount(0);

  // the panel's status menu offers it too, and the activity says so
  await open(page, repo, `&open=${second.key}`);
  await page.getByTestId("item-panel").getByRole("button", { name: "Status", exact: true }).click();
  await page.getByRole("option", { name: "On hold", exact: true }).click();
  await expect(page.getByTestId("item-panel").getByTestId("item-event").last()).toContainText("put it on hold");
});

test("Q queues the focused item, its row shows its place, and ⇧↑ and ⇧↓ move it", async ({ page, request }) => {
  const repo = fresh("queue");
  const first = await add(request, repo, "First");
  const second = await add(request, repo, "Second");
  const third = await add(request, repo, "Third");
  // the queue is one for all repositories: start from an empty one
  const before = (await (await request.get(`${core}/api/v1/items?queued=true`)).json()) as {
    items: { key: string }[];
  };
  for (const i of before.items)
    await request.delete(`${core}/api/v1/items/${i.key}/queue`, { headers: { origin: shellOrigin } });
  // a review waits, so that the keys that go to waiting reviews would act
  const waiting = await request.post(`${core}/api/v1/reviews`, {
    data: {
      plugin: "list",
      title: "Waits while the queue is changed",
      origin: { repo },
      requested_by: "claude-code",
      payload: { groups: [{ title: "g", items: [{ id: 1, title: "x" }] }] },
    },
  });
  expect(waiting.status()).toBe(201);
  const review = ((await waiting.json()) as { id: string }).id;
  await open(page, repo);
  const place = (key: string) => row(page, key).getByTestId("item-queued");
  await expect(page.getByTestId("item-queued")).toHaveCount(0);

  await row(page, first.key).hover();
  await page.keyboard.press("q");
  await row(page, third.key).hover();
  await page.keyboard.press("q");
  await expect(place(first.key)).toHaveText("1");
  await expect(place(third.key)).toHaveText("2");
  await expect(place(second.key)).toHaveCount(0);
  // the rows keep their places in the list
  await expect.poll(() => keys(page)).toEqual([first.key, second.key, third.key]);

  // ⇧↑ and ⇧↓ move the focused item in the queue; ⌥↑ and ⌥↓ stay the
  // keys that go to the waiting reviews
  await page.keyboard.press("Shift+ArrowUp");
  await expect(place(third.key)).toHaveText("1");
  await expect(place(first.key)).toHaveText("2");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(place(third.key)).toHaveText("2");

  // Q again takes it out
  await row(page, first.key).hover();
  await page.keyboard.press("q");
  await expect(place(first.key)).toHaveCount(0);
  await expect(place(third.key)).toHaveText("1");

  // the panel's pill queues the open item and names its place
  await open(page, repo, `&open=${second.key}`);
  const pill = page.getByTestId("item-panel").getByRole("button", { name: /^Queue/ });
  await expect(pill).toHaveText("Queue");
  await pill.click();
  await expect(pill).toHaveText("Queued · 2nd");
  await expect(place(second.key)).toHaveText("2");
  await request.post(`${core}/api/v1/reviews/${review}/discard`, { data: { reason: "spec cleanup" } });
});

test("the list loads again for item changes, not for a session's statuses", async ({ page, request }) => {
  const repo = fresh("notices");
  const item = await add(request, repo, "Listed");
  await open(page, repo);
  await expect(row(page, item.key)).toBeVisible();
  // the list loads again once the event stream connects: the count starts after
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await settled(page, (url) => url.pathname === "/api/v1/items");
  let loads = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/v1/items") loads += 1;
  });
  for (const text of ["Reading", "Testing", "Writing"]) {
    await request.post(`${core}/api/v1/sessions/claude-code/s-notices/status`, { data: { text } });
  }
  // until a reload would have started, had a status caused one
  await settled(page, (url) => url.pathname === "/api/v1/items");
  expect(loads).toBe(0);

  await edit(request, item.key, { title: "Listed, renamed" });
  await expect(row(page, item.key)).toContainText("Listed, renamed");
  expect(loads).toBeGreaterThan(0);
});

test("H on an item with work in progress under it asks first", async ({ page, request }) => {
  const repo = fresh("hold-ask");
  const parent = await add(request, repo, "Release");
  const child = await add(request, repo, "Notes", { parent: parent.key });
  await edit(request, child.key, { claim: "claim" }, "s-holding");
  const status = async (key: string) =>
    ((await (await request.get(`${core}/api/v1/items/${key}`)).json()) as { status: string }).status;
  await open(page, repo);
  const dialog = page.getByRole("dialog", { name: `Put ${parent.key} on hold?` });

  await row(page, parent.key).hover();
  await page.keyboard.press("h");
  await expect(dialog).toContainText(`${child.key} Notes`);
  await expect(dialog).toContainText("claude-code is working on it");
  await dialog.getByRole("button", { name: "Keep working" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await status(parent.key)).toBe("open");

  // the panel's status menu asks too
  await open(page, repo, `&open=${parent.key}`);
  await page.getByTestId("item-panel").getByRole("button", { name: "Status", exact: true }).click();
  await page.getByRole("option", { name: "On hold", exact: true }).click();
  await expect(dialog).toContainText(`${child.key} Notes`);
  await dialog.getByRole("button", { name: "Put on hold" }).click();
  await expect.poll(() => status(parent.key)).toBe("on_hold");
  expect(await status(child.key)).toBe("open");
});

test("a row's fold button is not inside the row's button, and J focuses the row", async ({ page, request }) => {
  const repo = fresh("a11y");
  const parent = await add(request, repo, "Parent");
  await add(request, repo, "Child", { parent: parent.key });
  await open(page, repo);
  const fold = page.getByRole("button", { name: `Hide the sub-items of ${parent.key}` });
  await expect(fold).toBeVisible();
  expect(await fold.evaluate((el) => el.parentElement?.closest('[role="button"]') === null)).toBe(true);
  await page.locator("body").press("j");
  await expect(page.locator(".item-row.is-focused")).toBeFocused();
});

test("a parent shows the work under way under it and how much is closed", async ({ page, request }) => {
  const repo = fresh("under-way");
  const parent = await add(request, repo, "Release");
  const notes = await add(request, repo, "Notes", { parent: parent.key });
  const tag = await add(request, repo, "Tag", { parent: parent.key });
  await add(request, repo, "Announce", { parent: parent.key });
  await edit(request, notes.key, { claim: "claim" });
  await request.post(`${core}/api/v1/items/${tag.key}/done`, {
    data: { by: "claude-code", session: "s-shell", comment: "Tagged" },
  });
  await open(page, repo, "&nesting=flat");
  const parentRow = row(page, parent.key);
  await expect(parentRow.getByTestId("item-active")).toHaveText(/1 in progress/);
  await expect(parentRow.getByTestId("item-progress")).toHaveText("1/3");
  await expect(parentRow.locator(".progress-ring")).toBeVisible();
  await parentRow.click();
  await expect(page.getByTestId("item-sub-progress")).toHaveText("1 of 3 closed · 1 in progress");
});

test("a parent's progress counts every level of sub-items when Settings says so, and its panel shows both", async ({
  page,
  request,
}) => {
  const repo = fresh();
  const plan = await add(request, repo, "The plan");
  const step = await add(request, repo, "A step", { parent: plan.key });
  const first = await add(request, repo, "Its first task", { parent: step.key });
  await add(request, repo, "Its second task", { parent: step.key });
  await edit(request, first.key, { status: "done" });
  await open(page, repo);
  const planRow = row(page, plan.key);
  // its own sub-item, the step, is open
  await expect(planRow.getByTestId("item-progress")).toHaveText("0/1");
  await expect(planRow.getByTestId("item-progress")).toHaveAttribute("title", "0 of 1 sub-items closed");

  await page.keyboard.press("ControlOrMeta+,");
  await settingsSection(page, "Work items").click();
  const nested = settingsDialog(page).getByRole("switch", { name: "Count sub-items at every level" });
  await expect(nested).not.toBeChecked();
  await nested.click();
  await settingSaved(request, (s) => s.items.count_nested, true);
  await page.keyboard.press("Escape");
  // the step and its two tasks, one of them done
  await expect(planRow.getByTestId("item-progress")).toHaveText("1/3");
  await expect(planRow.getByTestId("item-progress")).toHaveAttribute(
    "title",
    "1 of 3 sub-items closed, at every level (0 of 1 directly)",
  );
  await planRow.click();
  await expect(page.getByTestId("item-sub-progress")).toHaveText("0 of 1 closed · 1 of 3 at every level");
});

test("Settings has a Work items page with the switch that closes parents", async ({ page, request }) => {
  await page.goto("/#/items");
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settingsDialog(page)).toBeVisible();
  await settingsSection(page, "Work items").click();
  const close = settingsDialog(page).getByRole("switch", { name: "Close a parent with its last sub-item" });
  await expect(close).toBeChecked();
  await close.click();
  await settingSaved(request, (s) => s.items.close_parents, false);
  await close.click();
  await settingSaved(request, (s) => s.items.close_parents, true);
});

test("J and K wrap around at the ends of the list", async ({ page, request }) => {
  const repo = fresh("wrap");
  const first = await add(request, repo, "First");
  const second = await add(request, repo, "Second");
  await open(page, repo);
  await expect(rows(page)).toHaveCount(2);
  const lit = page.locator(".item-row.is-focused");
  await expect(lit).toHaveAttribute("data-key", first.key);
  await page.locator("body").press("k");
  await expect(lit).toHaveAttribute("data-key", second.key);
  await page.locator("body").press("j");
  await expect(lit).toHaveAttribute("data-key", first.key);
});

test("with an item open in the panel, D acts on that item, even once it leaves the list", async ({ page, request }) => {
  const repo = fresh("panelkeys");
  const a = await add(request, repo, "Alpha");
  const b = await add(request, repo, "Bravo");
  const status = async (key: string) =>
    ((await (await request.get(`${core}/api/v1/items/${key}`)).json()) as { status: string }).status;
  await open(page, repo, `&open=${a.key}`);
  await expect(page.getByTestId("item-panel")).toContainText("Alpha");
  await page.locator("body").press("d");
  await expect.poll(() => status(a.key)).toBe("done");
  await expect(row(page, a.key)).toHaveCount(0);
  // the panel still shows Alpha: D again reopens it, and Bravo is left alone
  await page.locator("body").press("d");
  await expect.poll(() => status(a.key)).toBe("open");
  expect(await status(b.key)).toBe("open");
});

test("⌘⌫ deletes the open or the focused item, after asking, and leaves a text field alone", async ({
  page,
  request,
}) => {
  const repo = fresh("deletekey");
  const a = await add(request, repo, "Alpha");
  const b = await add(request, repo, "Bravo");
  await open(page, repo, `&open=${a.key}`);
  await expect(page.getByTestId("item-panel")).toContainText("Alpha");

  // in a text field, the key is the field's
  await page.getByLabel("Search work items").fill("Al");
  await page.getByLabel("Search work items").press("ControlOrMeta+Backspace");
  await expect(page.getByRole("dialog", { name: /^Delete / })).toHaveCount(0);
  await page.getByLabel("Search work items").fill("");
  // a click outside the field leaves it
  await page.getByRole("heading", { name: "Work items", level: 1 }).click();
  await expect(page.getByLabel("Search work items")).not.toBeFocused();

  // the item open in the panel
  await page.keyboard.press("ControlOrMeta+Backspace");
  const dialog = page.getByRole("dialog", { name: `Delete ${a.key}?` });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Delete item" }).click();
  await expect(row(page, a.key)).toHaveCount(0);
  await expect(page.getByTestId("item-panel")).toHaveCount(0);

  // the focused row
  await row(page, b.key).hover();
  await expect(row(page, b.key)).toHaveClass(/is-focused/);
  await page.keyboard.press("ControlOrMeta+Backspace");
  await page
    .getByRole("dialog", { name: `Delete ${b.key}?` })
    .getByRole("button", { name: "Delete item" })
    .click();
  await expect(row(page, b.key)).toHaveCount(0);
});

test("Esc leaves the search field with an item open, and the page's keys act again", async ({ page, request }) => {
  const repo = fresh("escsearch");
  const a = await add(request, repo, "Alpha");
  await add(request, repo, "Bravo");
  await open(page, repo, `&open=${a.key}`);
  await expect(page.getByTestId("item-panel")).toContainText("Alpha");
  const field = page.getByLabel("Search work items");
  await field.fill("Al");
  await field.press("Escape");
  await expect(field).not.toBeFocused();
  await expect(field).toHaveValue("Al");
  // and when it was emptied first
  await field.fill("");
  await field.press("Escape");
  await expect(field).not.toBeFocused();
  // the panel stays: the first Esc was the field's
  await expect(page.getByTestId("item-panel")).toContainText("Alpha");
  await page.keyboard.press("d");
  await expect
    .poll(async () => (await (await request.get(`${core}/api/v1/items/${a.key}`)).json()).status)
    .toBe("done");
});

test("a sub-item in another repository's group names its parent, though the parent is listed", async ({
  page,
  request,
}) => {
  const site = fresh("site");
  const plugins = site.replace("/site", "/plugins");
  // a word of their own, to find them on the first page of a long list
  const tag = `zebu${Date.now()}`;
  const parent = await add(request, site, `The release ${tag}`);
  const child = await add(request, plugins, `A plugin for it ${tag}`, { parent: parent.key });
  await request.patch(`${core}/api/v1/settings`, { data: { items: { layout: "repository" } } });
  await settingSaved(request, (s) => s.items.layout, "repository");
  await page.goto(`/#/items?q=${tag}`);
  // each in its own repository's group: the child cannot sit under the parent
  await expect(row(page, parent.key)).toBeVisible();
  await expect(row(page, child.key).locator(".item-parent")).toHaveText(`in ${parent.key}`);
});

/** Turns Closed sub-items on or off, in the Status submenu's section of its own. */
async function toggleClosedSubItems(page: Page) {
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Status/ }).click();
  const status = page.getByRole("menu", { name: "Status" });
  await expect(status.getByText("Also show")).toBeVisible();
  // every choice shows, with no scrollbar
  expect(await status.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
  await status.getByRole("menuitemcheckbox", { name: "Closed sub-items" }).click();
  await page.getByRole("menu").first().waitFor({ state: "detached" });
}

test("Closed sub-items shows an open parent's done and cancelled sub-items under it", async ({ page, request }) => {
  const repo = fresh("closed");
  const parent = await add(request, repo, "Release 2.0");
  const open = await add(request, repo, "Write the notes", { parent: parent.key });
  const done = await add(request, repo, "Tag the build", { parent: parent.key });
  const cancelled = await add(request, repo, "Drop the beta", { parent: parent.key });
  // closed under a closed sub-item: shown under it. Done, it closes
  // its parent too.
  const signed = await add(request, repo, "Sign the tag", { parent: done.key });
  await edit(request, signed.key, { status: "done" });
  expect((await (await request.get(`${core}/api/v1/items/${done.key}`)).json()).status).toBe("done");
  await edit(request, cancelled.key, { status: "cancelled", comment: "Not needed" });
  // closed, but its parent is closed too: it stays hidden
  const other = await add(request, repo, "Release 1.9");
  const old = await add(request, repo, "Old step", { parent: other.key });
  await edit(request, old.key, { status: "done" });
  await edit(request, other.key, { status: "done" });
  await request.patch(`${core}/api/v1/settings`, { data: { items: { nesting: "nested", ordering: "oldest" } } });

  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}`);
  await expect(rows(page)).toHaveCount(2);
  await toggleClosedSubItems(page);
  await expect(page).toHaveURL(/closed=1/);
  await expect(page.getByTestId("filter-chip")).toContainText(["Closed sub-items"]);
  // under the parent, after its open sub-item, dimmed
  await expect(rows(page).locator(".item-key")).toHaveText([parent.key, open.key, done.key, cancelled.key]);
  // done, the sub-item starts folded, and unfolds to its own closed sub-item
  await page.getByRole("button", { name: `Show the sub-items of ${done.key}` }).click();
  await expect(rows(page).locator(".item-key")).toHaveText([parent.key, open.key, done.key, signed.key, cancelled.key]);
  await expect(row(page, done.key)).toHaveClass(/is-closed/);
  await expect(row(page, old.key)).toHaveCount(0);

  await toggleClosedSubItems(page);
  await expect(rows(page)).toHaveCount(2);
});

test("the filters are kept when the person leaves the page and comes back", async ({ page, request }) => {
  const repo = fresh("kept");
  const done = await add(request, repo, "Finished thing");
  await add(request, repo, "Open thing");
  await edit(request, done.key, { status: "done" });
  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}`);
  await pickIn(page, "Filter", "Status", "Done");
  await expect(rows(page)).toHaveCount(1);
  const nav = page.getByRole("navigation", { name: "Main" });

  // through the sidebar
  await nav.getByRole("link", { name: /Inbox/ }).click();
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  await nav.getByRole("link", { name: /Work items/ }).click();
  await expect(page).toHaveURL(/status=done/);
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, done.key)).toBeVisible();

  // and with the page's shortcut
  await nav.getByRole("link", { name: /Sessions/ }).click();
  await expect(page.getByRole("heading", { name: "Sessions", level: 1 })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+2");
  await expect(page).toHaveURL(/status=done/);
  await expect(rows(page)).toHaveCount(1);
});

test("folded parents stay folded when the person leaves the page and comes back", async ({ page, request }) => {
  const repo = fresh("folds");
  const folded = await add(request, repo, "Folded parent");
  await add(request, repo, "Hidden child", { parent: folded.key });
  const open = await add(request, repo, "Open parent");
  await add(request, repo, "Shown child", { parent: open.key });
  const done = await add(request, repo, "Done parent");
  const doneChild = await add(request, repo, "Done child", { parent: done.key });
  await edit(request, doneChild.key, { status: "done" });
  await edit(request, done.key, { status: "done" });
  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}&status=all`);
  await expect(rows(page)).toHaveCount(5);

  // one folded, and a done one, which starts folded, unfolded
  await page.getByRole("button", { name: `Hide the sub-items of ${folded.key}`, exact: true }).click();
  await page.getByRole("button", { name: `Show the sub-items of ${done.key}`, exact: true }).click();
  const shown = ["Folded parent", "Open parent", "Shown child", "Done parent", "Done child"];
  const titles = () => rows(page).locator(".item-title-text").allTextContents();
  await expect.poll(titles).toEqual(shown);

  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: /Inbox/ }).click();
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  await nav.getByRole("link", { name: /Work items/ }).click();
  await expect.poll(titles).toEqual(shown);

  // and after the app starts again
  await page.reload();
  await expect.poll(titles).toEqual(shown);
});

test("the open item and the scroll position are kept when the person leaves the page and comes back", async ({
  page,
  request,
}) => {
  const repo = fresh("return");
  const added = [];
  for (let i = 1; i <= 40; i++) added.push(await add(request, repo, `Item number ${i}`));
  const item = added[30];
  const nav = page.getByRole("navigation", { name: "Main" });
  const scrollOf = (selector: string) =>
    page.evaluate((s) => document.querySelector<HTMLElement>(s)!.scrollTop, selector);
  await open(page, repo, "&layout=flat");
  await expect(rows(page)).toHaveCount(40);

  // without a panel, the page scrolls
  await row(page, item.key).scrollIntoViewIfNeeded();
  const pageTop = await scrollOf(".app-main");
  expect(pageTop).toBeGreaterThan(200);
  await nav.getByRole("link", { name: /Sessions/ }).click();
  await expect(page.getByRole("heading", { name: "Sessions", level: 1 })).toBeVisible();
  await nav.getByRole("link", { name: /Work items/ }).click();
  await expect(row(page, item.key)).toBeInViewport();
  await expect.poll(() => scrollOf(".app-main")).toBe(pageTop);

  // with a panel, the list beside it scrolls
  await row(page, item.key).click();
  const panel = page.getByTestId("work item-panel");
  await expect(panel).toBeVisible();
  const listTop = await scrollOf(".split-side");
  expect(listTop).toBeGreaterThan(200);
  const backAt = async () => {
    await expect(panel).toContainText(item.key);
    await expect(row(page, item.key)).toBeInViewport();
    await expect.poll(() => scrollOf(".split-side")).toBe(listTop);
  };

  // through the sidebar
  await nav.getByRole("link", { name: /Inbox/ }).click();
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  await nav.getByRole("link", { name: /Work items/ }).click();
  await backAt();

  // and with the history's Back
  await nav.getByRole("link", { name: /Sessions/ }).click();
  await expect(page.getByRole("heading", { name: "Sessions", level: 1 })).toBeVisible();
  await page.goBack();
  await backAt();
});

test("an item clicked low in a long list stays where it was as its panel opens", async ({ page, request }) => {
  const repo = fresh();
  const added = [];
  for (let i = 1; i <= 40; i++) added.push(await add(request, repo, `Item number ${i}`));
  await open(page, repo, "&layout=flat");
  await expect(rows(page)).toHaveCount(40);

  const target = row(page, added[30].key);
  await target.scrollIntoViewIfNeeded();
  const before = (await target.boundingBox())!;
  expect(before.y).toBeGreaterThan(200);

  await target.click();
  await expect(page.getByTestId("work item-panel")).toBeVisible();
  await expect(target).toBeInViewport();
  const after = (await target.boundingBox())!;
  expect(Math.abs(after.y - before.y)).toBeLessThan(40);
});

test("the open item stays where it was as its panel closes", async ({ page, request }) => {
  const repo = fresh();
  const added = [];
  for (let i = 1; i <= 40; i++) added.push(await add(request, repo, `Item number ${i}`));
  await open(page, repo, `&layout=flat&open=${added[30].key}`);
  const panel = page.getByTestId("work item-panel");
  await expect(panel).toBeVisible();

  const target = row(page, added[30].key);
  await target.scrollIntoViewIfNeeded();
  const before = (await target.boundingBox())!;
  expect(before.y).toBeGreaterThan(200);

  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(target).toBeInViewport();
  const after = (await target.boundingBox())!;
  expect(Math.abs(after.y - before.y)).toBeLessThan(40);
});

test("in a narrow window the repository gives way to the badges, and several blockers show as one", async ({
  page,
  request,
}) => {
  const repo = fresh("a-repository-with-a-long-name");
  const first = await add(request, repo, "Theme file format");
  const second = await add(request, repo, "Theme loader");
  const held = await add(request, repo, "Theme picker", { depends_on: [first.key, second.key] });
  await request.patch(`${core}/api/v1/settings`, { data: { items: { layout: "list" } } });
  await page.setViewportSize({ width: 640, height: 800 });
  await open(page, repo);

  const heldRow = row(page, held.key);
  await expect(heldRow).toBeVisible();
  const repoBox = (await heldRow.locator(".item-repo").boundingBox())!;
  const marks = (await heldRow.locator(".item-marks").boundingBox())!;
  expect(repoBox.x + repoBox.width).toBeLessThanOrEqual(marks.x);
  await expect(heldRow.locator(".item-title-text")).toHaveText("Theme picker");
  // the title is whole: only the repository is cut
  expect(await heldRow.locator(".item-title-text").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const badge = heldRow.getByTestId("item-blocked");
  await expect(badge).toHaveText(`blocked by ${first.key} +1`);
  await expect(badge).toHaveAttribute("title", `Blocked by ${first.key}, ${second.key}`);
});

test("a done parent starts folded, unfolds by hand, and stays open with the option off", async ({ page, request }) => {
  const repo = fresh("fold");
  const parent = await add(request, repo, "Ship the beta");
  const step = await add(request, repo, "Write the notes", { parent: parent.key });
  await edit(request, step.key, { status: "done" });
  await request.patch(`${core}/api/v1/settings`, { data: { items: { nesting: "nested" } } });

  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}&status=all`);
  await expect(row(page, parent.key)).toBeVisible();
  await expect(row(page, step.key)).toHaveCount(0);
  const toggle = page.getByRole("button", { name: `Show the sub-items of ${parent.key}` });
  await toggle.click();
  await expect(row(page, step.key)).toBeVisible();

  await page.keyboard.press("ControlOrMeta+,");
  await settingsSection(page, "Work items").click();
  const fold = settingsDialog(page).getByRole("switch", { name: "Fold done parents" });
  await expect(fold).toBeChecked();
  await fold.click();
  await settingSaved(request, (s) => s.items.fold_closed, false);
  await page.reload();
  await expect(row(page, step.key)).toBeVisible();
});

test("Fold all and Unfold all fold every parent at once", async ({ page, request }) => {
  const repo = fresh("fold-all");
  const first = await add(request, repo, "Ship the beta");
  const step = await add(request, repo, "Write the notes", { parent: first.key });
  const second = await add(request, repo, "Ship the release");
  const deeper = await add(request, repo, "Tag the build", { parent: second.key });
  const deepest = await add(request, repo, "Sign the tag", { parent: deeper.key });
  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}`);
  await expect(rows(page)).toHaveCount(5);

  await page.getByRole("button", { name: "Fold all" }).click();
  await expect(rows(page).locator(".item-key")).toHaveText([first.key, second.key]);
  // every parent folded: the button unfolds them, deeper ones too
  await page.getByRole("button", { name: "Unfold all" }).click();
  await expect(rows(page).locator(".item-key")).toHaveText([first.key, step.key, second.key, deeper.key, deepest.key]);

  // flat, there is nothing to fold
  await pickIn(page, "Display options", "Sub-items", "Flat");
  await expect(page.getByRole("button", { name: /^(Fold|Unfold) all$/ })).toHaveCount(0);
});

test("Show next item in Display options marks the item an agent takes next", async ({ page, request }) => {
  const repo = fresh("next");
  const oldest = await add(request, repo, "Oldest");
  const waits = await add(request, repo, "Waits for the loader");
  const loader = await add(request, repo, "Loader");
  await edit(request, waits.key, { depends_on: [loader.key] });
  await open(page, repo);
  await expect(row(page, loader.key)).toBeVisible();
  // hidden until it is turned on
  await expect(page.getByTestId("item-next")).toHaveCount(0);
  await page.getByRole("button", { name: "Display options" }).click();
  const toggle = page.getByRole("menuitemcheckbox", { name: "Show next item" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await settingSaved(request, (s) => s.items.show_next, true);

  // the loader unblocks another, so items next takes it first
  await expect(row(page, loader.key).getByTestId("item-next")).toHaveText("Next");
  await expect(page.getByTestId("item-next")).toHaveCount(1);

  // queued, the oldest goes first
  const queued = await request.put(`${core}/api/v1/items/${oldest.key}/queue`, {
    data: {},
    headers: { origin: shellOrigin },
  });
  expect(queued.status(), await queued.text()).toBe(200);
  await expect(row(page, oldest.key).getByTestId("item-next")).toBeVisible();
  await expect(page.getByTestId("item-next")).toHaveCount(1);
  // the queue is one for every test of the worker's core
  await request.delete(`${core}/api/v1/items/${oldest.key}/queue`, { headers: { origin: shellOrigin } });
});
