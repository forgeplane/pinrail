// The Start an agent dialog for an agent that tells Pinrail its session
// only through its hooks: it asks to connect the agent before it starts one,
// and opens the session as soon as the start answers.
import { useLocation } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import { textOf } from "./PillField";
import { page, userEvent } from "vitest/browser";
import type { Host, HostAgent, StartableAgent } from "../api/runtime";
import { core } from "../testing/core";
import { cleanup, render } from "../testing/render";
import { workItem } from "../testing/items";
import { NewSession } from "./NewSession";
import { QuickAddDialog } from "./QuickAddDialog";

const app = vi.hoisted(() => ({
  agents: [] as StartableAgent[],
  // what a check made afresh finds, when it differs from the kept list
  fresh: null as StartableAgent[] | null,
  invoked: [] as [string, unknown][],
  started: [] as unknown[],
  hosts: [] as Host[],
  /** the agents on the server h_box, with their connections */
  boxAgents: [] as HostAgent[],
  connectedOnBox: [] as string[],
}));
vi.mock("../api/client", async (real) => ({
  ...(await import("../testing/core")).fakeClient(await real()),
  inTauri: () => true,
}));
vi.mock("../api/runtime", async (real) => {
  const actual = await real<typeof import("../api/runtime")>();
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      startable: async (fresh = false) => ((fresh && app.fresh) || app.agents).map((a) => ({ ...a })),
      recentFolders: async (host?: string) =>
        host ? [] : [{ folder: "/work/api", repo: "acme/api", branch: "main", exists: true }],
      hosts: async () => app.hosts,
      hostAgents: async () => app.boxAgents,
      connectHostAgent: async (_host: string, id: string) => {
        app.connectedOnBox.push(id);
        app.boxAgents = app.boxAgents.map((a) => (a.id === id ? { ...a, state: "connected" as const } : a));
        return app.boxAgents;
      },
      hostFolders: async (_host: string, path: string) => {
        if (path === "~") return { path: "C:\\Users\\p", parent: "C:\\Users", folders: ["code", "notes"] };
        if (path === "~/") return { path: "/home/p", parent: "/home", folders: ["code", "notes"] };
        if (path === "~\\") return { path: "C:\\Users\\p", parent: "C:\\Users", folders: ["code", "notes"] };
        if (path === "\\") return { path: "", parent: null, folders: ["C:\\", "D:\\"] };
        throw new Error(`no listing of ${path}`);
      },
      // the session is Pinrail's at once; the agent names its own later
      start: async (body: unknown) => {
        app.started.push(body);
        return { run: {}, session: { agent: "antigravity", id: "ses_01NEW", agent_session: null } };
      },
    },
  };
});
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: async (options: unknown) => {
    app.invoked.push(["dialog.open", options]);
    return "/work/picked";
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: unknown) => {
    app.invoked.push([command, args]);
    // connected, its hooks are on from now on
    if (command === "connect_agent") app.agents = app.agents.map((a) => ({ ...a, reports: true }));
    return [];
  },
}));

afterEach(() => {
  cleanup();
  core.reset();
  app.invoked = [];
  app.started = [];
  app.fresh = null;
  app.hosts = [];
  app.boxAgents = [];
  app.connectedOnBox = [];
  sessionStorage.clear();
});

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

const agent = (
  id: string,
  name: string,
  names_session: boolean,
  reports: boolean | null,
  installs: StartableAgent["installs"] = "hooks",
): StartableAgent => ({
  id,
  name,
  program: id,
  installed: true,
  version: "1.0.0",
  preferred: true,
  names_session,
  reports,
  installs,
});

const startButton = () => page.getByRole("button", { name: "Start", exact: true });

test("an agent that names its session only in its hooks starts once it is connected", async () => {
  app.agents = [agent("antigravity", "Antigravity CLI", false, false)];
  await render(<NewSession />);
  await expect
    .element(page.getByText("Connect Antigravity CLI to start it from Pinrail", { exact: false }))
    .toBeVisible();
  await expect.element(startButton()).toBeDisabled();

  await userEvent.click(page.getByRole("button", { name: "Connect Antigravity CLI" }));
  expect(app.invoked.filter(([command]) => command === "connect_agent")).toEqual([
    ["connect_agent", { id: "antigravity" }],
  ]);
  await expect.element(page.getByText(/to start it from Pinrail/)).not.toBeInTheDocument();
  await expect.element(startButton()).toBeEnabled();
});

test("an agent whose session Pinrail names starts unconnected, and offers to connect it", async () => {
  app.agents = [agent("grok", "Grok CLI", true, false)];
  await render(<NewSession />);
  await expect.element(startButton()).toBeEnabled();
  await expect.element(page.getByText(/to start it from Pinrail/)).not.toBeInTheDocument();
  // what connecting adds, without holding the start back
  const offer = page.getByTestId("new-session-reports-offer");
  await expect
    .element(offer.getByText("Connect Grok CLI to see its turns, prompts and replies in its session."))
    .toBeVisible();
  await userEvent.click(offer.getByRole("button", { name: "Connect Grok CLI" }));
  expect(app.invoked.filter(([command]) => command === "connect_agent")).toEqual([["connect_agent", { id: "grok" }]]);
  await expect.element(offer).not.toBeInTheDocument();
  await expect.element(startButton()).toBeEnabled();
});

test("an agent installed since the kept check can be chosen once the fresh one answers", async () => {
  app.agents = [{ ...agent("grok", "Grok CLI", true, true), installed: false, version: null }];
  app.fresh = [agent("grok", "Grok CLI", true, true)];
  await render(<NewSession />);
  await expect.element(startButton()).toBeEnabled();
});

test("a connected agent is offered nothing", async () => {
  app.agents = [agent("grok", "Grok CLI", true, true)];
  await render(<NewSession />);
  await expect.element(startButton()).toBeEnabled();
  await expect.element(page.getByTestId("new-session-reports-offer")).not.toBeInTheDocument();
});

test("a start opens its session at once, before the agent names it", async () => {
  app.agents = [agent("antigravity", "Antigravity CLI", false, true)];
  await render(
    <>
      <NewSession />
      <Where />
    </>,
    { route: "/new" },
  );
  await expect.element(startButton()).toBeEnabled();
  await userEvent.click(startButton());
  await expect.element(page.getByTestId("where")).toHaveTextContent("/sessions/antigravity/ses_01NEW");
  expect(app.started).toEqual([expect.objectContaining({ agent: "antigravity", folder: "/work/api" })]);
});

test("Enter in the first message starts the session with that message", async () => {
  app.agents = [agent("antigravity", "Antigravity CLI", false, true)];
  await render(<NewSession />, { route: "/new" });
  await expect.element(startButton()).toBeEnabled();
  await userEvent.click(page.getByRole("textbox", { name: "First message" }));
  await userEvent.keyboard("Fix the login{Enter}");
  await expect.poll(() => app.started).toEqual([expect.objectContaining({ task: "Fix the login" })]);
});

test("Shift+Enter in the first message starts a new line", async () => {
  app.agents = [agent("antigravity", "Antigravity CLI", false, true)];
  await render(<NewSession />, { route: "/new" });
  await expect.element(startButton()).toBeEnabled();
  const message = page.getByRole("textbox", { name: "First message" });
  await userEvent.click(message);
  await userEvent.keyboard("Fix the login{Shift>}{Enter}{/Shift}on Safari");
  await expect.poll(() => textOf(message.element())).toBe("Fix the login\non Safari");
  expect(app.started).toEqual([]);
});

test("⌘Enter in the quick add dialog adds the item and starts no session", async () => {
  app.agents = [agent("antigravity", "Antigravity CLI", false, true)];
  core.answer("projects", { projects: [], loose: [{ repo: "acme/app" }] });
  core.answer("items", { items: [] });
  core.answer("addItem", (body: unknown) => workItem({ title: (body as { title: string }).title, number: 1 }));
  await render(
    <>
      <NewSession />
      <QuickAddDialog onClose={() => {}} />
      <Where />
    </>,
    { route: "/new" },
  );
  await expect.element(startButton()).toBeEnabled();
  const title = page.getByRole("dialog", { name: "Add a work item" }).getByRole("textbox").first();
  await userEvent.click(title);
  await userEvent.keyboard("Fix the login");
  await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
  await expect.poll(() => core.calls("addItem")).toHaveLength(1);
  expect(app.started).toEqual([]);
  await expect.element(page.getByTestId("where")).toHaveTextContent("/new");
});

test("the agent picker says which arguments the agent starts with", async () => {
  core.answer("settings", {
    appearance: { theme: "system" },
    sidebar: { open: true },
    notifications: { enabled: true, paused_until: null, sound: true, muted_plugins: [] },
    shortcut: { global: "", global_opens: "oldest" },
    plugins: {},
    port: 4747,
    agents: { auto_update: true, args: { grok: "--model grok-5 --yolo" } },
  });
  app.agents = [agent("grok", "Grok CLI", true, true)];
  await render(<NewSession />);
  await userEvent.hover(page.getByRole("button", { name: "Agent: Grok CLI" }));
  await expect
    .element(page.getByRole("tooltip"))
    .toHaveTextContent("Starts with --model grok-5 --yolo, from Settings › Agents");
});

test("the message, agent and folder are kept after leaving the page, until the session starts", async () => {
  app.agents = [agent("grok", "Grok CLI", true, true), agent("antigravity", "Antigravity CLI", false, true)];
  await render(<NewSession />, { route: "/new" });
  await expect.element(startButton()).toBeEnabled();
  await userEvent.click(page.getByRole("textbox", { name: "First message" }));
  await userEvent.keyboard("Fix the login");
  await userEvent.click(page.getByRole("button", { name: "Agent: Grok CLI" }));
  await userEvent.click(page.getByRole("menuitem", { name: /Antigravity CLI/ }));
  await userEvent.click(page.getByRole("button", { name: "Folder: /work/api" }));
  await userEvent.keyboard("/work/web{Enter}");

  // another page, then back
  cleanup();
  await render(<NewSession />, { route: "/new" });
  await expect.poll(() => textOf(page.getByRole("textbox", { name: "First message" }).element())).toBe("Fix the login");
  await expect.element(page.getByRole("button", { name: "Agent: Antigravity CLI" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Folder: /work/web" })).toBeVisible();

  await userEvent.click(startButton());
  await expect
    .poll(() => app.started)
    .toEqual([expect.objectContaining({ agent: "antigravity", folder: "/work/web", task: "Fix the login" })]);
  cleanup();
  await render(<NewSession />, { route: "/new" });
  await expect.element(page.getByRole("button", { name: "Agent: Grok CLI" })).toBeVisible();
  await expect.poll(() => textOf(page.getByRole("textbox", { name: "First message" }).element())).toBe("");
  await expect.element(page.getByRole("button", { name: "Folder: /work/api" })).toBeVisible();
});

test("Choose a folder… in the folder list opens the system's folder dialog and uses its folder", async () => {
  app.agents = [agent("grok", "Grok CLI", true, true)];
  await render(<NewSession />, { route: "/new" });
  await userEvent.click(page.getByRole("button", { name: "Folder: /work/api" }));
  await userEvent.click(page.getByRole("button", { name: "Choose a folder…" }));
  await expect.element(page.getByRole("button", { name: "Folder: /work/picked" })).toBeVisible();
  expect(app.invoked.filter(([command]) => command === "dialog.open")).toHaveLength(1);
});

test("files pasted and dropped in the first message start with the session", async () => {
  app.agents = [agent("antigravity", "Antigravity CLI", false, true)];
  core.answer("stageFile", (_draft: unknown, file: unknown) => {
    const name = (file as File).name.replaceAll(" ", "-");
    return { name, path: `/data/sessions/.staged/d/${name}` };
  });
  await render(<NewSession />, { route: "/new" });
  await expect.element(startButton()).toBeEnabled();
  const field = page.getByRole("textbox", { name: "First message" }).element();

  const pasted = new DataTransfer();
  pasted.items.add(new File(["png"], "screen shot.png", { type: "image/png" }));
  field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: pasted, bubbles: true, cancelable: true }));
  const dropped = new DataTransfer();
  dropped.items.add(new File(["# Notes"], "notes.md", { type: "text/markdown" }));
  field.dispatchEvent(new DragEvent("drop", { dataTransfer: dropped, bubbles: true, cancelable: true }));
  const files = page.getByRole("list", { name: "Attached files" });
  await expect.element(files.getByText("screen-shot.png")).toBeVisible();
  await expect.element(files.getByText("notes.md")).toBeVisible();
  await page.getByRole("button", { name: "Remove notes.md" }).click();

  await userEvent.click(page.getByRole("textbox", { name: "First message" }));
  await userEvent.keyboard("What is wrong here?{Enter}");
  await expect.poll(() => app.started.length).toBe(1);
  const [draft] = core.calls("stageFile")[0];
  expect(app.started[0]).toEqual(
    expect.objectContaining({ task: "What is wrong here?", files: { draft, names: ["screen-shot.png"] } }),
  );
});

/** This computer, and the server box, connected, where only `found` were
 *  found, a Windows server when `windows` is set. */
function withBox(found: string[], windows = false) {
  const link = { enabled: true, state: "ready" } as Host["link"];
  const base = { target: null, created_at: "2026-12-15T00:00:00Z", last_seen_at: null };
  app.hosts = [
    { ...base, id: "local", name: "This computer", kind: "local", link },
    {
      ...base,
      id: "h_box",
      name: "box",
      kind: "ssh",
      target: "p@box",
      link: {
        enabled: true,
        state: "logged_in",
        install: "current",
        connection: { enabled: true, state: "ready" },
        probe: {
          system: windows ? "Windows" : "Linux",
          arch: "x86_64",
          supported: true,
          user: "p",
          home: windows ? "C:\\Users\\p" : "/home/p",
          host_version: "0.9.0",
          pinrail_path: "/home/p/.local/bin/pinrail",
          pinrail_version: "0.9.0",
          linger: true,
          tailscale: [],
          agents: found.map((id) => ({ id, label: id, path: `/usr/bin/${id}` })),
        },
      },
    } as Host,
  ];
}

test("a session starts on a server, in a folder typed there, with an agent the server has", async () => {
  app.agents = [agent("codex", "Codex", true, true), agent("claude-code", "Claude Code", true, true)];
  app.boxAgents = [{ id: "claude-code", name: "Claude Code", found: true, skill: "", state: "connected" }];
  withBox(["claude-code"]);
  await render(<NewSession />);
  await userEvent.click(page.getByRole("button", { name: "Host: This computer" }));
  await userEvent.click(page.getByRole("menuitem", { name: "box" }));
  // the server's home folder, and the agent it has
  await expect.element(page.getByRole("heading", { name: /in p on box/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Agent: Claude Code" })).toBeVisible();
  // files go to the server with the start
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Folder: /home/p" }));
  await expect.element(page.getByRole("button", { name: "Choose a folder…" })).not.toBeInTheDocument();
  await userEvent.type(page.getByRole("combobox", { name: "Folder" }), "~/co");
  await userEvent.click(page.getByRole("option", { name: "/home/p/code" }));
  await expect.element(page.getByRole("heading", { name: /in code on box/ })).toBeVisible();

  await userEvent.click(startButton());
  await vi.waitFor(() => expect(app.started).toHaveLength(1));
  expect(app.started[0]).toMatchObject({ host: "h_box", folder: "/home/p/code", agent: "claude-code" });
});

test("a folder on a Windows server is typed with backslashes, from a drive or the home folder", async () => {
  app.agents = [agent("claude-code", "Claude Code", true, true)];
  app.boxAgents = [{ id: "claude-code", name: "Claude Code", found: true, skill: "", state: "connected" }];
  withBox(["claude-code"], true);
  await render(<NewSession />);
  await userEvent.click(page.getByRole("button", { name: "Host: This computer" }));
  await userEvent.click(page.getByRole("menuitem", { name: "box" }));
  await userEvent.click(page.getByRole("button", { name: "Folder: C:\\Users\\p" }));
  const typed = page.getByRole("combobox", { name: "Folder" });
  // the drives, from the root
  await userEvent.type(typed, "\\");
  await expect.element(page.getByRole("option", { name: "D:\\", exact: true })).toBeVisible();
  await userEvent.clear(typed);
  await userEvent.type(typed, "~\\co");
  await userEvent.click(page.getByRole("option", { name: "C:\\Users\\p\\code" }));
  await expect.element(page.getByRole("heading", { name: /in code on box/ })).toBeVisible();

  await userEvent.click(startButton());
  await vi.waitFor(() => expect(app.started).toHaveLength(1));
  expect(app.started[0]).toMatchObject({ host: "h_box", folder: "C:\\Users\\p\\code" });
});

test("a session starts on a server paired with a code, with the agents and the home folder it reports", async () => {
  app.agents = [agent("codex", "Codex", true, true), agent("claude-code", "Claude Code", true, true)];
  app.boxAgents = [
    { id: "codex", name: "Codex", found: false, skill: "", state: "absent" },
    { id: "claude-code", name: "Claude Code", found: true, skill: "", state: "connected" },
  ];
  withBox([]);
  // it has no SSH, and so no probe
  const link = { enabled: true, state: "paired", connection: { enabled: true, state: "ready" } } as Host["link"];
  app.hosts = app.hosts.map((h) =>
    h.id === "h_box" ? { ...h, kind: "direct", target: null, system: "windows", link } : h,
  );
  await render(<NewSession />);
  await userEvent.click(page.getByRole("button", { name: "Host: This computer" }));
  await userEvent.click(page.getByRole("menuitem", { name: "box" }));
  await userEvent.click(page.getByRole("button", { name: "Folder: C:\\Users\\p" }));
  await userEvent.type(page.getByRole("combobox", { name: "Folder" }), "~\\co");
  await userEvent.click(page.getByRole("option", { name: "C:\\Users\\p\\code" }));
  await userEvent.click(startButton());
  await vi.waitFor(() => expect(app.started).toHaveLength(1));
  expect(app.started[0]).toMatchObject({ host: "h_box", folder: "C:\\Users\\p\\code", agent: "claude-code" });
});

test("an agent that reports only through its hooks is connected on the server it starts on", async () => {
  app.agents = [agent("antigravity", "Antigravity CLI", false, true)];
  app.boxAgents = [{ id: "antigravity", name: "Antigravity CLI", found: true, skill: "", state: "absent" }];
  withBox(["antigravity"]);
  await render(<NewSession />);
  await userEvent.click(page.getByRole("button", { name: "Host: This computer" }));
  await userEvent.click(page.getByRole("menuitem", { name: "box" }));
  await expect.element(startButton()).toBeDisabled();
  await userEvent.click(page.getByRole("button", { name: "Connect Antigravity CLI" }));
  expect(app.connectedOnBox).toEqual(["antigravity"]);
  await expect.element(startButton()).toBeEnabled();
});

test("without servers, the page offers no host choice", async () => {
  app.agents = [agent("claude-code", "Claude Code", true, true)];
  await render(<NewSession />);
  await expect.element(page.getByRole("button", { name: "Agent: Claude Code" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /^Host:/ })).not.toBeInTheDocument();
});

test("No folder starts a chat, and is kept until the session starts", async () => {
  app.agents = [agent("claude-code", "Claude Code", true, true)];
  const first = await render(<NewSession />);
  await userEvent.click(page.getByRole("button", { name: "Folder: /work/api" }));
  await userEvent.click(page.getByRole("option", { name: /^No folder/ }));
  await expect.element(page.getByRole("heading")).toHaveTextContent("What should Claude Code work on?");
  await first.unmount();

  await render(<NewSession />);
  await expect.element(page.getByRole("button", { name: "Folder: none" })).toBeVisible();
  await userEvent.click(startButton());
  await expect.poll(() => app.started.length).toBe(1);
  expect(app.started[0]).toMatchObject({ agent: "claude-code", chat: true });
  expect(app.started[0]).not.toHaveProperty("folder");
});

test("a filter for a folder does not choose No folder", async () => {
  app.agents = [agent("claude-code", "Claude Code", true, true)];
  await render(<NewSession />);
  await userEvent.click(page.getByRole("button", { name: "Folder: /work/api" }));
  const none = page.getByRole("option", { name: /^No folder/ });
  await expect.element(none).toBeVisible();
  await userEvent.keyboard("w");
  await expect.element(none).not.toBeInTheDocument();
  await userEvent.keyboard("{Backspace}o");
  await expect.element(none).not.toBeInTheDocument();
  await userEvent.keyboard("{Backspace}no f");
  await expect.element(none).toBeVisible();
});

test("the folder list is filtered by the folder's repository too", async () => {
  app.agents = [agent("claude-code", "Claude Code", true, true)];
  await render(<NewSession />);
  await userEvent.click(page.getByRole("button", { name: "Folder: /work/api" }));
  const folder = page.getByRole("option", { name: /^\/work\/api/ });
  await userEvent.keyboard("Acme/");
  await expect.element(folder).toBeVisible();
  await userEvent.keyboard("x");
  await expect.element(folder).not.toBeInTheDocument();
});

test("a chat starts on a server", async () => {
  app.agents = [agent("claude-code", "Claude Code", true, true)];
  app.boxAgents = [{ id: "claude-code", name: "Claude Code", found: true, skill: "", state: "connected" }];
  withBox(["claude-code"]);
  await render(<NewSession />);
  await userEvent.click(page.getByRole("button", { name: "Host: This computer" }));
  await userEvent.click(page.getByRole("menuitem", { name: "box" }));
  await userEvent.click(page.getByRole("button", { name: "Folder: /home/p" }));
  await userEvent.click(page.getByRole("option", { name: /^No folder/ }));
  await expect.element(page.getByRole("heading", { name: "What should Claude Code do on box?" })).toBeVisible();
  await userEvent.click(startButton());
  await expect.poll(() => app.started.length).toBe(1);
  expect(app.started[0]).toMatchObject({ host: "h_box", chat: true });
  expect(app.started[0]).not.toHaveProperty("folder");
});
