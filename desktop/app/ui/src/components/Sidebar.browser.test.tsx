// The sidebar's main links at component level: which one marks the page
// that shows.
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { Notice } from "../api/types";
import { core } from "../testing/core";
import { session } from "../testing/items";
import { cleanup, render } from "../testing/render";
import { Toasts } from "./Toasts";
import { Sidebar, useSidebarWidth } from "./Sidebar";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

function Shown() {
  const width = useSidebarWidth();
  return (
    <Sidebar width={width} toggle={null} shown={null} onSearch={() => {}} onSettings={() => {}} onFeedback={() => {}} />
  );
}

// a link's name starts with its label, and goes on with its count or keys
const link = (label: string) =>
  page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: new RegExp(`^${label}\\b`) });

describe("the sidebar's links", () => {
  test("come in the order Inbox, New session, Work items, Sessions", async () => {
    await render(<Shown />, { route: "/" });
    const links = page.getByRole("navigation", { name: "Main" }).getByRole("link");
    await expect.element(link("Sessions")).toBeVisible();
    const labels = links.elements().map((a) => a.querySelector(".nav-label")?.textContent?.trim());
    expect(labels).toEqual(["Inbox", "New session", "Work items", "Sessions"]);
  });

  test("Sessions marks the Sessions page", async () => {
    await render(<Shown />, { route: "/sessions" });
    await expect.element(link("Sessions")).toHaveClass(/is-active/);
  });

  test("with a session open, Sessions is not marked: the session's own row is", async () => {
    await render(<Shown />, { route: "/sessions/claude-code/s-1" });
    await expect.element(link("Sessions")).toBeVisible();
    await expect.element(link("Sessions")).not.toHaveClass(/is-active/);
  });
});

describe("the inbox's counts", () => {
  test("the unread updates count rises with a notice and falls when one is marked read", async () => {
    core.answer("listReviews", { reviews: [], total: 0 });
    core.answer("plugins", { plugins: [] });
    core.answer("notificationCounts", { waiting: 0, unread: 2 });
    await render(<Shown />, { route: "/sessions" });
    const unread = page.getByTestId("inbox-unread");
    await expect.element(unread).toHaveTextContent("2");
    // nothing waits: the waiting count gives way to the unread one
    await expect.element(page.getByTestId("inbox-count")).not.toBeInTheDocument();

    core.notice({ event_id: 5, kind: "item_changed", counts: { waiting: 0, unread: 3 } } as unknown as Notice);
    await expect.element(unread).toHaveTextContent("3");
    // the core's notice after Mark as read
    core.notice({ event_id: 6, kind: "notification_changed", counts: { waiting: 0, unread: 2 } } as unknown as Notice);
    await expect.element(unread).toHaveTextContent("2");
    core.notice({ event_id: 7, kind: "notification_changed", counts: { waiting: 0, unread: 0 } } as unknown as Notice);
    await expect.element(unread).not.toBeInTheDocument();
  });
});

describe("the sidebar's sessions", () => {
  test("a session started from Pinrail shows as its run starts", async () => {
    core.answer("sessions", { sessions: [], total: 0 });
    await render(<Shown />, { route: "/sessions" });
    await expect.element(page.getByText("No sessions yet")).toBeVisible();
    core.answer("sessions", { sessions: [session({ id: "ses_1", title: "Fix the login" })], total: 1 });
    core.notice({ event_id: 5, kind: "run_started", run: { id: "run_1" } } as unknown as Notice);
    await expect.element(page.getByTestId("sidebar-session").filter({ hasText: "Fix the login" })).toBeVisible();
  });
});

describe("the work items' counts", () => {
  test("show how many are open and in progress, and are read again when an item changes", async () => {
    const counts = { open: 4, in_progress: 1 };
    core.answer("itemCounts", () => ({ ...counts }));
    await render(<Shown />, { route: "/sessions" });
    await expect.element(page.getByTestId("items-count")).toHaveTextContent("4");
    await expect.element(page.getByTestId("items-in-progress")).toHaveTextContent("1");

    counts.open = 5;
    counts.in_progress = 2;
    core.notice({
      event_id: 7,
      kind: "item_changed",
      item: { id: "w_1", key: "PIN-1", agent: null, session: null },
    } as unknown as Notice);
    await expect.element(page.getByTestId("items-count")).toHaveTextContent("5");
    await expect.element(page.getByTestId("items-in-progress")).toHaveTextContent("2");
    // the counts come from the core, not from the list of every item
    expect(core.calls("items")).toHaveLength(0);
  });
});

describe("the card of a renamed repository", () => {
  const renamed = {
    from: "deep",
    to: "me/blink",
    folder: "/Users/me/code/deep",
    items: 2,
    reviews: 1,
    sessions: 0,
    prefix: "DEE",
    new_prefix: null,
  };
  const listing = (offers: unknown[]) => ({ projects: [], loose: [], workspaces: [], renamed: offers });
  const card = page.getByRole("region", { name: "Renamed repository" });

  test("says what is under the old name, and moves it once the dialog confirms", async () => {
    core.answer("projects", listing([renamed]));
    core.answer("mergePreview", renamed);
    core.answer("mergeRepo", renamed);
    await render(
      <>
        <Shown />
        <Toasts />
      </>,
      { route: "/" },
    );
    await expect.element(card).toMatchTextContent(/deep is now me\/blink\. Move its 2 work items and 1 review\?/);
    await card.getByRole("button", { name: "Move…" }).click();
    const dialog = page.getByRole("dialog", { name: "Move deep to me/blink?" });
    await expect
      .element(dialog)
      .toMatchTextContent(/~\/code\/deep is now called me\/blink.*keys stay the same, such as DEE-1/);
    expect(core.calls("mergeRepo")).toHaveLength(0);

    core.answer("projects", listing([]));
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect.element(page.getByText("Moved deep to me/blink")).toBeVisible();
    expect(core.calls("mergeRepo")).toEqual([["deep", "me/blink"]]);
    core.notice({ event_id: 9, kind: "projects_changed" } as unknown as Notice);
    await expect.element(card).not.toBeInTheDocument();
  });

  test("Keep separate closes it", async () => {
    core.answer("projects", listing([renamed]));
    core.answer("keepRepo", undefined);
    await render(<Shown />, { route: "/" });
    await card.getByRole("button", { name: "Keep separate" }).click();
    expect(core.calls("keepRepo")).toEqual([["deep"]]);
    core.answer("projects", listing([]));
    core.notice({ event_id: 9, kind: "projects_changed" } as unknown as Notice);
    await expect.element(card).not.toBeInTheDocument();
  });
});
