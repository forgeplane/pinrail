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
