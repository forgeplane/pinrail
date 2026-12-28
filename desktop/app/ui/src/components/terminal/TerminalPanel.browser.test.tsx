// The terminal panel: its tabs, opening a terminal in the page's folder,
// and closing one. The runtime's answers and the terminal's view are stood
// in for here.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { ApiError } from "../../api/client";
import type { Shell } from "../../api/runtime";
import type { Notice } from "../../api/types";
import { usePageFolder } from "../../lib/pageFolder";
import { openTerminal } from "../../lib/shells";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { showTerminal } from "../../lib/shells";
import { TerminalPanel, useTerminalPanelHeight } from "./TerminalPanel";
import { useShells } from "./useShells";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));
const app = vi.hoisted(() => ({
  shells: [] as unknown[],
  recent: [] as unknown[],
  hosts: [] as unknown[],
  openShell: vi.fn(),
  closeShell: vi.fn(),
}));
vi.mock("../../api/runtime", async (real) => {
  const actual = await real<typeof import("../../api/runtime")>();
  const runtime = {
    ...actual.runtime,
    shells: async () => structuredClone(app.shells),
    openShell: app.openShell,
    closeShell: app.closeShell,
    recentFolders: async () => app.recent,
    hosts: async () => app.hosts,
  };
  return { ...actual, runtime };
});
vi.mock("./TerminalPane", () => ({
  terminalPool: () => ({ gridFor: async () => ({ cols: 100, rows: 10 }) }),
  TerminalPane: ({ terminal, onExit }: { terminal: string; onExit: (exit: { code: number }) => void }) => (
    <div>
      <p>{`showing ${terminal}`}</p>
      <button onClick={() => onExit({ code: 0 })}>exit 0</button>
      <button onClick={() => onExit({ code: 1 })}>exit 1</button>
    </div>
  ),
}));

const shell = (terminal: string, change: Partial<Shell> = {}): Shell => ({
  terminal: `local:${terminal}`,
  host: "local",
  folder: `/work/${terminal}`,
  repo: null,
  started_at: `2026-12-19T10:00:00.${terminal.charCodeAt(0)}Z`,
  program: { pid: 1, name: "zsh", args: ["-zsh"] },
  busy: false,
  ...change,
});

/** The core's terminals change, and it says so. */
function become(...shells: Shell[]) {
  app.shells = shells;
  core.notice({ event_id: 0, kind: "shells_changed" } as Notice);
}

function Window({ folder }: { folder?: string }) {
  usePageFolder(folder ? { folder, repo: "acme/api" } : null);
  const size = useTerminalPanelHeight();
  const terminals = useShells(() => ({ width: 800, height: 200 }));
  return (
    <>
      <main className="app-main" tabIndex={-1} />
      <button onClick={terminals.toggle}>toggle</button>
      <button onClick={() => void terminals.create()}>new</button>
      {terminals.shown ? <TerminalPanel terminals={terminals} size={size} /> : null}
    </>
  );
}

const tabs = page.getByRole("tab");
const panel = page.getByRole("region", { name: "Terminals" });
const button = (name: string) => page.getByRole("button", { name, exact: true });

beforeEach(() => {
  app.shells = [];
  app.recent = [];
  app.hosts = [];
  app.openShell.mockImplementation(async (body: { folder?: string }) => {
    // each terminal has a name of its own, as the core gives it
    const opened = shell(`n${app.shells.length || ""}`, { folder: body.folder ?? "/home/me" });
    app.shells = [...app.shells, opened];
    return opened;
  });
  app.closeShell.mockImplementation(async (terminal: string) => {
    app.shells = (app.shells as Shell[]).filter((s) => s.terminal !== terminal);
  });
});
afterEach(() => {
  cleanup();
  core.reset();
  localStorage.clear();
  vi.clearAllMocks();
});

// a click alone can take seconds while the computer is busy
const SLOW = { timeout: 10_000 };

test("opens on the running terminals, with the folder or the program in each tab", async () => {
  app.shells = [shell("a"), shell("b", { busy: true, program: { pid: 2, name: "npm", args: ["npm", "run", "dev"] } })];
  await render(<Window />);
  await expect.element(panel).not.toBeInTheDocument();
  // the list is read as the window connects
  await vi.waitFor(async () => {
    await button("toggle").click();
    await expect.element(tabs.first(), { timeout: 200 }).toHaveTextContent("a");
  }, SLOW);
  await expect.element(tabs.nth(1)).toHaveTextContent("npm run dev");
  expect(app.openShell).not.toHaveBeenCalled();
  await tabs.first().click();
  await expect.element(page.getByText("showing local:a")).toBeVisible();
  // the shell moved to another folder, and the other program ended
  become(shell("a", { program: { pid: 1, name: "zsh", args: ["-zsh"], cwd: "/work/docs" } }), shell("b"));
  await expect.element(tabs.first()).toHaveTextContent("docs");
  await expect.element(tabs.nth(1)).toHaveTextContent("b");
});

test("a terminal on a server has the server's icon in its tab", async () => {
  app.hosts = [
    { id: "local", name: "Mac", kind: "local", link: {} },
    { id: "build", name: "build", kind: "ssh", icon: "gpu", system: "linux", link: {} },
  ];
  app.shells = [shell("a"), shell("b", { host: "build", terminal: "build:b" })];
  await render(<Window />);
  await vi.waitFor(async () => {
    await button("toggle").click();
    await expect.element(tabs.nth(1), { timeout: 200 }).toBeVisible();
  }, SLOW);
  const icons = () => tabs.elements().map((tab) => tab.querySelector(".host-icon")?.getAttribute("data-icon"));
  await expect.poll(icons).toEqual([undefined, "gpu"]);
});

test("with no terminal, opens one in the page's folder", async () => {
  await render(<Window folder="/work/acme-api" />);
  await button("toggle").click();
  await expect.element(tabs).toHaveTextContent("acme-api");
  expect(app.openShell).toHaveBeenCalledWith(
    expect.objectContaining({ folder: "/work/acme-api", repo: "acme/api", cols: 100, rows: 10 }),
  );
});

test("opens in the home folder when the page's folder is gone", async () => {
  const opens = app.openShell.getMockImplementation()!;
  app.openShell.mockImplementation(async (body: { folder?: string }) => {
    if (body.folder) throw new ApiError(422, { error: "folder_missing", message: "gone" });
    return opens(body);
  });
  await render(<Window folder="/work/gone" />);
  await button("new").click();
  await expect.element(tabs).toHaveTextContent("~");
});

test("closes an idle terminal at once, and the panel hides with the last one", async () => {
  await render(<Window />);
  await button("new").click();
  await button("Close the terminal ~").click();
  await expect.element(panel).not.toBeInTheDocument();
  expect(app.closeShell).toHaveBeenCalledWith("local:n");
});

test("names the program that runs, and asks before it closes the terminal", async () => {
  await render(<Window />);
  await button("new").click();
  await expect.element(tabs).toBeVisible();
  // it started since the window last read the list
  app.shells = [shell("n", { busy: true, program: { pid: 2, name: "npm", args: ["npm", "run", "dev"] } })];
  await button("Close the terminal ~").click();
  const dialog = page.getByRole("dialog", { name: "Close this terminal?" });
  await expect.element(dialog).toMatchTextContent("npm run dev is running in n.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(app.closeShell).not.toHaveBeenCalled();
  await button("Close the terminal npm run dev").click();
  await dialog.getByRole("button", { name: "Close terminal" }).click();
  await expect.element(panel).not.toBeInTheDocument();
  expect(app.closeShell).toHaveBeenCalledWith("local:n");
});

test("a shell that fails at its start keeps its tab until the person closes it", async () => {
  await render(<Window />);
  await button("new").click();
  await button("exit 1").click();
  become();
  await new Promise((r) => setTimeout(r, 200));
  await expect.element(tabs).toBeVisible();
  await button("Close the terminal ~").click();
  await expect.element(panel).not.toBeInTheDocument();
  expect(app.closeShell).not.toHaveBeenCalled();
});

test("a shell that ends well loses its tab, also right after its start", async () => {
  await render(<Window />);
  await button("new").click();
  await button("exit 0").click();
  become();
  await expect.element(panel).not.toBeInTheDocument();
});

test("the menu opens a terminal in a recent folder, at home or on a server", async () => {
  const recent = (folder: string, exists = true) => ({ folder, repo: null, branch: null, exists, used_at: "" });
  app.recent = [recent("/work/acme-api"), recent("/work/web-app"), recent("/work/gone", false)];
  const server = (id: string, state: string) => ({ id, name: id, kind: "ssh", link: { state, connection: { state } } });
  app.hosts = [
    { id: "local", name: "Mac", kind: "local", link: {} },
    server("build", "ready"),
    server("far", "offline"),
  ];
  await render(<Window folder="/work/acme-api" />);
  await button("new").click();
  await expect.element(tabs).toBeVisible();
  const menu = page.getByRole("menu", { name: "New terminal in" });
  const entry = (name: RegExp) => menu.getByRole("menuitem", { name });
  const last = () => app.openShell.mock.lastCall![0];

  await button("New terminal in…").click();
  // the page's folder comes first, and not again among the recent ones
  await expect.element(entry(/acme-api/)).toMatchTextContent("this session");
  await expect.element(entry(/gone/)).not.toBeInTheDocument();
  await expect.element(entry(/far/)).toBeDisabled();
  await entry(/web-app/).click();
  await vi.waitFor(() => expect(last().folder).toBe("/work/web-app"));

  await button("New terminal in…").click();
  await entry(/Home/).click();
  await vi.waitFor(() => expect(last()).toEqual({ cols: 100, rows: 10 }));

  await button("New terminal in…").click();
  await entry(/build/).click();
  await vi.waitFor(() => expect(last()).toEqual({ host: "build", cols: 100, rows: 10 }));
});

test("a folder asked for by name that is gone opens nothing", async () => {
  app.openShell.mockRejectedValue(new ApiError(422, { error: "folder_missing", message: "gone" }));
  await render(<Window />);
  openTerminal({ folder: "/work/gone", repo: "acme/api" });
  await vi.waitFor(() =>
    expect(app.openShell.mock.calls).toEqual([[{ folder: "/work/gone", repo: "acme/api", cols: 100, rows: 10 }]]),
  );
  await new Promise((r) => setTimeout(r, 100));
  expect(app.openShell).toHaveBeenCalledOnce();
  await expect.element(panel).not.toBeInTheDocument();
});

test("a terminal shown from elsewhere opens the panel, also from another workspace", async () => {
  const served = {
    appearance: { theme: "system", text_size: "default", tables: "bordered", table_width: "fit" },
    sidebar: { open: true },
    notifications: {},
    shortcut: {},
    workspaces: { selected: "w1" },
  };
  core.answer("settings", served);
  core.answer("patchSettings", (body: unknown) => ({ ...served, ...(body as object) }));
  core.answer("projects", {
    projects: [],
    loose: [
      { repo: "acme/api", workspace_id: "w1" },
      { repo: "acme/site", workspace_id: "w2" },
    ],
    workspaces: [
      { id: "w1", name: "Personal", default: true },
      { id: "w2", name: "Studio" },
    ],
  });
  const site = shell("b", { repo: "acme/site" });
  app.shells = [shell("a", { repo: "acme/api" }), site, shell("c", { repo: "acme/api" })];
  // the panel was left open, so it shows once the terminals are read
  localStorage.setItem("pinrail:terminals-open", "true");
  await render(<Window />);
  await expect.poll(() => tabs.elements().length).toBe(2);
  await button("toggle").click();
  await expect.element(panel).not.toBeInTheDocument();

  showTerminal(site);
  await expect.element(page.getByText("showing local:b")).toBeVisible();
  await expect.poll(() => tabs.elements().length).toBe(3);
  expect(core.calls("patchSettings").at(-1)?.[0]).toEqual({ workspaces: { selected: "all" } });
});
