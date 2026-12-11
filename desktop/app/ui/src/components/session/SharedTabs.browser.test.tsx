// The browser tabs shared with a session, in its header: one chip, which
// follows what the extension shares and opens a menu of the tabs, with Stop
// sharing, or Close for a tab the agent opened.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Notice, SharedTab } from "../../api/types";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { SharedTabs } from "./SharedTabs";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const tab = (over: Partial<SharedTab> = {}): SharedTab => ({
  id: "7",
  url: "http://localhost:5173/settings",
  title: "Settings",
  state: "shared",
  actions: false,
  connected: true,
  shared_at: new Date().toISOString(),
  ...over,
});

const changed = (id: string) =>
  core.notice({
    event_id: 1,
    kind: "browser_tabs_changed",
    session: { agent: "claude-code", id },
  } as unknown as Notice);

test("counts several tabs, and stops sharing one from the menu", async () => {
  core.answer("sharedTabs", {
    tabs: [tab(), tab({ id: "8", url: "http://localhost:3000/", title: "Shop", state: "paused" })],
  });
  core.answer("stopSharingTab", undefined);
  await render(<SharedTabs agent="claude-code" id="ses_1" />);
  const chip = page.getByTestId("shared-tabs");
  await expect.element(chip).toHaveTextContent("2 browser tabs");
  expect(core.calls("sharedTabs")).toEqual([["claude-code", "ses_1"]]);

  await userEvent.click(chip.getByRole("button"));
  const menu = page.getByRole("menu", { name: "Shared browser tabs" });
  await expect.element(menu.getByText("paused")).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: "Stop sharing localhost:5173" }));
  expect(core.calls("stopSharingTab")).toEqual([["claude-code", "ses_1", "7"]]);
  await expect.element(menu).not.toBeInTheDocument();
  // the one left is named in the chip
  await expect.element(chip).toHaveTextContent("localhost:3000paused");
});

test("a tab the agent opened is marked as the agent's, and Close closes it", async () => {
  core.answer("sharedTabs", { tabs: [tab({ own: true })] });
  core.answer("stopSharingTab", undefined);
  await render(<SharedTabs agent="claude-code" id="ses_1" />);
  const chip = page.getByTestId("shared-tabs");
  await expect.element(chip.getByTitle(/A tab the agent opened/)).toHaveTextContent("localhost:5173");

  await userEvent.click(chip.getByRole("button"));
  await expect.element(page.getByRole("menuitem", { name: "Stop sharing localhost:5173" })).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("menuitem", { name: "Close localhost:5173" }));
  expect(core.calls("stopSharingTab")).toEqual([["claude-code", "ses_1", "7", { close: true }]]);
  await expect.element(chip).not.toBeInTheDocument();
});

test("shows the icon of the page's framework", async () => {
  core.answer("sharedTabs", { tabs: [tab({ framework: "react" }), tab({ id: "8", url: "http://localhost:3000/" })] });
  await render(<SharedTabs agent="claude-code" id="ses_1" />);
  await userEvent.click(page.getByTestId("shared-tabs").getByRole("button"));
  const react = page.getByRole("menuitem", { name: "Stop sharing localhost:5173" });
  await expect.element(react).toHaveAttribute("title", expect.stringContaining("a React development build"));
  expect(react.element().querySelector(".menu-mark svg")?.getAttribute("fill")).toBe("#61DAFB");
  // a page without one keeps the globe
  const plain = page.getByRole("menuitem", { name: "Stop sharing localhost:3000" });
  expect(plain.element().querySelector(".menu-mark svg")?.classList.contains("lucide-globe")).toBe(true);
});

test("reads the tabs again when the extension shares one with the session", async () => {
  core.answer("sharedTabs", { tabs: [] });
  await render(<SharedTabs agent="claude-code" id="ses_1" />);
  await expect.poll(() => core.calls("sharedTabs").length).toBe(1);
  await expect.element(page.getByTestId("shared-tabs")).not.toBeInTheDocument();

  core.answer("sharedTabs", { tabs: [tab()] });
  // a change to another session's tabs is not this one's
  changed("ses_2");
  changed("ses_1");
  await expect.element(page.getByTestId("shared-tabs").getByText("localhost:5173")).toBeVisible();
  expect(core.calls("sharedTabs")).toHaveLength(2);
});
