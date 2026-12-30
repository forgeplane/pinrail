// The live state at component level, against the fake core: the connection
// as the event stream opens, breaks and opens again, and the pending
// reviews as notices change them.
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { Notice, Review } from "../api/types";
import { core } from "../testing/core";
import { cleanup, render } from "../testing/render";
import { MarkdownHtml } from "../components/MarkdownHtml";
import { useLive } from "./live";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const review = (id: string, title: string) =>
  ({
    id,
    title,
    kind: "review",
    plugin: "list",
    status: "pending",
    origin: {},
    created_at: "2026-11-19T09:00:00Z",
  }) as unknown as Review;

function Probe() {
  const live = useLive();
  return (
    <p>
      {live.connected ? "Connected" : "Disconnected"}: {live.pending.map((r) => r.title).join(", ") || "none"}
    </p>
  );
}

async function open(pending: Review[]) {
  // a copy, as the core sends: a review the test adds later shows only
  // through a load that reads it
  core.answer("listReviews", () => ({ reviews: [...pending], total: pending.length }));
  core.answer("plugins", { plugins: [] });
  await render(<Probe />);
  return pending;
}

describe("the live state", () => {
  test("connects, says so when the stream breaks, and loads the pending reviews again when it is back", async () => {
    const pending = await open([review("r_1", "First")]);
    await expect.element(page.getByText("Connected: First")).toBeVisible();
    core.drop();
    await expect.element(page.getByText("Disconnected: First")).toBeVisible();
    // what changed while it was away arrives with the next load
    pending.push(review("r_2", "Second"));
    const loads = core.calls("listReviews").length;
    core.reopen();
    await expect.element(page.getByText(/^Connected: (First, Second|Second, First)$/)).toBeVisible();
    expect(core.calls("listReviews").length).toBeGreaterThan(loads);
  });

  test("a review created, then decided, joins and leaves the pending reviews without a load", async () => {
    await open([review("r_1", "First")]);
    await expect.element(page.getByText("Connected: First")).toBeVisible();
    const loads = core.calls("listReviews").length;
    core.notice({ kind: "created", review_id: "r_2", review: review("r_2", "Second") } as unknown as Notice);
    await expect.element(page.getByText("Connected: Second, First")).toBeVisible();
    core.notice({ kind: "decided", review_id: "r_1" } as unknown as Notice);
    await expect.element(page.getByText("Connected: Second")).toBeVisible();
    expect(core.calls("listReviews").length).toBe(loads);
  });

  test("a resync loads the pending reviews again", async () => {
    const pending = await open([review("r_1", "First")]);
    await expect.element(page.getByText("Connected: First")).toBeVisible();
    // the notice of the second was swept before the app came back
    pending.push(review("r_2", "Second"));
    core.notice({ event_id: 90, kind: "resync" } as unknown as Notice);
    await expect.element(page.getByText(/^Connected: (First, Second|Second, First)$/)).toBeVisible();
  });

  test("reads what it shows once when the stream opens, and again when it opens after a break", async () => {
    await open([review("r_1", "Ship it?")]);
    await expect.element(page.getByText("Connected: Ship it?")).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (const read of ["listReviews", "plugins", "notificationCounts", "projects", "itemCounts"] as const)
      expect(core.calls(read), read).toHaveLength(1);
    core.drop();
    core.reopen();
    await expect.poll(() => core.calls("listReviews")).toHaveLength(2);
    await expect.poll(() => core.calls("plugins")).toHaveLength(2);
  });

  test("reads what it shows without a stream that does not open in time, and again once it opens", async () => {
    core.holdStreams();
    await open([review("r_1", "Ship it?")]);
    // nothing read while the stream may still open
    expect(core.calls("listReviews")).toHaveLength(0);
    await expect.element(page.getByText("Disconnected: Ship it?")).toBeVisible();
    expect(core.calls("listReviews")).toHaveLength(1);
    // what changed before it opened is read once it does
    core.reopen();
    await expect.element(page.getByText("Connected: Ship it?")).toBeVisible();
    await expect.poll(() => core.calls("listReviews")).toHaveLength(2);
  });
});

test("the old keys of items that moved are links", async () => {
  core.answer("projects", {
    projects: [],
    loose: [{ repo: "me/blink", workspace_id: "w", prefix: "FIR", sessions: 1, open_items: 2, waiting: 0 }],
    workspaces: [],
    old_prefixes: { DEE: 2 },
  });
  await render(<MarkdownHtml text="Done: `DEE-2` and FIR-1, not DEE-3" />);
  await expect.element(page.getByRole("link", { name: "FIR-1" })).toBeVisible();
  await expect.element(page.getByRole("link", { name: "DEE-2" })).toBeVisible();
  expect(page.getByRole("link", { name: "DEE-3" }).elements()).toHaveLength(0);
});
