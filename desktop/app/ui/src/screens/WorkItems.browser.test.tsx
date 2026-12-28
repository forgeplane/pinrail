// The work items page at component level, against the fake core: what it
// does with its keys, its filters and the core's notices. What the core
// answers, such as which items a status returns or the queue's order, stays
// in the end-to-end specs (e2e/shell/items/work-items.spec.ts).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { flushSync } from "react-dom";
import { Link, useLocation } from "react-router";
import type { Notice, ServerSettings, WorkItem } from "../api/types";
import { core } from "../testing/core";
import { workItem } from "../testing/items";
import { cleanup, render } from "../testing/render";
import { WorkItems } from "./WorkItems";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

/** The address the page is at, shown for the test to read. */
function Where() {
  const { search } = useLocation();
  return <output data-testid="where">{search}</output>;
}

/** The settings the core serves, with the work items page's own. */
const served = (items: Record<string, unknown> = {}) =>
  ({
    appearance: { theme: "system" },
    sidebar: { open: true },
    notifications: { enabled: true, paused_until: null, sound: true, muted_plugins: [] },
    shortcut: { global: "", global_opens: "oldest" },
    items,
    port: 4747,
  }) as unknown as ServerSettings;

beforeEach(() => core.answer("settings", served()));

/** The page at `/items`, listing `items`, and its rows once they show. */
/** Answers a query with `items`, and one for the closed items, which the
 *  list asks for apart, with those of them that are closed, as the core
 *  does. */
const withStatus = (items: WorkItem[]) => (query: unknown) => ({
  items:
    (query as { status?: string } | undefined)?.status === "done,cancelled"
      ? items.filter((i) => i.status === "done" || i.status === "cancelled")
      : items,
});

async function open(items: WorkItem[], search = "") {
  core.answer("items", withStatus(items));
  core.answer("editItem", (key: unknown) => ({ item: items.find((i) => i.key === key) }));
  core.answer("queueItem", { items: [] });
  await render(
    <>
      <WorkItems />
      <Where />
    </>,
    { route: `/items${search}` },
  );
  await expect.element(page.getByTestId("item-row").first()).toBeVisible();
}

const row = (key: string) => page.getByTestId("item-row").filter({ hasText: key });
const where = () => page.getByTestId("where");

test("the rows show once the saved settings are in, grouped as they say", async () => {
  let serve = (_: ServerSettings) => {};
  core.answer("settings", () => new Promise<ServerSettings>((resolve) => (serve = resolve)));
  core.answer("items", {
    items: [workItem({ title: "Fix the API" }, "acme/api"), workItem({ title: "Fix the site" }, "acme/web")],
  });
  core.answer("queueItem", { items: [] });
  await render(<WorkItems />, { route: "/items" });
  await expect.poll(() => core.calls("items").length).toBeGreaterThan(0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  // drawn with the default grouping, a row would move once they came
  expect(page.getByTestId("item-row").elements()).toHaveLength(0);
  serve(served({ layout: "repository" }));
  await expect.element(page.getByTestId("inbox-group-heading").filter({ hasText: "acme/web" })).toBeVisible();
  await expect.element(page.getByTestId("item-row").filter({ hasText: "Fix the site" })).toBeVisible();
});

describe("the list's keys", () => {
  test("J and K move the focus over the rows, from the first, and Enter opens the focused one", async () => {
    await open([workItem({ title: "One", number: 1 }), workItem({ title: "Two", number: 2 })]);
    await expect.element(row("ACME-1")).toHaveClass(/is-focused/);
    await userEvent.keyboard("j");
    await expect.element(row("ACME-2")).toHaveClass(/is-focused/);
    await userEvent.keyboard("k");
    await expect.element(row("ACME-1")).toHaveClass(/is-focused/);
    await userEvent.keyboard("{Enter}");
    await expect.element(where()).toMatchTextContent("open=ACME-1");
  });

  test("D marks the focused item done, and S claims it", async () => {
    await open([workItem({ title: "One", number: 1 })]);
    await userEvent.keyboard("d");
    await expect.poll(() => core.calls("editItem")).toContainEqual(["ACME-1", { status: "done" }]);
    await userEvent.keyboard("s");
    await expect.poll(() => core.calls("editItem")).toContainEqual(["ACME-1", { claim: "take" }]);
  });

  test("Q queues the focused item", async () => {
    await open([workItem({ title: "One", number: 1 })]);
    await userEvent.keyboard("q");
    await expect.poll(() => core.calls("queueItem")).toContainEqual(["ACME-1"]);
  });

  test("X cancels an item at once, but asks first for one with open sub-items", async () => {
    await open([
      workItem({ title: "Alone", number: 1 }),
      workItem({ title: "Parent", number: 2, sub_items: { total: 2, closed: 0, in_progress: 0 } }),
    ]);
    await userEvent.keyboard("x");
    await expect.poll(() => core.calls("editItem")).toContainEqual(["ACME-1", { status: "cancelled" }]);

    await userEvent.keyboard("j");
    await userEvent.keyboard("x");
    const dialog = page.getByRole("dialog", { name: "Cancel ACME-2?" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Keep it" })).toHaveFocus();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel them all" }));
    await expect.poll(() => core.calls("editItem")).toContainEqual(["ACME-2", { status: "cancelled" }]);
  });

  test("the keys are left alone while the search field has the focus", async () => {
    await open([workItem({ title: "One", number: 1 })]);
    await userEvent.keyboard("/");
    await userEvent.keyboard("dsx");
    expect(core.calls("editItem")).toEqual([]);
  });
});

describe("the search field", () => {
  test("keeps text entered while the page draws again for a notice", async () => {
    await open([workItem({ title: "One", number: 1 })]);
    const field = page.getByLabelText("Search work items").element() as HTMLInputElement;
    // the browser has the text, and a notice draws the page again before
    // React hears of the change, as when an answer lands during the event
    window.addEventListener(
      "input",
      () => flushSync(() => core.notice({ kind: "item_changed", item: { key: "ACME-1" } } as unknown as Notice)),
      { capture: true, once: true },
    );
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "On");
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await expect.element(where()).toMatchTextContent("q=On");
    expect(field.value).toBe("On");
  });
});

describe("the filters", () => {
  test("a status picked in the Filter menu asks the core for that status and shows as a chip", async () => {
    await open([workItem({ title: "One", number: 1 })]);
    await userEvent.click(page.getByRole("button", { name: "Filter", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: /^Status/ }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Done", exact: true }));
    await expect.element(where()).toMatchTextContent("status=done");
    await expect.poll(() => core.calls("items")).toContainEqual([expect.objectContaining({ status: "done" })]);
  });

  test("with no item, says there are none yet; with a filter, that none match", async () => {
    await render(<WorkItems />, { route: "/items" });
    core.answer("items", { items: [] });
    // answered after the first load: a notice loads the list again
    core.notice({ kind: "item_changed", item: { key: "ACME-9" } } as unknown as Notice);
    await expect.element(page.getByText("No work items yet")).toBeVisible();
    cleanup();
    await render(<WorkItems />, { route: "/items?status=done" });
    await expect.element(page.getByText("No matching work items")).toBeVisible();
  });

  test("in title mode, the closed sub-items also match on the title only", async () => {
    const one = workItem({ title: "One", number: 1 });
    core.answer("searchItems", withStatus([one]));
    await open([one], "?q=one&closed=1");
    await userEvent.click(page.getByLabelText("Search work items"));
    await userEvent.keyboard("{Alt>}t{/Alt}");
    await expect
      .poll(() => core.calls("items"))
      .toContainEqual([expect.objectContaining({ status: "done,cancelled", q: "one", in: "title" })]);
  });

  test("⌥T in another text field leaves the search alone", async () => {
    core.answer("items", { items: [workItem({ title: "One", number: 1 })] });
    core.answer("queueItem", { items: [] });
    await render(
      <>
        <WorkItems />
        <textarea aria-label="Comment" />
      </>,
      { route: "/items" },
    );
    await expect.element(page.getByTestId("item-row").first()).toBeVisible();
    await userEvent.click(page.getByLabelText("Comment"));
    await userEvent.keyboard("{Alt>}t{/Alt}");
    await expect.element(page.getByLabelText("Comment")).toHaveFocus();
    expect(page.getByLabelText("Search work items").element()).not.toBe(document.activeElement);
  });

  test("a link to the page with another filter empties the search field", async () => {
    core.answer("items", { items: [workItem({ title: "One", number: 1 })] });
    await render(
      <>
        <WorkItems />
        <Link to="/items?repo=acme%2Fapi">Its items</Link>
      </>,
      { route: "/items" },
    );
    await userEvent.type(page.getByLabelText("Search work items"), "one");
    await expect.element(page.getByLabelText("Search work items")).toHaveValue("one");
    await userEvent.click(page.getByRole("link", { name: "Its items" }));
    await expect.element(page.getByLabelText("Search work items")).toHaveValue("");
  });

  test("Clear filters also empties the search field", async () => {
    const one = workItem({ title: "One", number: 1 });
    core.answer("searchItems", withStatus([one]));
    await open([one], "?q=one&status=done&closed=1");
    await expect.element(page.getByLabelText("Search work items")).toHaveValue("one");
    await userEvent.click(page.getByRole("button", { name: "Clear filters" }));
    await expect.element(where()).not.toMatchTextContent("q=");
    await expect.element(page.getByLabelText("Search work items")).toHaveValue("");
  });
});

describe("sub-items", () => {
  test("show under their parent, which hides and shows them", async () => {
    await open([
      workItem({ title: "Parent", number: 1, sub_items: { total: 1, closed: 0, in_progress: 0 } }),
      workItem({ title: "Child", number: 2, parent: "ACME-1" }),
    ]);
    await expect.element(row("ACME-2")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Hide the sub-items of ACME-1" }));
    await expect.element(row("ACME-2")).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Show the sub-items of ACME-1" }));
    await expect.element(row("ACME-2")).toBeVisible();
  });
});

describe("the core's notices", () => {
  test("a change to an item loads the list again, and shows its new title", async () => {
    await open([workItem({ title: "One", number: 1 })]);
    // changed, as its time says: the list draws again only the rows that did
    core.answer("items", {
      items: [workItem({ title: "One, renamed", number: 1, updated_at: "2026-11-19T10:00:00Z" })],
    });
    core.notice({ kind: "item_changed", item: { key: "ACME-1" } } as unknown as Notice);
    await expect.element(row("ACME-1")).toMatchTextContent("One, renamed");
  });
});
