// The counts of a repository in Settings › Projects: how many sessions and
// open work items it has, each a link to the page that lists them.
import { useState } from "react";
import { useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { forgetPages } from "../../lib/pageMemory";
import { useWorkspace } from "../../state/workspace";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { SettingsDialog } from "./SettingsDialog";
import "../../theme.css";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

const LONG = "a-company-with-a-long-name/a-repository-with-a-long-name-too";

beforeEach(async () => {
  await page.viewport(1024, 720);
  let settings = {
    appearance: { theme: "system", text_size: "default", tables: "bordered", table_width: "fit" },
    sidebar: { open: true },
    notifications: {},
    shortcut: {},
    workspaces: { selected: "w_work" },
  };
  core.answer("settings", () => settings);
  core.answer("patchSettings", (body: unknown) => (settings = { ...settings, ...(body as object) }));
  core.answer("listReviews", { reviews: [], total: 0 });
  core.answer("projects", {
    projects: [],
    loose: [
      { repo: "acme/api", workspace_id: "w_work", sessions: 12, open_items: 1 },
      { repo: "acme/empty", workspace_id: "w_work", sessions: 0, open_items: 0, merged: ["empty", "old/empty"] },
      { repo: LONG, workspace_id: "w_work", sessions: 128, open_items: 112, prefix: "LONG" },
      { repo: "me/blog", workspace_id: "w_home", sessions: 1, open_items: 3 },
    ],
    workspaces: [
      { id: "w_work", name: "Work", default: true, notify: "all" },
      { id: "w_home", name: "Home", notify: "all" },
    ],
  });
});
afterEach(() => {
  cleanup();
  core.reset();
  forgetPages();
});

function App() {
  const [open, setOpen] = useState(true);
  const { pathname, search } = useLocation();
  const { selected } = useWorkspace();
  return (
    <>
      <output data-testid="at">{`${selected?.name} ${pathname}${search}`}</output>
      <SettingsDialog open={open} section="projects" onSection={() => {}} onClose={() => setOpen(false)} />
    </>
  );
}
const row = (repo: string) => page.getByTestId("project-repo").filter({ hasText: repo });
const link = (repo: string, name: string) => row(repo).getByRole("link", { name, exact: true });
const at = (text: string) => expect.poll(() => page.getByTestId("at").element().textContent).toBe(text);

test("a repository shows how many sessions and open items it has, and nothing for none", async () => {
  await render(<App />);
  await expect.element(link("acme/api", "12 sessions")).toBeVisible();
  await expect.element(link("acme/api", "1 open item")).toBeVisible();
  expect(row("acme/empty").getByRole("link").elements()).toHaveLength(0);
});

test("a count closes Settings and opens the page that lists what it counts", async () => {
  await render(<App />);
  await link("acme/api", "12 sessions").click();
  await at("Work /sessions?repo=acme%2Fapi");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

test("a count of a repository in another workspace selects that workspace", async () => {
  await render(<App />);
  await page.getByRole("tab", { name: /^Home/ }).click();
  await link("me/blog", "3 open items").click();
  await at("Home /items?repo=me%2Fblog");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

test("the counts go under a long repository name in a narrow window", async () => {
  await page.viewport(640, 720);
  await render(<App />);
  await expect.element(link(LONG, "128 sessions")).toBeVisible();
  const line = row(LONG).element();
  expect(line.scrollWidth).toBeLessThanOrEqual(line.clientWidth);
  const box = (selector: string) => line.querySelector(selector)!.getBoundingClientRect();
  expect(box(".project-counts").top).toBeGreaterThanOrEqual(box(".project-repo-name").bottom);
  // the name has the width of the row to itself
  expect(box(".project-repo-name").width).toBeGreaterThan(200);
});

test("a repository's menu merges it into the one the person picks", async () => {
  const moves = { items: 1, reviews: 0, sessions: 12, prefix: "API", new_prefix: "LONG" };
  core.answer("mergePreview", moves);
  core.answer("mergeRepo", moves);
  await render(<App />);
  await page.getByRole("button", { name: "acme/api actions" }).click();
  await page.getByRole("menuitem", { name: "Merge into repository…" }).click();
  const dialog = page.getByRole("dialog", { name: "Merge acme/api into another repository" });
  const move = dialog.getByRole("button", { name: "Move", exact: true });
  await expect.element(move).toBeDisabled();
  await dialog.getByRole("button", { name: "Repository to merge into" }).click();
  // every other repository, whatever its workspace
  await expect.element(page.getByRole("option", { name: "me/blog" })).toBeVisible();
  expect(page.getByRole("option", { name: "acme/api" }).elements()).toHaveLength(0);
  await page.getByRole("option", { name: LONG }).click();
  await expect.element(dialog).toMatchTextContent("They take the next LONG keys. The old API keys still find them");
  await expect.element(dialog).toMatchTextContent("12 sessions");
  await move.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(core.calls("mergeRepo")).toEqual([["acme/api", LONG]]);
});

test("a repository names those merged into it, and its menu gives a name back", async () => {
  core.answer("releaseRepoName", undefined);
  await render(<App />);
  await expect.element(row("acme/empty")).toMatchTextContent("Also known as empty, old/empty");
  await expect.element(row("acme/api")).not.toMatchTextContent("Also known as");
  // the filter finds it by an old name too
  await page.getByPlaceholder("Filter projects and repositories…").fill("old/");
  await expect.element(row("acme/empty")).toBeVisible();
  expect(row("acme/api").elements()).toHaveLength(0);
  await page.getByRole("button", { name: "acme/empty actions" }).click();
  await page.getByRole("menuitem", { name: "Stop using the name old/empty" }).click();
  await expect.poll(() => core.calls("releaseRepoName")).toEqual([["old/empty"]]);
});
