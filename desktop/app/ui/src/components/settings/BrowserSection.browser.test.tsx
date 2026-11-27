// Settings › Browser against the fake core: the paired browsers, and
// removing one.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { BrowserExtension, Notice } from "../../api/types";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { BrowserSection } from "./BrowserSection";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const chrome: BrowserExtension = {
  id: "ext_1",
  name: "Pinrail",
  browser: "Chrome on macOS",
  origin: "chrome-extension://ompeehkpcmgjbffafjikiobifcjnnffg",
  scopes: ["sessions:read", "terminals:attach"],
  created_at: "2026-11-28T00:00:00Z",
  last_used_at: null,
};

test("lists each paired browser with what it may do", async () => {
  core.answer("browserExtensions", { extensions: [chrome] });
  await render(<BrowserSection />);
  await expect.element(page.getByText("Chrome on macOS")).toBeVisible();
  await expect.element(page.getByText("Not used yet")).toBeVisible();
  await expect.element(page.getByText("Watch and type into your agents' terminals")).toBeVisible();
});

test("says when no browser is connected", async () => {
  core.answer("browserExtensions", { extensions: [] });
  await render(<BrowserSection />);
  await expect.element(page.getByText("No browser is connected")).toBeVisible();
});

test("Remove removes the browser", async () => {
  core.answer("browserExtensions", { extensions: [chrome] });
  core.answer("removeBrowserExtension", undefined);
  await render(<BrowserSection />);
  await userEvent.click(page.getByRole("button", { name: "Remove" }));
  await expect.element(page.getByText("No browser is connected")).toBeVisible();
  expect(core.calls("removeBrowserExtension")).toEqual([["ext_1"]]);
});

test("loads again when a browser is paired", async () => {
  core.answer("browserExtensions", { extensions: [] });
  await render(<BrowserSection />);
  await expect.element(page.getByText("No browser is connected")).toBeVisible();
  core.answer("browserExtensions", { extensions: [chrome] });
  core.notice({ event_id: 9, kind: "browser_extensions_changed" } as unknown as Notice);
  await expect.element(page.getByText("Chrome on macOS")).toBeVisible();
});
