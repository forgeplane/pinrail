// Settings › Browser against the fake core: the switch that lets agents
// open tabs, the paired browsers, and removing one.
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
  origin: "chrome-extension://njhbicmfpplaomkcjfhilpoalfbcgkjp",
  scopes: ["sessions:read", "terminals:attach"],
  created_at: "2026-11-28T00:00:00Z",
  last_used_at: null,
};

test("lists each paired browser with what it may do", async () => {
  core.answer("browserExtensions", { extensions: [chrome] });
  await render(<BrowserSection />);
  await expect.element(page.getByText("Chrome on macOS")).toBeVisible();
  await expect.element(page.getByText("Not used yet")).toBeVisible();
  await expect.element(page.getByText("2 permissions")).toBeVisible();
  await expect.element(page.getByText("Watch and type into your agents' terminals")).not.toBeInTheDocument();
  const row = page.getByRole("button", { name: /Chrome on macOS/ });
  await expect.element(row).toHaveAttribute("aria-expanded", "false");
  (row.element() as HTMLButtonElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(row).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByText("Always included")).toBeVisible();
  await expect.element(page.getByText("Chosen during pairing")).toBeVisible();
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
  await page.getByText("Chrome on macOS").click();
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

test("Let agents open tabs is off until the person turns it on, which saves it", async () => {
  core.answer("browserExtensions", { extensions: [chrome] });
  core.answer("settings", { port: 4747, plugins: {} });
  core.answer("patchSettings", {});
  await render(<BrowserSection />);
  const toggle = page.getByRole("switch", { name: "Let agents open tabs" });
  await expect.element(toggle).not.toBeChecked();
  await userEvent.click(toggle);
  await expect.poll(() => core.calls("patchSettings").at(-1)).toEqual([{ browser: { agent_tabs: true } }]);
  await expect.element(toggle).toBeChecked();
});

test("keeps duplicate browsers separate and removes only the expanded connection", async () => {
  const recent = {
    ...chrome,
    id: "ext_2",
    created_at: "2026-12-10T00:00:00Z",
    last_used_at: "2026-12-20T14:47:14Z",
    scopes: ["sessions:read"],
  };
  core.answer("browserExtensions", { extensions: [chrome, recent] });
  core.answer("removeBrowserExtension", undefined);
  await render(<BrowserSection />);
  const rows = page.getByText("Chrome on macOS");
  await expect.element(rows.first()).toBeVisible();
  const summaries = document.querySelectorAll("button[aria-expanded]");
  expect(summaries[0].textContent).toContain("Last used");
  expect(summaries[0].textContent).toContain("Connected");
  expect(summaries[1].textContent).toContain("Not used yet");
  await rows.first().click();
  await expect.element(page.getByText("Chosen during pairing")).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Remove" }).click();
  expect(core.calls("removeBrowserExtension")).toEqual([["ext_2"]]);
  await expect.element(page.getByText("Not used yet")).toBeVisible();
});
