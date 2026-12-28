// The quick add's box: adding an item, and adding it and starting an agent
// on it at once.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Host, StartableAgent } from "../api/runtime";
import type { ServerSettings, WorkItem } from "../api/types";
import { core } from "../testing/core";
import { itemDetail, workItem } from "../testing/items";
import { cleanup, render } from "../testing/render";
import { QuickAddBox } from "./QuickAddBox";

const app = vi.hoisted(() => ({ started: [] as Record<string, unknown>[], tauri: false, hosts: [] as Host[] }));
vi.mock("../api/client", async (real) => ({
  ...(await import("../testing/core")).fakeClient(await real()),
  inTauri: () => app.tauri,
}));
// the app's folder picker, cancelled
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("../api/runtime", async (real) => {
  const actual = await real<typeof import("../api/runtime")>();
  const agent = (id: string, name: string, preferred: boolean): StartableAgent => ({
    id,
    name,
    program: id,
    installed: true,
    version: "1.0.0",
    preferred,
  });
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      startable: async () => [agent("claude-code", "Claude Code", true), agent("codex", "Codex", false)],
      hosts: async () => app.hosts,
      hostAgents: async () => [{ id: "claude-code", name: "Claude Code", found: true, skill: "", state: "connected" }],
      hostFolders: async () => ({ path: "/home/p", folders: ["app"] }),
      recentFolders: async (host?: string) =>
        host
          ? []
          : [
              { folder: "/work/api", repo: "acme/api", branch: "main", exists: true, used_at: "" },
              { folder: "/work/app", repo: "acme/app", branch: "main", exists: true, used_at: "" },
              { folder: "/work/app-login", repo: "acme/app", branch: "fix/login", exists: true, used_at: "" },
            ],
      start: async (body: Record<string, unknown>) => {
        app.started.push(body);
        return { run: {}, session: { agent: String(body.agent), id: "ses_01NEW", agent_session: null } };
      },
    },
  };
});

afterEach(() => {
  cleanup();
  core.reset();
  app.started = [];
  app.tauri = false;
  app.hosts = [];
});

/** The settings as the core serves them. */
const served = () =>
  ({
    appearance: { theme: "system", dark_theme: "dark", light_theme: "light", text_size: "default" },
    sidebar: { open: true },
    notifications: { enabled: true, paused_until: null, sound: true, muted_plugins: [] },
    shortcut: { global: "", global_opens: "oldest" },
    port: 4747,
  }) as unknown as ServerSettings;

const added = workItem({ title: "Fix the login", number: 7 });

async function open(repo = "acme/app") {
  core.answer("settings", served());
  core.answer("addItem", added);
  core.answer("item", itemDetail({ title: "Fix the login", number: 7, body: "The redirect loops." }));
  const onAdded = vi.fn<(item: WorkItem, more: boolean, started: boolean) => void>();
  await render(
    <QuickAddBox
      onClose={() => {}}
      repos={["acme/api", "acme/app", "acme/web"]}
      items={[]}
      defaultRepo={repo}
      defaultParent={null}
      onAdded={onAdded}
    />,
  );
  return onAdded;
}

test("⌥Enter adds the item and starts the preferred agent on it", async () => {
  const onAdded = await open();
  await expect.element(page.getByRole("button", { name: "Add and start Claude Code" })).toBeVisible();
  await userEvent.keyboard("Fix the login");
  await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
  await expect.poll(() => app.started.length).toBe(1);
  expect(core.calls("addItem")[0][0]).toMatchObject({ repo: "acme/app", title: "Fix the login" });
  expect(app.started[0]).toMatchObject({
    agent: "claude-code",
    folder: "/work/app",
    item: "ACME-7",
    task: "# ACME-7 Fix the login\n\nThe redirect loops.",
  });
  await expect.poll(() => onAdded.mock.calls[0]).toEqual([added, false, true]);
});

test("the button's menu changes the agent and the folder of the start", async () => {
  const onAdded = await open();
  await userEvent.keyboard("Fix the login");
  await userEvent.click(page.getByRole("button", { name: "Choose the agent and the folder" }));
  await userEvent.click(page.getByRole("menuitem", { name: /Codex/ }));
  await userEvent.click(page.getByRole("button", { name: "Choose the agent and the folder" }));
  await userEvent.click(page.getByRole("menuitem", { name: /app-login/ }));
  expect(core.calls("addItem")).toEqual([]);
  await userEvent.click(page.getByRole("button", { name: "Add and start Codex" }));
  await expect.poll(() => app.started[0]).toMatchObject({ agent: "codex", folder: "/work/app-login" });
  expect(onAdded).toHaveBeenCalledWith(added, false, true);
});

test("in the app, cancelling the folder picker adds nothing and opens no menu", async () => {
  app.tauri = true;
  await open("acme/web");
  await expect.element(page.getByRole("button", { name: "Add and start Claude Code…" })).toBeVisible();
  await userEvent.keyboard("Fix the login");
  await userEvent.keyboard("{Alt>}{Enter}{/Alt}");
  await expect.element(page.getByRole("button", { name: "Add and start Claude Code…" })).toBeEnabled();
  expect(page.getByRole("menu").elements()).toEqual([]);
  expect(core.calls("addItem")).toEqual([]);
});

test("Enter only adds the item", async () => {
  const onAdded = await open();
  await expect.element(page.getByRole("button", { name: "Add and start Claude Code" })).toBeVisible();
  await userEvent.keyboard("Fix the login{Enter}");
  await expect.poll(() => onAdded.mock.calls[0]).toEqual([added, false, false]);
  expect(app.started).toEqual([]);
});

test("the Add more button adds the item and keeps the box open for another", async () => {
  const onAdded = await open();
  await userEvent.keyboard("Fix the login");
  await userEvent.click(page.getByRole("button", { name: "Add more" }));
  await expect.poll(() => onAdded.mock.calls[0]).toEqual([added, true, false]);
  expect(app.started).toEqual([]);
});

test("a narrow box keeps the repository readable when a server is chosen", async () => {
  await import("../theme.css");
  await page.viewport(480, 600);
  const link = { enabled: true, state: "paired", connection: { enabled: true, state: "ready" } };
  app.hosts = [{ id: "h_box", name: "build-box", kind: "direct", target: null, link }] as unknown as Host[];
  await open();
  await userEvent.click(page.getByRole("button", { name: "Choose the host, the agent and the folder" }));
  await userEvent.click(page.getByRole("menuitem", { name: "build-box" }));
  const repo = page.getByRole("button", { name: /^Repository/ }).element();
  await expect.element(page.getByRole("button", { name: "Add and start Claude Code on build-box…" })).toBeVisible();
  expect(repo.getBoundingClientRect().width).toBeGreaterThan(80);
});

test("adds the item and starts it on a server once a folder there is chosen", async () => {
  const link = { enabled: true, state: "paired", connection: { enabled: true, state: "ready" } };
  app.hosts = [{ id: "h_box", name: "box", kind: "direct", target: null, link }] as unknown as Host[];
  await open();
  await page.getByRole("textbox", { name: "What needs to be done?" }).fill("Fix the login");
  await userEvent.click(page.getByRole("button", { name: "Choose the host, the agent and the folder" }));
  await userEvent.click(page.getByRole("menuitem", { name: "box" }));
  await expect.element(page.getByRole("menuitem", { name: "Choose a folder…" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  const start = page.getByRole("button", { name: "Add and start Claude Code on box…" });
  // the field closed without a folder adds nothing
  await userEvent.click(start);
  await expect.element(page.getByRole("combobox", { name: "Folder" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("textbox", { name: "What needs to be done?" })).toHaveFocus();
  expect(core.calls("addItem")).toHaveLength(0);
  await userEvent.click(start);
  await userEvent.click(page.getByRole("option", { name: "/home/p/app" }));
  await expect.poll(() => app.started.length).toBe(1);
  expect(core.calls("addItem")).toHaveLength(1);
  expect(app.started[0]).toMatchObject({ host: "h_box", folder: "/home/p/app", item: "ACME-7" });
});
