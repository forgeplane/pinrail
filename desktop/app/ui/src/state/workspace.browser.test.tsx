// Switching workspaces: each comes back on the page the person last had
// open in it, All workspaces keeps the page, and what a link opens stays
// open in the workspace it switches to.
import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { forgetPages } from "../lib/pageMemory";
import { core } from "../testing/core";
import { cleanup, render } from "../testing/render";
import { useWorkspace, useWorkspaceFollowsLinks } from "./workspace";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

const REPOS: Record<string, string> = { work: "acme/api", home: "me/blog" };

beforeEach(() => {
  let settings = {
    appearance: { theme: "system", text_size: "default", tables: "bordered", table_width: "fit" },
    sidebar: { open: true },
    notifications: {},
    shortcut: {},
    workspaces: { selected: "w_work" },
  };
  core.answer("settings", () => settings);
  core.answer("patchSettings", (body: unknown) => (settings = { ...settings, ...(body as object) }));
  core.answer("projects", {
    projects: [],
    loose: [
      { repo: REPOS.work, workspace_id: "w_work" },
      { repo: REPOS.home, workspace_id: "w_home" },
    ],
    workspaces: [
      { id: "w_work", name: "Work", default: true },
      { id: "w_home", name: "Home" },
    ],
  });
  // a session, a review or an item named after the workspace it is in
  const repo = (id: unknown) => REPOS[String(id).split("-")[0].toLowerCase()];
  core.answer("session", (_agent: unknown, id: unknown) => ({ session: { repo: repo(id) } }));
  core.answer("getReview", (id: unknown) => ({ origin: { repo: repo(id) } }));
  core.answer("item", (id: unknown) => ({ repo: repo(id) }));
});
afterEach(() => {
  cleanup();
  core.reset();
  forgetPages();
});

/** Opens an address, as a link in the app does. */
const go = (to: string) => window.dispatchEvent(new CustomEvent("test:go", { detail: to }));
const told = vi.fn();
function App() {
  const { pathname, search } = useLocation();
  const { workspaces, selected, select } = useWorkspace();
  const navigate = useNavigate();
  useEffect(() => {
    const listener = (event: Event) => void navigate((event as CustomEvent<string>).detail);
    window.addEventListener("test:go", listener);
    return () => window.removeEventListener("test:go", listener);
  }, [navigate]);
  useWorkspaceFollowsLinks(pathname, search, told);
  return (
    <>
      <output data-testid="at">{`${selected?.name ?? "All"} ${pathname}${search}`}</output>
      <button onClick={() => select(null)}>All</button>
      {workspaces.map((w) => (
        <button key={w.id} onClick={() => select(w.id)}>
          {w.name}
        </button>
      ))}
    </>
  );
}
const open = async (route: string) => {
  told.mockClear();
  await render(<App />, { route });
  await at(`Work ${route}`);
};
const at = (text: string) =>
  expect.poll(() => page.getByTestId("at").element().textContent, { timeout: 3000 }).toBe(text);
const pick = (name: string) => page.getByRole("button", { name, exact: true }).click();

test("each workspace comes back on the page last open in it", async () => {
  await open("/sessions/claude-code/work-1");
  // nothing was open in Home yet: the list the session is in
  await pick("Home");
  await at("Home /sessions");
  go("/reviews/home-1");
  await at("Home /reviews/home-1");
  await pick("Work");
  await at("Work /sessions/claude-code/work-1");
  await pick("Home");
  await at("Home /reviews/home-1");
  expect(told).not.toHaveBeenCalled();
});

test("a main page stays in a workspace with no page yet, without the other one's filters", async () => {
  await open("/items?q=deploy");
  await pick("Home");
  await at("Home /items");
  await pick("Work");
  await at("Work /items?q=deploy");
});

test("All workspaces keeps the page, and a workspace comes back on its own", async () => {
  await open("/items?q=deploy");
  await pick("All");
  await at("All /items?q=deploy");
  go("/sessions/claude-code/home-1");
  await at("All /sessions/claude-code/home-1");
  await pick("Work");
  await at("Work /items?q=deploy");
});

test("what a link opens in another workspace stays open, and the first one keeps its page", async () => {
  await open("/reviews/work-1");
  go("/items?open=HOME-1");
  await at("Home /items?open=HOME-1");
  expect(told).toHaveBeenCalledWith("Switched to Home");
  await pick("Work");
  await at("Work /reviews/work-1");
  await pick("Home");
  await at("Home /items?open=HOME-1");
});

test("the workspace picked stays when its last page has moved to another one", async () => {
  await open("/sessions/claude-code/work-1");
  await pick("Home");
  await at("Home /sessions");
  core.answer("session", { session: { repo: REPOS.home } });
  await pick("Work");
  await at("Work /sessions/claude-code/work-1");
  await new Promise((done) => setTimeout(done, 300));
  await at("Work /sessions/claude-code/work-1");
});
