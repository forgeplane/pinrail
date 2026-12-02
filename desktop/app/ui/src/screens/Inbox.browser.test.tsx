// The inbox at component level, against the fake core: the notifications in
// their tabs and sections, the person marking them read, unread and done
// with the buttons and the keys, Mark all as read, and the filters.
import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useLocation } from "react-router";
import type { Notification, NotificationList, Review, ServerSettings } from "../api/types";
import { api, type NotificationQuery } from "../api/client";
import { core } from "../testing/core";
import { itemDetail } from "../testing/items";
import { cleanup, render } from "../testing/render";
import { useSettings } from "../state/settings";
import { Inbox } from "./Inbox";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const now = () => new Date().toISOString();

const base = (id: number, extra: Partial<Notification>): Notification => ({
  id,
  subject: { kind: "item", item: { id: `w_${id}`, key: `PIN-${id}`, title: `Item ${id}`, status: "open" } },
  repo: "acme/web",
  project: null,
  reason: "item_commented",
  waiting: false,
  actor: { kind: "agent", name: "claude-code", session: null },
  summary: null,
  unread: 1,
  read: false,
  done: false,
  muted: false,
  last_event: 10 + id,
  read_event: 0,
  updated_at: now(),
  ...extra,
});

const update = (id: number, title: string, extra: Partial<Notification> = {}) =>
  base(id, {
    subject: { kind: "item", item: { id: `w_${id}`, key: `PIN-${id}`, title, status: "open" } },
    ...extra,
  });

const waitingReview = (id: number, title: string) =>
  base(id, {
    reason: "review_requested",
    waiting: true,
    subject: {
      kind: "review",
      review: {
        id: `r_${id}`,
        title,
        kind: "review",
        plugin: "list",
        status: "pending",
        origin: { repo: "acme/web" },
        created_at: now(),
      } as unknown as Review,
    },
  });

const waitingAgent = (id: number) =>
  base(id, {
    reason: "permission_requested",
    waiting: true,
    summary: "cargo test",
    subject: {
      kind: "session",
      session: { agent: "claude-code", id: `ses_${id}`, title: "Migrate the billing tables" },
    } as unknown as Notification["subject"],
  });

const listOf = (rows: Notification[], up_to = 40): NotificationList => ({
  notifications: rows,
  total: rows.length,
  counts: { waiting: rows.filter((n) => n.waiting).length, unread: rows.filter((n) => !n.waiting && !n.read).length },
  up_to,
});

/** The inbox at `route`, the core answering each tab from `rows`. */
async function open(rows: Notification[], route = "/", width?: number, inbox = <Inbox />) {
  core.answer("listReviews", { reviews: [], total: 0 });
  core.answer("plugins", { plugins: [] });
  core.answer("notificationCounts", listOf(rows).counts);
  core.answer("notifications", (query: unknown) => {
    const tab = (query as NotificationQuery).tab;
    const kept = rows.filter((n) =>
      tab === "waiting" ? n.waiting : tab === "updates" ? !n.waiting : tab === "unread" ? !n.read : true,
    );
    // the core lists at most `limit` of them, and gives the whole total
    const limit = (query as NotificationQuery).limit;
    return { ...listOf(kept), notifications: limit ? kept.slice(0, limit) : kept, counts: listOf(rows).counts };
  });
  for (const write of [
    "setNotificationRead",
    "setNotificationDone",
    "readNotifications",
    "doneReadNotifications",
  ] as const) {
    core.answer(write, undefined);
  }
  // with a width, in the app's main area of that width
  await render(
    <>
      {width ? (
        <div className="app-main" style={{ width, height: 600 }}>
          {inbox}
        </div>
      ) : (
        inbox
      )}
      <Where />
    </>,
    { route },
  );
}

/** The inbox once the settings have loaded, as when the person comes back
 *  to it from another page. */
function InboxAfterSettings() {
  return useSettings().loaded ? <Inbox /> : null;
}

/** The address the inbox is at, for the test to read. */
function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + decodeURIComponent(search)}</output>;
}

const row = (title: string) => page.getByTestId("update-row").filter({ hasText: title });
const lastQuery = () => core.calls("notifications").at(-1)?.[0] as NotificationQuery;

describe("the inbox", () => {
  test("All shows what waits on the person first, and the updates below", async () => {
    await open([update(1, "Load themes"), waitingReview(2, "Rate limiter"), waitingAgent(3)]);
    const waiting = page.getByRole("region", { name: "Waiting on you" });
    await expect.element(waiting.getByTestId("review-row")).toMatchTextContent("Rate limiter");
    await expect.element(waiting.getByTestId("update-row")).toMatchTextContent("An agent waits for permission");
    await expect
      .element(page.getByRole("region", { name: "Updates" }).getByTestId("update-row"))
      .toMatchTextContent("claude-code commented");
    await expect.element(page.getByRole("tab", { name: /Waiting on you/ })).toMatchTextContent("2");
  });

  test("the update open in the side panel is marked as the current row", async () => {
    await open([update(1, "Load themes"), update(2, "Fix the login")], "/?open=item:PIN-1");
    await expect.element(row("Load themes")).toHaveClass(/is-open/);
    await expect.element(row("Load themes")).toHaveAttribute("aria-current", "true");
    await expect.element(row("Fix the login")).not.toHaveClass(/is-open/);
    // another one opened takes the mark
    await userEvent.click(row("Fix the login"));
    await expect.element(row("Fix the login")).toHaveClass(/is-open/);
    await expect.element(row("Load themes")).not.toHaveClass(/is-open/);
    await expect.element(row("Load themes")).not.toHaveAttribute("aria-current");
  });

  test("each row has its subject's icon, with what happened as a badge", async () => {
    const done = update(4, "Ship it", { reason: "item_closed" });
    (done.subject as { item: { status: string } }).item.status = "done";
    const cancelled = update(5, "Drop it", { reason: "item_closed" });
    (cancelled.subject as { item: { status: string } }).item.status = "cancelled";
    await open([
      update(1, "Load themes", { reason: "item_added" }),
      update(2, "Read themes", { reason: "item_claimed" }),
      update(3, "Save themes"),
      done,
      cancelled,
      waitingReview(6, "Rate limiter"),
      waitingAgent(7),
    ]);
    const shows = async (title: string, name: string) =>
      expect.element(row(title).getByRole("img", { name, exact: true }).first()).toBeVisible();
    await shows("Load themes", "Added");
    await shows("Read themes", "Claimed");
    await shows("Save themes", "Commented");
    await shows("Drop it", "Cancelled");
    await shows("Migrate the billing tables", "Waits for a permission");
    // a work item's status follows its title: the badge and the ring both say Done
    expect(row("Ship it").getByRole("img", { name: "Done", exact: true }).elements()).toHaveLength(2);
    // a waiting review says what happened, as an update does
    await expect
      .element(page.getByTestId("review-row").filter({ hasText: "Rate limiter" }))
      .toMatchTextContent(/requested a review|A review for you/);
  });

  test("a notification that waits offers no Mark as done", async () => {
    await open([waitingAgent(3)]);
    await expect.element(row("Migrate the billing tables")).toBeVisible();
    await expect.element(page.getByRole("button", { name: /Mark as read: / })).toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: /Mark as done/ })).not.toBeInTheDocument();
  });

  test("the buttons mark an update read, unread and done", async () => {
    await open([update(1, "Load themes"), update(4, "Docs", { read: true, unread: 0 })]);
    await page.getByRole("button", { name: "Mark as read: Load themes" }).click();
    expect(core.calls("setNotificationRead").at(-1)).toEqual([1, true]);
    await page.getByRole("button", { name: "Mark as unread: Docs" }).click();
    expect(core.calls("setNotificationRead").at(-1)).toEqual([4, false]);
    await page.getByRole("button", { name: "Mark as done: Load themes" }).click();
    expect(core.calls("setNotificationDone").at(-1)).toEqual([1, true]);
  });

  test("an update shown as done can be marked not done, with its button or E", async () => {
    await open([update(5, "Old news", { read: true, unread: 0, done: true })], "/?done=1");
    await page.getByRole("button", { name: "Mark as not done: Old news" }).click();
    expect(core.calls("setNotificationDone").at(-1)).toEqual([5, false]);
    await userEvent.keyboard("j");
    await userEvent.keyboard("e");
    expect(core.calls("setNotificationDone")).toEqual([
      [5, false],
      [5, false],
    ]);
  });

  test("Mark all as read covers what the tab and the filters list", async () => {
    await open([update(1, "Load themes"), update(2, "Docs")], "/?kind=item_commented,item_added");
    await page.getByRole("button", { name: "Mark all as read" }).click();
    const [filters, upTo] = core.calls("readNotifications").at(-1)!;
    expect(filters).toMatchObject({ tab: "all", kind: ["item_commented", "item_added"] });
    expect(upTo).toBe(40);
  });

  test("the Starred filter is the core's to apply, in the list and in Mark all as read", async () => {
    await open([update(1, "Load themes"), waitingReview(2, "Rate limiter")], "/?starred=1");
    await expect.poll(() => lastQuery()).toMatchObject({ starred: true });
    await page.getByRole("button", { name: "Mark all as read" }).click();
    const [filters] = core.calls("readNotifications").at(-1)!;
    expect(filters).toMatchObject({ starred: true });
  });

  test("U, E and Shift-U act on the focused notification", async () => {
    await open([update(1, "Load themes")]);
    await row("Load themes").hover();
    await expect.element(row("Load themes")).toHaveClass(/is-focused/);
    await userEvent.keyboard("u");
    expect(core.calls("setNotificationRead").at(-1)).toEqual([1, true]);
    await userEvent.keyboard("e");
    expect(core.calls("setNotificationDone").at(-1)).toEqual([1, true]);
    await userEvent.keyboard("{Shift>}U{/Shift}");
    expect(core.calls("readNotifications").at(-1)?.[1]).toBe(40);
  });

  test("see all opens the Waiting on you tab with the filters kept", async () => {
    const rows = Array.from({ length: 201 }, (_, i) => waitingReview(i + 1, `Review ${i + 1}`));
    await open(rows, "/?kind=review_requested&plugin=list&page=2");
    await page.getByTestId("inbox-waiting-more").click();
    await expect
      .element(page.getByTestId("where"))
      .toHaveTextContent("/?kind=review_requested&plugin=list&tab=waiting");
  });

  test("a page past the last one, as after its rows were marked done, moves to the last", async () => {
    await open([update(1, "Load themes")], "/?tab=updates&page=3");
    await expect.element(page.getByTestId("where")).toHaveTextContent("/?tab=updates");
    expect(lastQuery()).toMatchObject({ offset: 0 });
  });

  test("the tabs ask the core for their own list", async () => {
    await open([update(1, "Load themes"), waitingReview(2, "Rate limiter")]);
    await page.getByRole("tab", { name: /Unread/ }).click();
    await vi.waitFor(() => expect(lastQuery().tab).toBe("unread"));
    await page.getByRole("tab", { name: /Waiting on you/ }).click();
    await vi.waitFor(() => expect(lastQuery().tab).toBe("waiting"));
  });

  test("the Kind filter takes several values, and shows one chip that names them", async () => {
    await open([update(1, "Load themes")]);
    await page.getByRole("button", { name: "Filter" }).click();
    await page.getByRole("menuitem", { name: /Kind/ }).hover();
    await page.getByRole("menuitemcheckbox", { name: "Comments" }).click();
    // the menu stays open for the next choice
    await page.getByRole("menuitemcheckbox", { name: "New work items" }).click();
    await vi.waitFor(() => expect(lastQuery().kind).toEqual(["item_commented", "item_added"]));
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByTestId("filter-chip")).toMatchTextContent("Comments, New work items");
  });

  test("the address of the old New rounds tab opens the Kind filter on new rounds", async () => {
    await open([], "/?rounds=new");
    await expect.element(page.getByTestId("where")).toMatchTextContent("kind=new_round");
  });

  test("a row says what changed since the person looked, and has no arrow", async () => {
    const fresh = (extra: object) => ({
      sub_items: 0,
      sub_item: null,
      breakdown: false,
      comments: 0,
      authors: [],
      comment: null,
      changes: 0,
      latest: null,
      parent: null,
      turns: 0,
      reply: null,
      ...extra,
    });
    await open([
      update(1, "First series of shorts", {
        reason: "item_added",
        new: fresh({ latest: "sub_item", breakdown: true, sub_items: 10 }),
      }),
      update(2, "Make the inbox a notification center", {
        reason: "item_added",
        new: fresh({ latest: "sub_item", sub_items: 1, sub_item: { key: "PIN-708", title: "Show a new sub-item" } }),
      }),
      update(3, "Turn the inbox into a notification center", {
        new: fresh({ latest: "comment", comments: 3, authors: ["claude-code", "codex"], changes: 1 }),
      }),
      update(4, "Resume a stopped agent", {
        new: fresh({
          latest: "comment",
          comments: 1,
          authors: ["codex"],
          comment: "The flag differs.",
          parent: "PIN-301",
        }),
      }),
      {
        ...waitingAgent(5),
        waiting: false,
        reason: "agent_finished",
        summary: null,
        new: fresh({ turns: 3, reply: "Pushed the fix." }),
      },
    ]);
    await expect.element(row("First series")).toMatchTextContent("claude-code added this work item with 10 sub-items");
    await expect
      .element(row("Make the inbox"))
      .toMatchTextContent("claude-code added a sub-item·PIN-708 Show a new sub-item");
    await expect
      .element(row("Turn the inbox"))
      .toMatchTextContent("3 new comments·claude-code, codex·and 1 more change");
    await expect.element(row("Resume a stopped")).toMatchTextContent("codex commented·The flag differs.·Under PIN-301");
    await expect.element(row("Migrate the billing")).toMatchTextContent("The agent finished 3 turns·Pushed the fix.");
    await expect.element(page.getByRole("button", { name: /Show the new events/ })).not.toBeInTheDocument();
  });

  test("a work item's and a session's notification open beside the list", async () => {
    await open([update(1, "Load themes"), waitingAgent(3)]);
    await row("Load themes").click();
    await expect.element(page.getByTestId("where")).toHaveTextContent("/?open=item:PIN-1");
    await expect.element(page.getByRole("complementary", { name: "Work item" })).toBeInTheDocument();
    expect(core.calls("setNotificationRead").at(-1)).toEqual([1, true]);
    await row("Migrate the billing tables").click();
    await expect.element(page.getByTestId("where")).toHaveTextContent("/?open=session:claude-code/ses_3&view=terminal");
    await expect.element(page.getByRole("complementary", { name: "Session" })).toBeInTheDocument();
  });

  test("a session that waits on the person opens on its terminal", async () => {
    await open([update(1, "Load themes"), waitingAgent(3)]);
    await row("Migrate the billing tables").click();
    await expect.element(page.getByTestId("where")).toHaveTextContent("/?open=session:claude-code/ses_3&view=terminal");
    // the next subject opens in its own view
    await row("Load themes").click();
    await expect.element(page.getByTestId("where")).toHaveTextContent("/?open=item:PIN-1");
  });

  test("E marks the update done while its work item is open beside the list", async () => {
    core.answer("item", itemDetail({ title: "Load themes", number: 1 }));
    await open([update(1, "Load themes")]);
    await row("Load themes").click();
    await expect.element(page.getByTestId("item-panel")).toHaveAttribute("aria-label", "ACME-1 Load themes");
    await userEvent.keyboard("e");
    expect(core.calls("setNotificationDone").at(-1)).toEqual([1, true]);
    expect(page.getByRole("textbox", { name: "Description" }).elements()).toHaveLength(0);
  });

  test("a row has no mute button and M does nothing: the work item's panel mutes and unmutes", async () => {
    await open([update(1, "Load themes")]);
    await expect.element(page.getByRole("button", { name: "Mark as done: Load themes" })).toBeInTheDocument();
    expect(page.getByRole("button", { name: /^(Un)?[Mm]ute: / }).elements()).toHaveLength(0);
    await row("Load themes").hover();
    await userEvent.keyboard("m");
    expect(core.calls("setSubjectMuted")).toEqual([]);

    // its panel offers Unmute while it is muted
    core.answer("item", itemDetail({ title: "Load themes", number: 1 }));
    core.answer("notificationOf", { ...update(1, "Load themes"), muted: true, done: true });
    await row("Load themes").click();
    await page.getByRole("button", { name: "Unmute notifications" }).click();
    expect(core.calls("setSubjectMuted").at(-1)).toEqual([{ item: "ACME-1" }, false]);
  });
});

describe("read updates marked done on return", () => {
  /** The settings the core serves, with read updates marked done as `mode` says. */
  const settings = (mode: string) =>
    ({
      appearance: { theme: "system" },
      sidebar: { open: true },
      notifications: { enabled: true, paused_until: null, sound: true, muted_plugins: [] },
      shortcut: { global: "", global_opens: "oldest" },
      inbox: { open_in: "panel", done_read: mode },
      plugins: {},
      port: 4747,
    }) as unknown as ServerSettings;

  test("the inbox marks them done before it loads its list", async () => {
    core.answer("settings", settings("return"));
    await open([update(1, "Load themes")], "/", undefined, <InboxAfterSettings />);
    await expect.element(row("Load themes")).toBeVisible();
    expect(core.calls("doneReadNotifications")).toHaveLength(1);
    const [marked] = vi.mocked(api.doneReadNotifications).mock.invocationCallOrder;
    const [listed] = vi.mocked(api.notifications).mock.invocationCallOrder;
    expect(marked).toBeLessThan(listed);
  });

  test("the window showing again marks them done", async () => {
    core.answer("settings", settings("return"));
    await open([update(1, "Load themes")]);
    await expect.element(row("Load themes")).toBeVisible();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(core.calls("doneReadNotifications")).toHaveLength(2);
  });

  test("set to a day or a week, the inbox marks nothing done", async () => {
    core.answer("settings", settings("week"));
    await open([update(1, "Load themes")]);
    await expect.element(row("Load themes")).toBeVisible();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(core.calls("doneReadNotifications")).toHaveLength(0);
  });
});

describe("the inbox with the app's styles", () => {
  test.each([380, 640])("at %i px keeps the title, the controls and each tab on one line", async (width) => {
    await import("../theme.css");
    await page.viewport(900, 600);
    await open([update(1, "Load themes")], "/", width);
    const readAll = page.getByRole("button", { name: "Mark all as read" });
    await expect.element(readAll).toBeVisible();
    const controls = document.querySelector(".inbox-controls")!;
    const middle = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.top + box.height / 2;
    };
    const [search, ...buttons] = [controls.querySelector(".search-field")!, ...controls.querySelectorAll("button")];
    for (const button of buttons) {
      expect(Math.abs(middle(button) - middle(search))).toBeLessThanOrEqual(1);
      // its label on one line
      expect(button.getBoundingClientRect().height).toBeLessThanOrEqual(search.getBoundingClientRect().height);
    }
    expect(controls.getBoundingClientRect().right).toBeLessThanOrEqual(width);
    // beside the title
    expect(Math.abs(middle(document.querySelector(".page-head h1")!) - middle(search))).toBeLessThanOrEqual(4);
    const tabs = [...document.querySelectorAll(".list-tabs button")];
    for (const tab of tabs) expect(tab.getBoundingClientRect().height).toBe(tabs[0].getBoundingClientRect().height);
    expect(document.querySelector(".list-tabs")!.scrollWidth).toBeLessThanOrEqual(width - 48);
  });

  test.each([
    [650, "covers the list"],
    [1000, "sits beside the list"],
  ])("in a %i px main area, the side panel %s", async (width, how) => {
    await import("../theme.css");
    await page.viewport(1400, 700);
    await open([update(1, "Load themes")], "/", width);
    await row("Load themes").click();
    await expectPanel(width, how);
  });

  test("a side panel open as the inbox loads covers a list too narrow to sit beside it", async () => {
    await import("../theme.css");
    await page.viewport(1400, 700);
    await open([update(1, "Load themes")], "/?open=item:PIN-1", 650);
    await expectPanel(650, "covers the list");
  });

  test("the side panel keeps its width from a work item to a session", async () => {
    await import("../theme.css");
    await page.viewport(1400, 700);
    await open([update(1, "Load themes"), waitingAgent(3)], "/", 1100);
    await row("Load themes").click();
    const item = page.getByRole("complementary", { name: "Work item" });
    await expect.element(item).toBeVisible();
    const width = item.element().getBoundingClientRect().width;
    await row("Migrate the billing tables").click();
    const session = page.getByRole("complementary", { name: "Session" });
    await expect.element(session).toBeVisible();
    expect(session.element().getBoundingClientRect().width).toBe(width);
  });
});

async function expectPanel(width: number, how: string) {
  const panel = page.getByRole("complementary", { name: "Work item" });
  await expect.element(panel).toBeVisible();
  const list = document.querySelector(".inbox-side")!.getBoundingClientRect();
  const box = panel.element().getBoundingClientRect();
  if (how === "covers the list") {
    expect(box.left).toBe(list.left);
    expect(box.width).toBe(width);
  } else {
    expect(box.left).toBeGreaterThanOrEqual(list.left + 380);
  }
}
