// The command palette at component level, against the fake core: what it
// reads when, how it lists the work items, and when it scrolls.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Notice, Session, WorkItem } from "../api/types";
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

const waiting = (n: number) =>
  ({
    agent: "claude-code",
    id: `s${n}`,
    agent_session: null,
    repo: "acme",
    ref: "main",
    folder: null,
    status: null,
    title: `Session ${n}`,
    first_at: "2026-12-01T10:00:00Z",
    last_at: `2026-12-01T10:0${n}:00Z`,
    total: { questions: 1, reviews: 0 },
    waiting: { questions: 1, reviews: 0 },
  }) as Session;

async function open(sessions: Session[] = []) {
  core.answer("items", { items: Array.from({ length: 150 }, (_, i) => item(i + 1)), next: [] });
  core.answer("sessions", { sessions, total: sessions.length });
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

test("the field names the list and the highlighted option", async () => {
  await open();
  await userEvent.keyboard("{Tab}{Tab}{Tab}");
  await expect.poll(() => rows().length).toBe(100);
  const field = page.getByRole("combobox", { name: "Search" });
  const list = document.querySelector<HTMLElement>("[role='dialog'] [role='listbox']")!;
  await expect.element(field).toHaveAttribute("aria-controls", list.id);
  await expect.element(field).toHaveAttribute("aria-expanded", "true");
  await expect.element(field).toHaveAttribute("aria-activedescendant", rows()[0].id);
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(field).toHaveAttribute("aria-activedescendant", rows()[1].id);
  expect(rows()[1].getAttribute("aria-selected")).toBe("true");
});

test("the list holds only options, in groups named by their heading", async () => {
  await open();
  await userEvent.keyboard("{Tab}{Tab}{Tab}");
  await expect.poll(() => rows().length).toBe(100);
  const list = document.querySelector<HTMLElement>("[role='dialog'] [role='listbox']")!;
  const roles = [...list.children].map((child) => child.getAttribute("role") ?? child.tagName);
  expect(new Set(roles)).toEqual(new Set(["group", "P"]));
  const group = list.querySelector<HTMLElement>("[role='group']")!;
  expect(document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent).toBe("Work items");
  const inside = [...group.children].filter((child) => child.id !== group.getAttribute("aria-labelledby"));
  expect(inside.every((child) => child.getAttribute("role") === "option")).toBe(true);
});

test("the highlight stays on the list when the list gets shorter", async () => {
  await open([waiting(1), waiting(2), waiting(3)]);
  await userEvent.keyboard("{Tab}{Tab}{Tab}{Tab}");
  await expect.poll(() => rows().length).toBe(3);
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  await expect.element(rows()[2]).toHaveAttribute("aria-selected", "true");
  core.answer("sessions", { sessions: [waiting(1)], total: 1 });
  core.notice({ event_id: 9, kind: "session_changed" } as unknown as Notice);
  await expect.poll(() => rows().length).toBe(1);
  await expect.element(rows()[0]).toHaveAttribute("aria-selected", "true");
});

test("an agent's mark is an image named by its state", async () => {
  await open([waiting(1)]);
  await userEvent.keyboard("{Tab}{Tab}{Tab}{Tab}");
  await expect.element(page.getByRole("option").getByRole("img", { name: "Needs you" })).toBeVisible();
});
