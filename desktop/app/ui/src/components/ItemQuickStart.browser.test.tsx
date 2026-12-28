// The button in a work item's panel that starts an agent on the item at
// once, in a folder of the item's repository, with the item as its task, on
// this computer or on a server.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Host, HostAgent, StartableAgent } from "../api/runtime";
import { core } from "../testing/core";
import { itemDetail } from "../testing/items";
import { cleanup, render } from "../testing/render";
import { useToasts } from "../state/toasts";
import { ItemQuickStart } from "./ItemQuickStart";

const app = vi.hoisted(() => ({
  started: [] as Record<string, unknown>[],
  refused: null as string | null,
  // whether each read of the startable agents made the core check them now
  checks: [] as boolean[],
  hosts: [] as Host[],
  boxAgents: [] as HostAgent[],
  // the repositories of the folders the server box knows
  boxRepos: [] as string[],
  // holds the read of the server's folders until the test lets it go
  boxReads: Promise.resolve() as Promise<void>,
}));
vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));
// a start does not wait for the terminal's renderer to load and measure
vi.mock("./terminal/TerminalPane", async (real) => ({
  ...(await real<typeof import("./terminal/TerminalPane")>()),
  terminalPool: () => ({ gridFor: async () => ({ cols: 120, rows: 40 }) }),
}));
vi.mock("../api/runtime", async (real) => {
  const actual = await real<typeof import("../api/runtime")>();
  const agent = (id: string, name: string, preferred: boolean): StartableAgent => ({
    id,
    name,
    program: id,
    installed: true,
    version: "1.0.0",
    preferred,
    // Codex tells its session's id only once it is connected
    names_session: id !== "codex",
    reports: true,
  });
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      // a check made now finds an agent installed since the last one
      startable: async (fresh = false) => {
        app.checks.push(fresh);
        const kept = [agent("claude-code", "Claude Code", true), agent("codex", "Codex", false)];
        return fresh ? [...kept, agent("gemini", "Gemini CLI", false)] : kept;
      },
      hosts: async () => app.hosts,
      hostAgents: async () => app.boxAgents,
      hostFolders: async (_host: string, path: string) =>
        path === "~" || path === "~/"
          ? { path: "/home/p", folders: ["code", "music"] }
          : { path: path.replace("~", "/home/p").replace(/\/$/, ""), folders: ["app", "tools"] },
      recentFolders: async (host?: string) => {
        if (host) {
          await app.boxReads;
          return app.boxRepos.map((repo) => ({
            folder: `/srv/${repo.split("/")[1]}`,
            repo,
            branch: "main",
            exists: true,
            used_at: "",
          }));
        }
        return [
          { folder: "/work/api", repo: "acme/api", branch: "main", exists: true, used_at: "" },
          { folder: "/work/app", repo: "acme/app", branch: "main", exists: true, used_at: "" },
          { folder: "/work/app-login", repo: "acme/app", branch: "fix/login", exists: true, used_at: "" },
        ];
      },
      start: async (body: Record<string, unknown>) => {
        app.started.push(body);
        return {
          run: {},
          session: { agent: String(body.agent), id: "ses_01NEW", agent_session: null },
          ...(app.refused ? { claim_refused: app.refused } : {}),
        };
      },
    },
  };
});

afterEach(() => {
  cleanup();
  core.reset();
  app.started = [];
  app.refused = null;
  app.checks = [];
  app.hosts = [];
  app.boxAgents = [];
  app.boxRepos = [];
  app.boxReads = Promise.resolve();
});

/** The toasts, which the app's layout draws. */
function Toasts() {
  return (
    <output data-testid="toasts">
      {useToasts()
        .toasts.map((t) => t.text)
        .join(" | ")}
    </output>
  );
}

const item = itemDetail({ title: "Fix the login", number: 7, body: "The redirect loops after a sign-in." });

test("starts the preferred agent on the item, in the latest folder of its repository", async () => {
  await render(<ItemQuickStart item={item} />);
  const start = page.getByRole("button", { name: "Start Claude Code" });
  await expect.element(start).toBeVisible();
  await userEvent.click(start);
  await expect.poll(() => app.started.length).toBe(1);
  expect(app.started[0]).toMatchObject({
    agent: "claude-code",
    folder: "/work/app",
    item: "ACME-7",
    task: "# ACME-7 Fix the login\n\nThe redirect loops after a sign-in.",
  });
});

test("the menu changes the agent and the folder without starting", async () => {
  await render(<ItemQuickStart item={item} />);
  await userEvent.click(page.getByRole("button", { name: "Choose the agent and the folder" }));
  await userEvent.click(page.getByRole("menuitem", { name: /Codex/ }));
  await expect.element(page.getByRole("button", { name: "Start Codex" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Choose the agent and the folder" }));
  // only the folders of the item's repository are offered
  await expect.element(page.getByRole("menuitem", { name: /api/ })).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("menuitem", { name: /app-login/ }));
  expect(app.started).toEqual([]);
  await userEvent.click(page.getByRole("button", { name: "Start Codex" }));
  await expect.poll(() => app.started[0]).toMatchObject({ agent: "codex", folder: "/work/app-login" });
});

test("says why the new session could not claim the item", async () => {
  app.refused = "ACME-7 is on hold";
  await render(
    <>
      <ItemQuickStart item={item} />
      <Toasts />
    </>,
  );
  await userEvent.click(page.getByRole("button", { name: "Start Claude Code" }));
  await expect
    .element(page.getByTestId("toasts"))
    .toHaveTextContent("Claude Code started, but it could not claim ACME-7: ACME-7 is on hold");
});

test("shows the agents as last found, and looks for new ones only when its menu opens", async () => {
  await render(<ItemQuickStart item={item} />);
  await expect.element(page.getByRole("button", { name: "Start Claude Code" })).toBeVisible();
  await new Promise((resolve) => setTimeout(resolve, 100));
  // drawn, as for each item walked through on Work items: no check now
  expect(app.checks).toEqual([false]);
  await userEvent.click(page.getByRole("button", { name: "Choose the agent and the folder" }));
  await expect.element(page.getByRole("menuitem", { name: /Gemini CLI/ })).toBeVisible();
  expect(app.checks).toEqual([false, true]);
});

/** This computer and two servers: box, which is connected and has Claude
 *  Code and an unconnected Codex, and attic, which cannot be reached. */
function withServers(...repos: string[]) {
  const base = { target: null, created_at: "2026-12-15T00:00:00Z", last_seen_at: null };
  const found = ["claude-code", "codex"].map((id) => ({ id, label: id, path: `/usr/bin/${id}` }));
  app.hosts = [
    { ...base, id: "local", name: "This computer", kind: "local", link: { enabled: true, state: "ready" } },
    {
      ...base,
      id: "h_box",
      name: "box",
      kind: "ssh",
      link: {
        enabled: true,
        state: "logged_in",
        install: "current",
        connection: { enabled: true, state: "ready" },
        probe: { system: "Linux", supported: true, home: "/home/p", agents: found },
      },
    },
    { ...base, id: "h_attic", name: "attic", kind: "ssh", link: { enabled: true, state: "unreachable" } },
  ] as unknown as Host[];
  app.boxAgents = [
    { id: "claude-code", name: "Claude Code", found: true, skill: "", state: "connected" },
    { id: "codex", name: "Codex", found: true, skill: "", state: "absent" },
  ];
  app.boxRepos = repos;
}

const openMenu = () =>
  userEvent.click(page.getByRole("button", { name: "Choose the host, the agent and the folder", exact: true }));
const entry = (name: string | RegExp) => page.getByRole("menuitem", { name });

test("the item starts on the server chosen, in a folder of its repository there", async () => {
  withServers("acme/api", "acme/app");
  await render(
    <>
      <ItemQuickStart item={item} />
      <Toasts />
    </>,
  );
  await openMenu();
  // a server that is not connected cannot be chosen, and says why
  await expect.element(entry(/attic/)).toBeDisabled();
  await expect.element(entry(/attic/)).toMatchTextContent("not connected");
  await expect.element(entry(/attic/)).toHaveAttribute("title", "attic cannot be reached");
  await userEvent.click(entry("box"));
  // the menu stays open, with the agents and the repository's folders there
  await expect.element(entry(/Gemini/)).not.toBeInTheDocument();
  await expect.element(entry(/Codex/)).toBeDisabled();
  await expect.element(entry(/app-login/)).not.toBeInTheDocument();
  await expect.element(entry(/^api/)).not.toBeInTheDocument();
  await userEvent.click(entry(/^app/));
  await userEvent.click(page.getByRole("button", { name: "Start Claude Code on box", exact: true }));
  await expect.poll(() => app.started.length).toBe(1);
  expect(app.started[0]).toMatchObject({ host: "h_box", agent: "claude-code", folder: "/srv/app", item: "ACME-7" });
  await expect.element(page.getByTestId("toasts")).toMatchTextContent("Started Claude Code on box for ACME-7");
  // the next start is on this computer again
  await expect.element(page.getByRole("button", { name: "Start Claude Code", exact: true })).toBeVisible();
});

test("without a known folder on the server, Start asks for one there and then starts", async () => {
  withServers("acme/api");
  await render(<ItemQuickStart item={item} />);
  await openMenu();
  await userEvent.click(entry("box"));
  await expect.element(entry("Choose a folder…")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  const start = page.getByRole("button", { name: "Start Claude Code on box…" });
  await userEvent.click(start);
  // Escape closes the field and starts nothing
  const field = page.getByRole("combobox", { name: "Folder" });
  await expect.element(page.getByRole("option", { name: "/home/p/code" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(field).not.toBeInTheDocument();
  expect(app.started).toEqual([]);
  // what is typed continues the home folder's path
  await userEvent.click(start);
  await expect.element(field).toHaveFocus();
  await userEvent.keyboard("code/ap");
  await userEvent.click(page.getByRole("option", { name: "/home/p/code/app" }));
  await expect.poll(() => app.started.length).toBe(1);
  expect(app.started[0]).toMatchObject({ host: "h_box", folder: "/home/p/code/app" });
});

test("a folder chosen from the menu on the server only sets the folder", async () => {
  withServers("acme/app");
  await render(<ItemQuickStart item={item} />);
  await openMenu();
  await userEvent.click(entry("box"));
  await userEvent.click(entry("Choose a folder…"));
  await userEvent.click(page.getByRole("option", { name: "/home/p/music" }));
  await openMenu();
  await expect.element(entry("music")).toBeVisible();
  expect(app.started).toEqual([]);
  // it is no folder of this computer
  await userEvent.click(entry("This computer"));
  await expect.element(entry("music")).not.toBeInTheDocument();
});

test("nothing starts on a server until its agents and folders are read", async () => {
  withServers("acme/app");
  let go!: () => void;
  app.boxReads = new Promise((resolve) => (go = resolve));
  await render(<ItemQuickStart item={item} />);
  await openMenu();
  await userEvent.click(entry("box"));
  await expect.element(entry("Reading box…")).toBeVisible();
  const start = page.getByRole("button", { name: "Start Claude Code on box", exact: true });
  await expect.element(start).toBeDisabled();
  go();
  await expect.element(start).toBeEnabled();
});
