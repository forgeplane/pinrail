// The setup dialog at component level, against the fake core.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { CatalogEntry, Notice } from "../../api/types";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { SetupDialog } from "./SetupDialog";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

test("Tab and Shift+Tab go round the dialog's controls", async () => {
  core.answer("catalog", { plugins: [] });
  await render(
    <>
      <button type="button">Behind the dialog</button>
      <SetupDialog onClose={() => {}} />
    </>,
  );
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  const controls = [...dialog.element().querySelectorAll<HTMLElement>("button, input, a[href]")];
  const [first, last] = [controls[0], controls[controls.length - 1]];
  // Tab on the last control goes round to the first, and Shift+Tab back
  last.focus();
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe(first);
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  expect(document.activeElement).toBe(last);
});

const recommended = (title: string): CatalogEntry => ({
  id: `forgeplane/${title}`,
  name: title,
  version: "1.0.0",
  title,
  description: null,
  use_when: null,
  icon: null,
  official: true,
  recommended: true,
  installed: null,
  needs: null,
});

test("a late answer for the catalog does not replace a newer one", async () => {
  const held: ((answer: { plugins: CatalogEntry[] }) => void)[] = [];
  core.answer("plugins", { plugins: [] });
  core.answer("catalog", () => new Promise((resolve) => held.push(resolve)));
  await render(<SetupDialog onClose={() => {}} />);
  // the installed plugins changed: the catalog is asked for again
  core.notice({ kind: "plugins_reloaded" } as Notice);
  await vi.waitFor(() => expect(held.length).toBeGreaterThan(1));
  // the newest answer comes first, then the older ones
  held.at(-1)!({ plugins: [recommended("Fresh")] });
  await expect.element(page.getByText(/adds the Fresh plugin/)).toBeVisible();
  held.slice(0, -1).forEach((resolve) => resolve({ plugins: [recommended("Stale")] }));
  await new Promise((r) => setTimeout(r, 50));
  expect(page.getByText(/adds the Stale plugin/).query()).toBeNull();
  await expect.element(page.getByText(/adds the Fresh plugin/)).toBeVisible();
});
