import { expect, test, type APIRequestContext, type Locator, type Page, type Request } from "../fixtures";
import {
  clearInbox,
  core,
  createReview,
  decide,
  frames,
  settingSaved,
  settingsDialog,
  onReviewPages,
  settled,
} from "../helpers";

// a route handler may still be reading a response when the test ends, and
// closing the page disposes it: such a handler's error is not the test's
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

// these tests open a review from the inbox or the sidebar on a page of its own
onReviewPages();

const payload = {
  summary: "Two proposals.",
  groups: [
    {
      title: "lib/acme/tickets.ex",
      items: [
        { id: 1, severity: "major", title: "do_save dedups without reversing" },
        { id: 2, severity: "minor", title: "moduledoc typo" },
      ],
    },
  ],
};

/** A list review from `workflow`, in acme/api unless told otherwise. */
function review(request: APIRequestContext, title: string, workflow: string, repo: string | null = "acme/api") {
  return createReview(request, { title, origin: repo ? { repo, workflow } : { workflow }, payload });
}

/** Leaves both proposals undecided, which decides the review. */
const decideNothing = (request: APIRequestContext, id: string) =>
  decide(request, id, { decisions: [], undecided: [1, 2] });

/** A project's group in the sidebar: its name, its count, and what waits in it. */
const project = (page: Page, name: string) =>
  page
    .getByRole("region", { name: "Repositories" })
    .getByTestId("sidebar-group")
    .filter({ has: page.getByTestId("sidebar-group-name").getByText(name, { exact: true }) });

test("only the sessions scroll in the sidebar", async ({ page }) => {
  await clearInbox(page.request);
  for (const n of [1, 2, 3, 4, 5]) await review(page.request, `Sidebar: a long list ${n}`, `flow-${n}`);
  // the app's smallest window
  await page.setViewportSize({ width: 1000, height: 480 });
  await page.goto("/#/");
  const last = page.getByRole("region", { name: "Repositories" }).getByTestId("waiting-review").last();
  await expect(last).toBeAttached();
  const list = page.getByTestId("sidebar-scroll");
  expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);

  const settings = page.getByRole("button", { name: "Settings", exact: true });
  const feedback = page.getByRole("button", { name: "Send feedback" });
  await expect(settings).toBeInViewport({ ratio: 1 });
  await expect(feedback).toBeInViewport({ ratio: 1 });
  // the pages, the heading of the list and the settings
  const region = page.getByRole("region", { name: "Repositories" });
  const fixed = [
    page.getByRole("navigation", { name: "Main" }),
    region.getByRole("button", { name: "Sessions options" }),
    settings,
  ];
  const places = () => Promise.all(fixed.map((part) => part.boundingBox()));
  const before = await places();

  // outside what scrolls: inside, the heading would move as the scrolling
  // bounces at either end, which a headless browser does not do
  await expect(list.getByRole("button", { name: "Sessions options" })).toHaveCount(0);

  // the end of the list comes to rest above them
  await list.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await places()).toEqual(before);
  const row = (await last.boundingBox())!;
  expect(row.y + row.height).toBeLessThanOrEqual((await feedback.boundingBox())!.y);

  // a window too low for a list of its own scrolls the whole sidebar
  await page.setViewportSize({ width: 1100, height: 300 });
  await settings.scrollIntoViewIfNeeded();
  await expect(settings).toBeInViewport({ ratio: 1 });
});

test("the sidebar lists what waits under its project on every page, and ⌥↓ walks it", async ({ page }) => {
  await clearInbox(page.request);
  const first = await review(page.request, "Sidebar: the older one", "pr-review");
  const second = await review(page.request, "Sidebar: the newer one", "triage");

  const loose = await review(page.request, "Sidebar: no project", "cron", null);

  // on the history tab, not the waiting list: what waits is listed under
  // its project with the project's count, and a review that names no
  // project has a group of its own
  await page.goto("/#/?tab=history");
  const projects = page.getByRole("region", { name: "Repositories" });
  await expect(project(page, "acme/api")).toContainText("2");
  await expect(project(page, "No repository")).toContainText("1");
  await project(page, "No repository").getByRole("link", { name: "No repository" }).click();
  // the inbox takes it as its Project or repository filter
  await expect(page).toHaveURL(/scope=-/);
  await expect(page.getByTestId("review-row")).toHaveText([/Sidebar: no project/]);
  await expect(page.getByTestId("filter-chip")).toHaveText(["Project or repository: No repository"]);
  await decideNothing(page.request, loose.id);
  await expect(projects.getByTestId("waiting-review").filter({ hasText: "no project" })).toHaveCount(0);
  await page.goto("/#/?tab=history");
  const rows = projects.getByTestId("waiting-review");
  // newest first, as the inbox lists them
  await expect(rows).toHaveText([/the newer one/, /the older one/]);

  // a click opens the review and the row reads as current
  await rows.nth(0).click();
  await expect(page).toHaveURL(new RegExp(`/reviews/${second.id}$`));
  await expect(rows.nth(0)).toHaveAttribute("aria-current", "page");

  // ⌥↓ moves to the next waiting review, oldest first, wrapping; ⌥↑ goes
  // back. The keys are the shell's, so the view's frame must not hold the focus.
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page).toHaveURL(new RegExp(`/reviews/${first.id}$`));
  await page.getByTestId("top-bar").click();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(page).toHaveURL(new RegExp(`/reviews/${second.id}$`));

  // still there inside settings
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settingsDialog(page)).toBeVisible();
  await expect(projects).toBeVisible();
  await page.keyboard.press("Escape");

  // a decision takes its row away
  await decideNothing(page.request, second.id);
  await expect(rows).toHaveText([/the older one/]);
  await decideNothing(page.request, first.id);
  await expect(rows).toHaveCount(0);
});

test("a window too narrow for the sidebar gives its whole width to the page", async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 600 });
  await page.goto("/#/history");
  await expect(page.getByRole("complementary", { name: "Workspace" })).toBeHidden();
  const shell = await page.getByRole("main").boundingBox();
  expect(shell?.x).toBe(0);
  expect(shell?.width).toBe(740);
});

test("⌘B hides the sidebar and shows it again", async ({ page }) => {
  await page.goto("/#/history");
  const toggle = page.getByRole("button", { name: /^(Hide|Show) sidebar$/ });
  await expect(toggle).toHaveAttribute("aria-label", "Hide sidebar");

  await page.keyboard.press("ControlOrMeta+b");
  await expect(toggle).toHaveAttribute("aria-label", "Show sidebar");
  // each save reaches the core before the next step, the second one before
  // the next test reads it, or that test opens with the sidebar the first
  // press closed
  await settingSaved(page.request, (s) => s.sidebar.open, false);
  await page.keyboard.press("ControlOrMeta+b");
  await expect(toggle).toHaveAttribute("aria-label", "Hide sidebar");
  await settingSaved(page.request, (s) => s.sidebar.open, true);
});

test("two ⌘B presses before the app redraws hide the sidebar and show it again", async ({ page }) => {
  await page.goto("/#/history");
  const toggle = page.getByRole("button", { name: /^(Hide|Show) sidebar$/ });
  await expect(toggle).toHaveAttribute("aria-label", "Hide sidebar");
  // the saves the core has answered: the app sends the second one after
  // the answer to the first
  let answered = 0;
  page.on("response", (response) => {
    if (response.request().method() === "PATCH" && new URL(response.url()).pathname === "/api/v1/settings") answered++;
  });
  // both presses in one task, so the app cannot redraw between them, as
  // happens on a slow machine
  await page.evaluate(() => {
    const mac = /Mac/i.test(navigator.platform);
    for (let i = 0; i < 2; i++) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: mac, ctrlKey: !mac, bubbles: true }));
    }
  });
  // a test that ended between the two saves would leave the sidebar hidden
  // for the tests that follow
  await expect.poll(() => answered).toBe(2);
  await expect(toggle).toHaveAttribute("aria-label", "Hide sidebar");
  // and the core keeps it shown: the second change reached it last
  const saved = await (await page.request.get(`${core}/api/v1/settings`)).json();
  expect(saved.sidebar.open).toBe(true);
});

test("⌘B pressed as the settings arrive keeps them, and opens no setup", async ({ page }) => {
  // a returning person, with the sidebar shown
  await page.request.patch(`${core}/api/v1/settings`, {
    data: { sidebar: { open: true }, welcome: { seen: true }, whats_new: { seen: "999.0.0" } },
  });
  // press ⌘B once the first settings answer is read, before the app redraws,
  // as a slow machine can
  await page.addInitScript(() => {
    const text = Response.prototype.text;
    let pressed = false;
    Response.prototype.text = async function () {
      const body = await text.call(this);
      if (!pressed && new URL(this.url).pathname === "/api/v1/settings") {
        pressed = true;
        const mac = /Mac/i.test(navigator.platform);
        let chain = Promise.resolve();
        for (let i = 0; i < 20; i++) chain = chain.then(() => undefined);
        void chain.then(() =>
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: mac, ctrlKey: !mac, bubbles: true })),
        );
      }
      return body;
    };
  });
  await page.goto("/#/history");
  const toggle = page.getByRole("button", { name: /^(Hide|Show) sidebar$/ });
  await expect(toggle).toHaveAttribute("aria-label", "Show sidebar");
  await settled(page, (url) => url.pathname === "/api/v1/settings");
  await expect(page.getByRole("dialog", { name: "Set up Pinrail" })).toHaveCount(0);
  const saved = await (await page.request.get(`${core}/api/v1/settings`)).json();
  expect(saved.welcome.seen).toBe(true);
  expect(saved.whats_new.seen).toBe("999.0.0");
  expect(saved.sidebar.open).toBe(false);
  await page.request.patch(`${core}/api/v1/settings`, { data: { sidebar: { open: true } } });
});

test("a quick second ⌘B is not undone by the reload the first one caused", async ({ page }) => {
  await page.goto("/#/history");
  const toggle = page.getByRole("button", { name: /^(Hide|Show) sidebar$/ });
  await expect(toggle).toHaveAttribute("aria-label", "Hide sidebar");
  // a slow server: the settings the first change makes the app reload come
  // back after the second change
  await page.route(`${core}/api/v1/settings`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    await new Promise((r) => setTimeout(r, 800));
    await route.fulfill({ response });
  });

  // each reload's response; one still on its way when the page closes at
  // the end has none, and must not fail the test
  const reloads: Promise<unknown>[] = [];
  const reloaded = (r: Request) => {
    if (r.method() === "GET" && new URL(r.url()).pathname === "/api/v1/settings")
      reloads.push(r.response().catch(() => null));
  };
  page.on("request", reloaded);
  const reloading = page.waitForRequest(
    (r) => r.method() === "GET" && new URL(r.url()).pathname === "/api/v1/settings",
  );

  await page.keyboard.press("ControlOrMeta+b");
  await expect(toggle).toHaveAttribute("aria-label", "Show sidebar");
  // the second change once the first one's reload is on its way
  await reloading;
  await page.keyboard.press("ControlOrMeta+b");
  await expect(toggle).toHaveAttribute("aria-label", "Hide sidebar");
  // and it stays shown while every reload comes back
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    new MutationObserver((changes) => {
      for (const change of changes) {
        const label = (change.target as Element).getAttribute("aria-label");
        if (label?.endsWith(" sidebar")) seen.push(label);
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["aria-label"] });
  });
  await settled(page, (url) => url.pathname === "/api/v1/settings");
  page.off("request", reloaded);
  await Promise.all(reloads);
  await frames(page);
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
  await expect(toggle).toHaveAttribute("aria-label", "Hide sidebar");
  await page.unroute(`${core}/api/v1/settings`);
  await settingSaved(page.request, (s) => s.sidebar.open, true);
});

test("the app's own text cannot be selected, as in a desktop app, but fields and messages can", async ({ page }) => {
  // a review that waits on the person, for the Inbox's count, with a title
  // of its own: a retry submits it again while the first is pending
  const title = `Copy my title ${Date.now()}`;
  const review = await createReview(page.request, { title, payload });
  await page.goto("/");
  // read again until it holds: the count's badge is drawn anew as the counts
  // load, and a replaced element has no style
  const selectable = (locator: Locator) =>
    expect.poll(() =>
      locator
        .first()
        .evaluate((el) => getComputedStyle(el).webkitUserSelect || getComputedStyle(el).userSelect)
        .catch(() => ""),
    );
  await expect(page.getByTestId("inbox-count")).toBeVisible();
  await selectable(page.getByTestId("inbox-count")).toBe("none");
  await selectable(page.locator("h1")).toBe("none");
  await selectable(page.locator("input[type=search]")).toMatch(/^(text|auto)$/);

  // a review's title and id are there to be copied
  await page.goto(`/#/reviews/${review.id}`);
  await expect(page.getByTestId("review-title")).toHaveText(title);
  await selectable(page.getByTestId("review-title")).toMatch(/^(text|auto)$/);
  await selectable(page.getByTestId("review-id")).toMatch(/^(text|auto)$/);
});

test("the sidebar's edge draws one line, the handle's only while it is pointed at", async ({ page }) => {
  await page.goto("/#/");
  const sidebar = (await page.getByRole("complementary", { name: "Workspace" }).boundingBox())!;
  const handle = page.getByRole("separator", { name: "Resize the sidebar" });
  await expect(handle).toHaveCSS("background-image", "none");
  // centred on the sidebar's border, 1px wide
  const box = (await handle.boundingBox())!;
  expect(box.x + box.width / 2).toBe(sidebar.x + sidebar.width - 0.5);
  await handle.hover();
  await expect(handle).not.toHaveCSS("background-image", "none");
});

test("the sidebar's edge resizes it, within its bounds, and the width stays", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  await page.goto("/#/");
  await page.evaluate(() => localStorage.removeItem("pinrail.sidebar.width"));
  await page.reload();
  const sidebar = page.getByRole("complementary", { name: "Workspace" });
  const edge = page.getByRole("separator", { name: "Resize the sidebar" });
  const width = async () => Math.round((await sidebar.boundingBox())!.width);
  expect(await width()).toBe(220);

  const drag = async (x: number) => {
    const box = (await edge.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(x, box.y + 200, { steps: 5 });
    await page.mouse.up();
  };
  await drag(320);
  expect(await width()).toBe(320);
  // not narrower than its minimum, nor wider than its maximum
  await drag(50);
  expect(await width()).toBe(200);
  await drag(900);
  expect(await width()).toBe(420);

  // the arrow keys on the edge, and the width after a reload
  await edge.focus();
  await page.keyboard.press("ArrowLeft");
  expect(await width()).toBe(400);
  await page.reload();
  expect(await width()).toBe(400);
  // a double click puts it back
  await edge.dblclick();
  expect(await width()).toBe(220);
});
