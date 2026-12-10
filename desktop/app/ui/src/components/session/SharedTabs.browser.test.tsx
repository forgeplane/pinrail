// The browser tabs shared with a session, in its header: a chip for each,
// which follows what the extension shares, and Stop sharing, or Close for a
// tab the agent opened.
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

test("shows a chip for each shared tab, and stops sharing one", async () => {
  core.answer("sharedTabs", { tabs: [tab(), tab({ id: "8", url: "http://localhost:3000/", state: "paused" })] });
  core.answer("stopSharingTab", undefined);
  await render(<SharedTabs agent="claude-code" id="ses_1" />);
  const chips = page.getByTestId("shared-tabs");
  await expect.element(chips.getByText("localhost:5173")).toBeVisible();
  await expect.element(chips.getByText("paused")).toBeVisible();
  expect(core.calls("sharedTabs")).toEqual([["claude-code", "ses_1"]]);

  await userEvent.click(page.getByRole("button", { name: "Stop sharing localhost:5173" }));
  expect(core.calls("stopSharingTab")).toEqual([["claude-code", "ses_1", "7"]]);
  await expect.element(chips.getByText("localhost:5173")).not.toBeInTheDocument();
  await expect.element(chips.getByText("localhost:3000")).toBeVisible();
});

test("a tab the agent opened is marked as the agent's, and Close closes it", async () => {
  core.answer("sharedTabs", { tabs: [tab({ own: true })] });
  core.answer("stopSharingTab", undefined);
  await render(<SharedTabs agent="claude-code" id="ses_1" />);
  const chip = page.getByTestId("shared-tabs");
  await expect.element(chip.getByTitle(/A tab the agent opened/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Stop sharing localhost:5173" })).not.toBeInTheDocument();

  await userEvent.click(page.getByRole("button", { name: "Close the agent's tab localhost:5173" }));
  expect(core.calls("stopSharingTab")).toEqual([["claude-code", "ses_1", "7", { close: true }]]);
  await expect.element(chip.getByText("localhost:5173")).not.toBeInTheDocument();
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
