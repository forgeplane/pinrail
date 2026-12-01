// The command palette at component level, against the fake core: what it
// reads when, how it lists the work items, and when it scrolls.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { WorkItem } from "../api/types";
import { core } from "../testing/core";
import { cleanup, render } from "../testing/render";
import { useState } from "react";
import { CommandPalette } from "./CommandPalette";
import "../theme.css";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const item = (n: number) =>
  ({ id: `w_${n}`, key: `PIN-${n}`, number: n, title: `Task number ${n}`, status: "open", repo: "acme" }) as WorkItem;

async function open() {
  core.answer("items", { items: Array.from({ length: 150 }, (_, i) => item(i + 1)), next: [] });
  core.answer("sessions", { sessions: [], total: 0 });
  core.answer("listReviews", { reviews: [], total: 0 });
  core.answer("stages", { stages: [] });
  core.answer("plugins", { plugins: [] });
  await render(<Opener />, { route: "/" });
  // what the app reads as it starts, before the palette opens
  await new Promise((resolve) => setTimeout(resolve, 200));
  const before = { items: core.calls("items").length, plugins: core.calls("plugins").length };
  await userEvent.click(page.getByRole("button", { name: "Open the palette" }));
  await expect.element(page.getByRole("dialog")).toBeVisible();
  return before;
}

/** A button that opens the palette, as the app's shortcut does. */
function Opener() {
  const [open, setOpen] = useState(false);
  return open ? (
    <CommandPalette onClose={() => setOpen(false)} actions={[]} />
  ) : (
    <button type="button" onClick={() => setOpen(true)}>
      Open the palette
    </button>
  );
}

const rows = () => document.querySelectorAll<HTMLElement>("[role='dialog'] [data-item]");

test("opening reads no work items and no plugins, until they are asked for", async () => {
  const before = await open();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(core.calls("items")).toHaveLength(before.items);
  expect(core.calls("plugins")).toHaveLength(before.plugins);
  // a search reads the work items once
  await userEvent.keyboard("number 142");
  await expect.element(page.getByRole("option", { name: /Task number 142/ })).toBeVisible();
  await userEvent.keyboard("{Backspace}");
  await expect.element(page.getByRole("option", { name: /Task number 14\b/ })).toBeVisible();
  expect(core.calls("items")).toHaveLength(before.items + 1);
});

test("Work items lists the first hundred until something is typed, and says so", async () => {
  await open();
  await userEvent.keyboard("{Tab}{Tab}{Tab}");
  await expect.poll(() => rows().length).toBe(100);
  await expect.element(page.getByText("Showing 100 of 150 work items. Type to find the others.")).toBeVisible();
  // one beyond the hundred, found by typing
  await userEvent.keyboard("PIN-150");
  await expect.poll(() => rows().length).toBe(1);
  await expect.element(page.getByText(/Showing 100 of/)).not.toBeInTheDocument();
});

test("the pointer highlights a row without scrolling; the arrow keys scroll to it", async () => {
  await open();
  await userEvent.keyboard("{Tab}{Tab}{Tab}");
  await expect.poll(() => rows().length).toBe(100);
  const list = document.querySelector<HTMLElement>("[role='dialog'] .palette-list")!;
  // the row the list's bottom edge cuts
  const bottom = list.getBoundingClientRect().bottom;
  const cut = [...rows()].find(
    (r) => r.getBoundingClientRect().top < bottom && r.getBoundingClientRect().bottom > bottom,
  )!;
  // as the pointer moves onto it from the list, whose mouseout React reads;
  // Playwright's hover would scroll it into view itself
  list.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: cut }));
  cut.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: list }));
  await expect.element(cut).toHaveAttribute("aria-selected", "true");
  expect(list.scrollTop).toBe(0);
  // past the last row in view
  for (let i = 0; i < 3; i++) await userEvent.keyboard("{ArrowDown}");
  await expect.poll(() => list.scrollTop).toBeGreaterThan(0);
});
