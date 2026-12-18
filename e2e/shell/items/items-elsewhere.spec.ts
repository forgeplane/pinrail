// Work items where other things name them: a review's chip in its header
// and its inbox row, a session thread's items, item keys in Markdown, a
// repository's key prefix on the Projects page, and the command palette.

import { expect, test, type APIRequestContext, type Page } from "../fixtures";
import { core, onReviewPages, openReviewsIn, settled, shellOrigin, sessionId } from "../helpers";

// a review opens on a page of its own, where its header is
onReviewPages();

let counter = 0;
const fresh = (name = "repo") => `ie-${Date.now()}-${++counter}/${name}`;

async function add(request: APIRequestContext, repo: string, title: string, extra: Record<string, unknown> = {}) {
  const response = await request.post(`${core}/api/v1/items`, {
    data: { repo, title, by: "claude-code", session: "s-else", ...extra },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { key: string; id: string };
}

async function review(request: APIRequestContext, repo: string, title: string, items?: string[]) {
  const response = await request.post(`${core}/api/v1/reviews`, {
    data: {
      plugin: "list",
      title,
      origin: { repo },
      requested_by: "claude-code",
      ...(items !== undefined ? { items } : {}),
      payload: { groups: [{ title: "g", items: [{ id: 1, title: "x" }] }] },
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { id: string };
}

const discard = (request: APIRequestContext, id: string) =>
  request.post(`${core}/api/v1/reviews/${id}/discard`, { data: { reason: "spec cleanup" } });

const panelKey = (page: Page) => page.getByTestId("item-panel").locator(".item-panel-key");

test("a review's chip in its inbox row and its header opens its item", async ({ page, request }) => {
  const repo = fresh("chips");
  const item = await add(request, repo, "Load themes");
  // a title of its own: the inbox lists other tests' reviews too
  const title = `Theme loader ${repo}`;
  const sent = await review(request, repo, title, [item.key]);
  await page.goto(`/#/?repo=${encodeURIComponent(repo)}`);
  const row = page.getByTestId("review-row").filter({ hasText: title });
  const chip = row.getByTestId("item-chip");
  await expect(chip).toContainText(`${item.key}Load themes`);
  // the chip opens the item, not the review
  await chip.click();
  await expect(page).toHaveURL(new RegExp(`#/items\\?open=${item.key}`));
  await expect(panelKey(page)).toHaveText(item.key);

  await page.goto(`/#/reviews/${sent.id}`);
  await page.getByTestId("review-strip").getByTestId("item-chip").click();
  await expect(panelKey(page)).toHaveText(item.key);
  await discard(request, sent.id);
});

test("a review of several items shows a chip for each, and past two a count", async ({ page, request }) => {
  const repo = fresh("several");
  const one = await add(request, repo, "One");
  const two = await add(request, repo, "Two");
  const three = await add(request, repo, "Three");
  const pair = await review(request, repo, "Pair", [one.key, two.key]);
  const trio = await review(request, repo, "Trio", [one.key, two.key, three.key]);
  await page.goto(`/#/?repo=${encodeURIComponent(repo)}`);
  const row = (title: string) => page.getByTestId("review-row").filter({ hasText: title });
  await expect(row("Pair").getByTestId("item-chip")).toHaveText([`${one.key}One`, `${two.key}Two`]);
  await expect(row("Trio").getByTestId("item-chip")).toHaveCount(2);
  const more = row("Trio").getByTestId("item-more");
  await expect(more).toHaveText("+1");
  await expect(more).toHaveAttribute("title", `${three.key} Three`);

  await page.goto(`/#/reviews/${trio.id}`);
  await expect(page.getByTestId("review-strip").getByTestId("item-chip")).toHaveCount(3);
  await discard(request, pair.id);
  await discard(request, trio.id);
});

test("an item's question opens in its session, and a review where reviews open", async ({ page, request }) => {
  const repo = fresh("asks");
  const item = await add(request, repo, "Load themes");
  const session = `s-asks-${Date.now()}`;
  const asked = await request.post(`${core}/api/v1/reviews`, {
    data: {
      kind: "question",
      title: "Watch the folder?",
      origin: { repo },
      requested_by: "claude-code",
      session,
      items: [item.key],
      payload: { questions: [{ id: "q1", question: "Watch the folder?", answer: "yes-no" }] },
    },
  });
  expect(asked.status(), await asked.text()).toBe(201);
  const sent = await review(request, repo, "Theme loader", [item.key]);
  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}&open=${item.key}`);
  const reviews = page.getByTestId("item-panel").getByRole("region", { name: "Reviews" });
  await reviews.getByRole("link", { name: /Watch the folder/ }).click();
  await expect(page).toHaveURL(
    new RegExp(`#/sessions/claude-code/${await sessionId(page.request, "claude-code", session)}`),
  );

  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}&open=${item.key}`);
  await reviews.getByRole("link", { name: /Theme loader/ }).click();
  await expect(page).toHaveURL(new RegExp(`#/reviews/${sent.id}`));
  await discard(request, sent.id);
  await discard(request, (await asked.json()).id);
});

test("a review is added to items from its header, and taken out of each", async ({ page, request }) => {
  const repo = fresh("link");
  const first = await add(request, repo, "First");
  const second = await add(request, repo, "Second");
  const sent = await review(request, repo, "Unfiled", []);
  await page.goto(`/#/reviews/${sent.id}`);
  const strip = page.getByTestId("review-strip");
  const chips = strip.getByTestId("item-chip");
  await expect(chips).toHaveCount(0);

  const addTo = strip.getByRole("button", { name: "Add to a work item", exact: true });
  await addTo.click();
  await page.getByRole("option", { name: `${first.key} First` }).click();
  await expect(chips).toHaveText([`${first.key}First`]);
  // an item it already belongs to is not offered again
  await addTo.click();
  await expect(page.getByRole("option", { name: `${first.key} First` })).toHaveCount(0);
  await page.getByRole("option", { name: `${second.key} Second` }).click();
  await expect(chips).toHaveText([`${first.key}First`, `${second.key}Second`]);
  const listed = (await (await request.get(`${core}/api/v1/items/${second.key}`)).json()) as {
    reviews: { id: string }[];
  };
  expect(listed.reviews.map((r) => r.id)).toEqual([sent.id]);

  await strip.getByRole("button", { name: `Remove from ${first.key}` }).click();
  await expect(chips).toHaveText([`${second.key}Second`]);
  const left = (await (await request.get(`${core}/api/v1/items/${first.key}`)).json()) as {
    reviews: unknown[];
    timeline: { kind?: string }[];
  };
  expect(left.reviews).toEqual([]);
  expect(left.timeline.at(-1)?.kind).toBe("review_removed");
  await strip.getByRole("button", { name: `Remove from ${second.key}` }).click();
  await expect(chips).toHaveCount(0);
  await discard(request, sent.id);
});

test("a session's review cards and questions show their items", async ({ page, request }) => {
  const repo = fresh("cards");
  const session = `s-cards-${Date.now()}`;
  const one = await add(request, repo, "One");
  const two = await add(request, repo, "Two");
  for (const key of [one.key, two.key])
    await request.patch(`${core}/api/v1/items/${key}`, { data: { by: "claude-code", session, claim: "claim" } });
  const sent = await request.post(`${core}/api/v1/reviews`, {
    data: {
      plugin: "list",
      title: "Loader",
      origin: { repo },
      requested_by: "claude-code",
      session,
      // the session holds both, so it names them
      items: [one.key, two.key],
      payload: { groups: [{ title: "g", items: [{ id: 1, title: "x" }] }] },
    },
  });
  expect(sent.status(), await sent.text()).toBe(201);
  const asked = await request.post(`${core}/api/v1/reviews`, {
    data: {
      kind: "question",
      title: "Watch the folder?",
      origin: { repo },
      requested_by: "claude-code",
      session,
      items: [two.key],
      payload: { questions: [{ id: "q1", question: "Watch the folder?", answer: "yes-no" }] },
    },
  });
  expect(asked.status(), await asked.text()).toBe(201);
  await page.goto(`/#/sessions/claude-code/${session}`);
  await expect(page.getByTestId("thread-review").getByTestId("item-chip")).toHaveText([
    `${one.key}One`,
    `${two.key}Two`,
  ]);
  await expect(page.getByTestId("question-set").getByTestId("item-chip")).toHaveText([`${two.key}Two`]);
  // a chip on a card opens the item, not the review
  await page.getByTestId("thread-review").getByTestId("item-chip").first().click();
  await expect(panelKey(page)).toHaveText(one.key);
  await discard(request, (await sent.json()).id);
  await discard(request, (await asked.json()).id);
});

test("a session's thread names the items it holds and worked on", async ({ page, request }) => {
  const repo = fresh("thread");
  const session = `s-thread-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Load the themes", kind: "start" },
  });
  const held = await add(request, repo, "Held", { session });
  const done = await add(request, repo, "Finished", { session });
  await add(request, repo, "Someone else's");
  await request.patch(`${core}/api/v1/items/${held.key}`, { data: { by: "claude-code", session, claim: "claim" } });
  await request.post(`${core}/api/v1/items/${done.key}/done`, { data: { by: "claude-code", session } });
  // reviews, and so items, open beside the thread
  await openReviewsIn(request, "panel");
  await page.goto(`/#/sessions/claude-code/${session}`);
  // the header names what it holds now
  await expect(page.getByTestId("thread-held-item")).toHaveText([`${held.key}Held`]);
  // its details list every item it worked on, the one in progress first
  const items = page.getByTestId("thread-work-items");
  await expect(items).toContainText("Work items · 2");
  await expect(items.getByTestId("thread-work-item")).toHaveText([
    new RegExp(`Held${held.key} · in progress`),
    new RegExp(`Finished${done.key} · done`),
  ]);
  // an item opens beside the thread, in place of its details, as a review does
  await items.getByTestId("thread-work-item").first().click();
  await expect(panelKey(page)).toHaveText(held.key);
  await expect(page).toHaveURL(
    new RegExp(`/sessions/claude-code/${await sessionId(page.request, "claude-code", session)}\\?item=${held.key}`),
  );
  await expect(items).toHaveCount(0);
  // and a key in the header, in place of the one shown
  await page.getByTestId("thread-held-item").getByRole("link", { name: held.key }).click();
  await expect(panelKey(page)).toHaveText(held.key);
  await page.getByTestId("item-panel").getByRole("button", { name: "Close" }).click();
  await expect(page.getByTestId("item-panel")).toHaveCount(0);
  await expect(items).toBeVisible();

  // with reviews opening on their own page, the item opens on the Work items page
  await openReviewsIn(request, "page");
  await page.reload();
  await items.getByTestId("thread-work-item").first().click();
  await expect(page).toHaveURL(new RegExp(`/items\\?open=${held.key}`));
  await expect(panelKey(page)).toHaveText(held.key);
});

test("an item's key in a comment, a note or a description links to it, an unknown prefix does not", async ({
  page,
  request,
}) => {
  const repo = fresh("keys");
  const target = await add(request, repo, "The target");
  const prefix = target.key.split("-")[0];
  const item = await add(request, repo, "Mentions", { body: `Depends on ${target.key}, unlike ZZZZ-1.` });
  await request.post(`${core}/api/v1/items/${item.key}/comments`, {
    data: { body: `Done after ${target.key}.`, by: "claude-code", session: "s-else" },
  });
  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}&open=${item.key}`);
  const panel = page.getByTestId("item-panel");
  const link = panel.locator(".item-md a.item-ref", { hasText: target.key });
  await expect(link.first()).toBeVisible();
  await expect(panel.locator('.item-md a[data-item="ZZZZ-1"]')).toHaveCount(0);
  await expect(panel.getByTestId("item-comment").locator(`a[data-item="${target.key}"]`)).toBeVisible();
  await link.first().click();
  await expect(panelKey(page)).toHaveText(target.key);

  // a status note links it too
  const session = `s-key-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: `Closed ${prefix}-${target.key.split("-")[1]} today.`, kind: "note" },
  });
  await page.goto(`/#/sessions/claude-code/${session}`);
  const inNote = page.getByTestId("note").locator(`a[data-item="${target.key}"]`);
  await expect(inNote).toBeVisible();
  // inline with the text around it
  await expect(inNote).toHaveCSS("display", "inline");
  await inNote.click();
  await expect(panelKey(page)).toHaveText(target.key);
});

test("a repository's key prefix is changed in Settings, and its old keys still open its items", async ({
  page,
  request,
}) => {
  const repo = fresh("prefix");
  const other = fresh("taken");
  const item = await add(request, repo, "Keyed");
  const taken = (await add(request, other, "Elsewhere")).key.split("-")[0];
  const old = item.key;
  // a prefix no other test has: Q, two letters from the time, and X
  const letter = (n: number) => String.fromCharCode(65 + (Math.floor(n) % 26));
  const wanted = `Q${letter(Date.now() / 1000)}${letter(Date.now() / 26000)}X`;
  await page.goto("/#/projects");
  const rowOf = page.getByTestId("project-repo").filter({ hasText: repo });
  await rowOf.hover();
  await rowOf.getByRole("button", { name: `${repo} actions` }).click();
  await page.getByRole("menuitem", { name: "Change key prefix…" }).click();
  // edited in the repository's row, starting from the prefix it has
  const field = page.getByRole("textbox", { name: `Key prefix of ${repo}` });
  await expect(field).toHaveValue(old.split("-")[0]);
  await expect(field).toBeFocused();
  const editor = page.locator(".prefix-edit");
  // a prefix another repository has is refused, with the reason
  await field.fill(taken);
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.locator(".notice")).toContainText(`another repository has or had the prefix ${taken}`);
  // letters only, in capitals, as typed
  await field.fill(`${wanted.toLowerCase()}1`);
  await expect(field).toHaveValue(wanted);
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toHaveCount(0);
  await expect(rowOf.locator(".project-prefix")).toHaveText(wanted);

  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}`);
  await expect(page.getByTestId("item-row")).toHaveAttribute("data-key", `${wanted}-1`);
  // the old key still finds it, and the panel moves to the new one
  await page.goto(`/#/items?repo=${encodeURIComponent(repo)}&open=${old}`);
  await expect(panelKey(page)).toHaveText(`${wanted}-1`);
  await expect(page).toHaveURL(new RegExp(`open=${wanted}-1`));
});

test("the command palette finds work items by key and title", async ({ page, request }) => {
  const repo = fresh("palette");
  const item = await add(request, repo, `Palette target ${Date.now()}`);
  await page.goto("/#/");
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "Search" });
  const field = palette.getByRole("combobox");
  for (const typed of [item.key, item.key.toLowerCase(), "Palette target"]) {
    await field.fill(typed);
    await expect(palette.getByText(/Palette target/).first()).toBeVisible();
  }
  await field.fill(item.key);
  await palette
    .getByText(/Palette target/)
    .first()
    .click();
  await expect(panelKey(page)).toHaveText(item.key);
});

test("an item on hold stays in its session's details and is found with ⌘K", async ({ page, request }) => {
  const repo = fresh("held");
  const session = `s-held-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Load the themes", kind: "start" },
  });
  const item = await add(request, repo, `Paused work ${Date.now()}`, { session });
  await request.patch(`${core}/api/v1/items/${item.key}`, { data: { by: "claude-code", session, claim: "claim" } });
  // the person puts it on hold in the app
  const held = await request.patch(`${core}/api/v1/items/${item.key}`, {
    data: { status: "on_hold" },
    headers: { origin: shellOrigin },
  });
  expect(held.status(), await held.text()).toBe(200);

  await page.goto(`/#/sessions/claude-code/${session}`);
  await expect(page.getByTestId("thread-work-item")).toHaveText([new RegExp(`${item.key} · on hold`)]);

  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "Search" });
  await palette.getByRole("combobox").fill(item.key);
  await expect(palette.getByText(/Paused work/).first()).toBeVisible();
});

test("E on an item beside a session edits the item, and leaves the session", async ({ page, request }) => {
  const repo = fresh("e-key");
  const session = `s-e-key-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Load the themes", kind: "start" },
  });
  const item = await add(request, repo, "Held", { session });
  await request.patch(`${core}/api/v1/items/${item.key}`, { data: { by: "claude-code", session, claim: "claim" } });
  await openReviewsIn(request, "panel");
  await page.goto(`/#/sessions/claude-code/${session}`);
  await page.getByTestId("thread-work-item").first().click();
  await expect(panelKey(page)).toHaveText(item.key);
  await panelKey(page).click();
  await page.keyboard.press("e");
  await expect(page.getByTestId("item-panel").getByRole("textbox", { name: "Description", exact: true })).toBeFocused();
  // until the archive would have been sent, had E sent it
  await settled(page, (url) => url.pathname.startsWith("/api/v1/sessions/"));
  const shown = await (await request.get(`${core}/api/v1/sessions/claude-code/${session}`)).json();
  expect(shown.session.archived_at).toBeNull();
});

test("a session's thread loads again only for changes to its own items", async ({ page, request }) => {
  const repo = fresh("reload");
  const session = `s-reload-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Load the themes", kind: "start" },
  });
  const own = await add(request, repo, "Its own", { session });
  // the app names the session by Pinrail's id
  const id = await sessionId(request, "claude-code", session);
  await page.goto(`/#/sessions/claude-code/${id}`);
  await expect(page.getByTestId("thread-work-item")).toHaveCount(1);
  // the thread loads again once the event stream connects, and for the
  // notices it catches up on: the count starts after
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await settled(page, (url) => url.pathname === `/api/v1/sessions/claude-code/${id}`);
  // a read of the thread, whole or in part
  let loads = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === `/api/v1/sessions/claude-code/${id}`) loads += 1;
  });

  // another session's items, changed
  const other = await add(request, repo, "Someone else's", { session: "s-other" });
  await request.patch(`${core}/api/v1/items/${other.key}`, {
    data: { by: "claude-code", session: "s-other", claim: "claim" },
  });
  // until a reload would have started, had a notice caused one
  await settled(page, (url) => url.pathname === `/api/v1/sessions/claude-code/${id}`);
  expect(loads).toBe(0);

  // its own item, changed by its agent
  await request.patch(`${core}/api/v1/items/${own.key}`, { data: { by: "claude-code", session, claim: "claim" } });
  await expect(page.getByTestId("thread-work-item")).toHaveText([new RegExp(`${own.key} · in progress`)]);
  expect(loads).toBeGreaterThan(0);
});

test("a comment written before the app's event stream opens still shows in the thread", async ({ page, request }) => {
  const repo = fresh("early");
  const item = await add(request, repo, "Load themes");
  const session = `s-early-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Loading themes", kind: "start", origin: { repo } },
  });
  const comment = (body: string) =>
    request.post(`${core}/api/v1/items/${item.key}/comments`, { data: { body, by: "claude-code", session } });
  expect((await comment("Themes load from a folder.")).status()).toBe(201);

  // the event stream opens only once the comment below is written, as on a
  // slow computer where the thread loads first
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  await page.route(/\/api\/v1\/events/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/#/sessions/claude-code/${session}`);
  const cards = page.getByTestId("thread-comment");
  await expect(cards).toHaveCount(1);
  expect((await comment("Done: they reload when a file changes.")).status()).toBe(201);
  release();
  await expect(cards).toHaveCount(2);
});

test("a comment the session's agent writes on an item shows in its thread", async ({ page, request }) => {
  const repo = fresh("comment");
  const item = await add(request, repo, "Load themes");
  const session = `s-comment-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Loading themes", kind: "start", origin: { repo } },
  });
  const comment = (body: string) =>
    request.post(`${core}/api/v1/items/${item.key}/comments`, { data: { body, by: "claude-code", session } });
  expect((await comment("Themes load from `~/.pinrail/themes`.")).status()).toBe(201);
  // the person's comment is not the session's
  await request.post(`${core}/api/v1/items/${item.key}/comments`, {
    data: { body: "Prefer a watcher." },
    headers: { origin: "tauri://localhost" },
  });

  await page.goto(`/#/sessions/claude-code/${session}`);
  const cards = page.getByTestId("thread-comment");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("claude-code commented on");
  await expect(cards.first().locator("code")).toHaveText("~/.pinrail/themes");
  // one written while the thread is open shows at once
  await comment("Done: they reload when a file changes.");
  await expect(cards).toHaveCount(2);
  await expect(cards.last()).toContainText("they reload when a file changes");

  await cards.first().getByTestId("item-chip").click();
  await expect(panelKey(page)).toHaveText(item.key);
  await expect(page.getByTestId("item-panel").getByTestId("item-comment")).toHaveCount(3);
});

test("a session's thread shows a line for each change its agent made to a work item", async ({ page, request }) => {
  const repo = fresh("events");
  const session = `s-events-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Loading themes", kind: "start", origin: { repo } },
  });
  const item = await add(request, repo, "Load themes", { session });
  await request.patch(`${core}/api/v1/items/${item.key}`, { data: { by: "claude-code", session, claim: "claim" } });
  await page.goto(`/#/sessions/claude-code/${session}`);
  const lines = page.getByTestId("item-event");
  await expect(lines).toHaveText([/^Added.*Load themes/, /^Started working on.*Load themes/]);
  // each line's icon is centred on its text
  const offsets = await lines.evaluateAll((all) =>
    all.map((line) => {
      const icon = line.querySelector("svg.item-status")!.getBoundingClientRect();
      const text = line.querySelector(".thread-line-text")!.getBoundingClientRect();
      return Math.abs(icon.top + icon.height / 2 - (text.top + text.height / 2));
    }),
  );
  expect(Math.max(...offsets)).toBeLessThan(1);
  // one made while the thread is open shows at once
  await request.post(`${core}/api/v1/items/${item.key}/done`, { data: { by: "claude-code", session } });
  await expect(lines).toHaveCount(3);
  await expect(lines.last()).toContainText("Marked done");
  await lines.last().getByTestId("item-chip").click();
  await expect(panelKey(page)).toHaveText(item.key);
});

test("a line for several work items keeps its words and its time on one line each", async ({ page, request }) => {
  const repo = fresh("wrap");
  const session = `s-wrap-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Three at once", kind: "start", origin: { repo } },
  });
  const keys = [];
  for (const title of [
    "Show agent icons in the sidebar menu's Agent filter",
    "Show state marks in the sidebar menu's Status filter",
    "Rename Show reviews and Archived in the sidebar's session menu",
  ])
    keys.push((await add(request, repo, title)).key);
  for (const key of keys)
    await request.patch(`${core}/api/v1/items/${key}`, { data: { by: "claude-code", session, claim: "claim" } });
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto(`/#/sessions/claude-code/${await sessionId(request, "claude-code", session)}`);
  const line = page.getByTestId("item-event").filter({ hasText: "Started working on" });
  await expect(line.getByTestId("item-chip")).toHaveCount(3);
  // how many lines a piece of its text takes
  const lines = (text: string) =>
    line.evaluate((el, text) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.includes(text)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      }
      return 0;
    }, text);
  expect(await lines("Started working on")).toBe(1);
  expect(await lines("ago")).toBe(1);
  // every chip is shown, wrapped under the words where they do not fit
  for (const chip of await line.getByTestId("item-chip").all()) await expect(chip).toBeVisible();
});

test("a session holding several items names them once, by their keys", async ({ page, request }) => {
  const repo = fresh("several");
  const session = `s-several-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Several at once", kind: "start" },
  });
  const keys: string[] = [];
  for (const title of ["First of them", "Second of them", "Third of them"]) {
    const item = await add(request, repo, title, { session });
    await request.patch(`${core}/api/v1/items/${item.key}`, { data: { by: "claude-code", session, claim: "claim" } });
    keys.push(item.key);
  }
  await page.goto(`/#/sessions/claude-code/${session}`);
  const held = page.getByTestId("thread-held-item");
  await expect(held).toHaveCount(1);
  // the first two keys, and how many more
  await expect(held).toHaveText(`${keys[0]}${keys[1]}+1`);
  // each title is on its key's tooltip, and the rest on the count's
  await expect(held.getByRole("link", { name: keys[0] })).toHaveAttribute("title", `${keys[0]} First of them`);
  await expect(held.getByText("+1")).toHaveAttribute("title", `${keys[2]} Third of them`);
});

test("a session's details show its first five items, and the rest on request", async ({ page, request }) => {
  const repo = fresh("five");
  const session = `s-five-${Date.now()}`;
  await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { text: "Plan the work", kind: "start" },
  });
  for (let n = 1; n <= 7; n++) await add(request, repo, `Step ${n}`, { session });
  await page.goto(`/#/sessions/claude-code/${session}`);
  const items = page.getByTestId("thread-work-items");
  await expect(items).toContainText("Work items · 7");
  await expect(items.getByTestId("thread-work-item")).toHaveCount(5);
  const more = items.getByRole("button", { name: "Show 2 more" });
  await more.click();
  await expect(items.getByTestId("thread-work-item")).toHaveCount(7);
  await items.getByRole("button", { name: "Show fewer" }).click();
  await expect(items.getByTestId("thread-work-item")).toHaveCount(5);
});
