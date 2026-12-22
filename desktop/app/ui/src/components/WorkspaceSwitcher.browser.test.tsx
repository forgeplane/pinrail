// The menu of the workspace switcher: what its rows show, and that they
// line up.
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import "../theme.css";
import { core } from "../testing/core";
import { cleanup, render } from "../testing/render";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
  localStorage.clear();
});

async function openMenu() {
  core.answer("settings", {
    appearance: { theme: "dark", text_size: "default", tables: "bordered", table_width: "fit" },
    sidebar: { open: true },
    notifications: {},
    shortcut: {},
    workspaces: { selected: "w2" },
  });
  core.answer("projects", {
    projects: [],
    loose: [{ repo: "acme/api", workspace_id: "w2" }],
    workspaces: [
      { id: "w1", name: "Personal", default: true },
      { id: "w2", name: "Work" },
      { id: "w3", name: "Pinrail" },
    ],
  });
  core.answer("listReviews", { reviews: [{ id: "r1", origin: { repo: "acme/api" } }], total: 1 });
  await render(
    <div style={{ width: 260 }}>
      <WorkspaceSwitcher onManage={() => {}} />
    </div>,
  );
  const button = page.getByRole("button", { name: /^Workspace: Work/ });
  await button.click();
  return button;
}
const row = (name: RegExp) => page.getByRole("menuitem", { name }).element();

test("the rows of the switcher's menu line up, under the whole button", async () => {
  const button = await openMenu();
  const menu = page.getByRole("menu", { name: "Workspaces" });
  await expect.element(menu).toBeVisible();
  const rows = [/^Personal/, /^Work/, /^Pinrail/, /^All workspaces/];
  const left = [...rows, /^Manage/].map((n) => row(n).querySelector(".menu-label")!.getBoundingClientRect().left);
  expect(new Set(left).size).toBe(1);
  const right = rows.map((n) => row(n).querySelector(".menu-keys")!.getBoundingClientRect().right);
  expect(new Set(right).size).toBe(1);
  expect(menu.element().getBoundingClientRect().width).toBe(button.element().getBoundingClientRect().width);
});

test("the selected workspace is checked, and each says how much waits in it", async () => {
  await openMenu();
  await expect.element(page.getByLabelText("1 waiting")).toBeVisible();
  expect(row(/^Work/).querySelector(".menu-checked")).not.toBeNull();
  expect(row(/^Work/).contains(page.getByLabelText("1 waiting").element())).toBe(true);
  expect(row(/^Personal/).querySelector(".menu-checked, .sidebar-badge")).toBeNull();
});
