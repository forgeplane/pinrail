// The sidebar's sessions at component level, against the fake core: what
// waits in them, and when the list is read again.
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { Notice, Review } from "../api/types";
import { core } from "../testing/core";
import { session } from "../testing/items";
import { cleanup, render } from "../testing/render";
import { SidebarSessions } from "./SidebarSessions";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));
vi.mock("../api/runtime", async (real) => {
  const actual = await real<typeof import("../api/runtime")>();
  const box = { id: "h_box", name: "box", kind: "ssh", link: { enabled: true, state: "logged_in" } };
  return { ...actual, runtime: { ...actual.runtime, hosts: async () => [box] } };
});

afterEach(() => {
  cleanup();
  core.reset();
});

const review = (status: string) =>
  ({
    id: "r_1",
    kind: "review",
    title: "The schema",
    status,
    requested_by: "claude-code",
    session: "s-1",
    origin: { repo: "acme" },
    created_at: "2026-12-01T10:00:00Z",
  }) as unknown as Review;
const notice = (kind: string, status: string): Notice =>
  ({ event_id: 1, kind, at: null, actor: null, subject: null, review_id: "r_1", review: review(status) }) as Notice;

test("a session's waiting count follows its reviews, and a review viewed does not read the list again", async () => {
  const listed = { sessions: [session({ id: "s-1" })], total: 1 };
  core.answer("sessions", () => structuredClone(listed));
  core.answer("listReviews", { reviews: [], total: 0 });
  await render(<SidebarSessions shown={null} />, { route: "/" });
  const row = page.getByTestId("sidebar-session");
  await expect.element(row).toBeVisible();
  await expect.element(page.getByTestId("sidebar-session-waiting")).not.toBeInTheDocument();

  // a review from the session starts waiting
  listed.sessions[0].waiting = { questions: 0, reviews: 1 };
  core.notice(notice("created", "pending"));
  await expect.element(page.getByTestId("sidebar-session-waiting")).toHaveTextContent("1");

  // the person views it: it still waits, and the list is not read again
  const reads = core.calls("sessions").length;
  core.notice(notice("viewed", "pending"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(core.calls("sessions")).toHaveLength(reads);

  // the person decides it
  listed.sessions[0].waiting = { questions: 0, reviews: 0 };
  core.notice(notice("decided", "decided"));
  await expect.element(page.getByTestId("sidebar-session-waiting")).not.toBeInTheDocument();
});

test("sessions an agent started sit under it, fold away, and carry a badge with nesting off", async () => {
  const started = { parent: { agent: "claude-code", id: "p" } };
  const sessions = [
    session({ id: "p", title: "Delegate the fixes", last_at: "2026-11-19T09:05:00Z" }),
    session({ id: "c1", title: "Fix the login", last_at: "2026-11-19T09:04:00Z", ...started }),
    session({ id: "c2", title: "Fix the cache", last_at: "2026-11-19T09:03:00Z", ...started }),
  ];
  core.answer("sessions", { sessions, total: sessions.length });
  core.answer("listReviews", { reviews: [], total: 0 });
  await render(<SidebarSessions shown={null} />, { route: "/" });
  const rows = page.getByTestId("sidebar-session");
  await expect
    .poll(() => rows.elements().map((e) => e.querySelector(".sidebar-review-title")?.textContent))
    .toEqual(["Delegate the fixes", "Fix the login", "Fix the cache"]);
  const items = () => [...document.querySelectorAll(".sidebar-session-item")];
  expect(items().map((e) => e.classList.contains("is-child"))).toEqual([false, true, true]);
  expect(page.getByTestId("sidebar-session-started").elements()).toHaveLength(0);

  // the parent hides them, and shows them again
  const toggle = page.getByRole("button", { name: "Hide the 2 sessions Delegate the fixes started" });
  await expect.element(toggle).toBeVisible();
  await expect.element(page.getByTestId("sidebar-children-count")).toHaveTextContent("2");
  await toggle.click();
  await expect.poll(() => rows.elements().length).toBe(1);
  await page.getByRole("button", { name: "Show the 2 sessions Delegate the fixes started" }).click();
  await expect.poll(() => rows.elements().length).toBe(3);

  // with nesting off, each is a row of its own, with a badge naming its parent
  await page.getByRole("button", { name: "Sessions options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Nest started sessions" }).click();
  await expect.poll(() => page.getByTestId("sidebar-session-started").elements().length).toBe(2);
  expect(items().some((e) => e.classList.contains("is-child"))).toBe(false);
  await expect.element(page.getByRole("img", { name: "Started from Delegate the fixes" }).first()).toBeInTheDocument();
});

test("a session's agent mark is an image named by its state", async () => {
  const sessions = [session({ id: "s-1", waiting: { questions: 1, reviews: 0 } })];
  core.answer("sessions", { sessions, total: 1 });
  core.answer("listReviews", { reviews: [], total: 0 });
  await render(<SidebarSessions shown={null} />, { route: "/" });
  await expect.element(page.getByTestId("sidebar-session").getByRole("img", { name: "Needs you" })).toBeVisible();
});

test("a pinned session's pin stays clear of the menu button on hover", async () => {
  await import("../theme.css");
  const title = "Fix the long running agent that never answers the parent session";
  const sessions = [session({ id: "s-1", title, pinned_at: "2026-12-01T10:00:00Z" })];
  core.answer("sessions", { sessions, total: 1 });
  core.answer("listReviews", { reviews: [], total: 0 });
  await render(
    <div style={{ width: "240px" }}>
      <SidebarSessions shown={null} />
    </div>,
    { route: "/" },
  );
  const row = page.getByTestId("sidebar-session");
  await row.hover();
  const pin = page.getByTestId("sidebar-session-pin").element().getBoundingClientRect();
  const menu = document.querySelector(".sidebar-session-menu")!.getBoundingClientRect();
  expect(pin.right).toBeLessThanOrEqual(menu.left);
});

test("a session on a server names the server on its row", async () => {
  const sessions = [session({ id: "s-1", host: "h_box" }), session({ id: "s-2" })];
  core.answer("sessions", { sessions, total: 2 });
  core.answer("listReviews", { reviews: [], total: 0 });
  await render(<SidebarSessions shown={null} />, { route: "/" });
  const rows = page.getByTestId("sidebar-session");
  await expect.element(rows.nth(0).getByTitle("Runs on the host box")).toBeVisible();
  expect(rows.nth(1).getByTitle("Runs on the host box").query()).toBeNull();
});

test("pinned sessions and chats have sections of their own, which fold, and New chat starts one", async () => {
  const sessions = [
    session({ id: "a", title: "Fix the login" }),
    session({ id: "p", title: "Disk cleanup", pinned_at: "2026-11-19T09:00:00Z" }),
    session({ id: "c", title: "Explain lifetimes", repo: null, chat: true }),
  ];
  core.answer("sessions", { sessions, total: sessions.length });
  core.answer("listReviews", { reviews: [], total: 0 });
  const opened: unknown[] = [];
  const open = (event: Event) => opened.push((event as CustomEvent).detail);
  window.addEventListener("pinrail:start-agent", open);
  await render(<SidebarSessions shown={null} />, { route: "/" });

  await expect.element(page.getByRole("heading", { name: /^Chats/ })).toBeVisible();
  const headings = page.getByRole("heading", { level: 2 });
  expect(headings.elements().map((h) => h.textContent)).toEqual(["Pinned", "Chats", "Repositories"]);
  // only the repository is a group
  expect(
    page
      .getByTestId("sidebar-group-name")
      .elements()
      .map((e) => e.textContent),
  ).toEqual(["acme/app"]);

  await page.getByRole("button", { name: "Chats", exact: true }).click();
  await expect.element(page.getByText("Explain lifetimes")).not.toBeInTheDocument();
  await expect.element(page.getByText("Disk cleanup")).toBeVisible();

  await page.getByRole("button", { name: "New chat" }).click();
  expect(opened).toEqual([{ chat: true, host: "local" }]);
  window.removeEventListener("pinrail:start-agent", open);
});

test("without pinned sessions or chats, the sidebar has the one heading", async () => {
  core.answer("sessions", { sessions: [session({ id: "a", title: "Fix the login" })], total: 1 });
  core.answer("listReviews", { reviews: [], total: 0 });
  await render(<SidebarSessions shown={null} />, { route: "/" });
  await expect.element(page.getByText("Fix the login")).toBeVisible();
  expect(
    page
      .getByRole("heading", { level: 2 })
      .elements()
      .map((h) => h.textContent),
  ).toEqual(["Repositories"]);
  await expect.element(page.getByRole("button", { name: "Repositories", exact: true })).not.toBeInTheDocument();
});
