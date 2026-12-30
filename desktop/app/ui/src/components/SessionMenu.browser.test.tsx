// A session's menu at component level, against the fake core: Copy session
// id copies the agent's own id, and Delete asks first, and Keep it changes
// nothing.
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { ApiError } from "../api/client";
import type { Run } from "../api/runtime";
import type { ServerSettings, Session } from "../api/types";
import { core } from "../testing/core";
import { session } from "../testing/items";
import { useToasts } from "../state/toasts";
import { cleanup, inAct, render } from "../testing/render";
import { SessionMenu } from "./SessionMenu";
import { useMarkSeen } from "./thread/useMarkSeen";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));
const clipboard = vi.hoisted(() => ({ copied: [] as string[] }));
vi.mock("../lib/clipboard", () => ({
  copyText: async (text: string) => void clipboard.copied.push(text),
}));

const app = vi.hoisted(() => ({ runs: [] as Run[], hosts: [] as unknown[], folders: [] as unknown[] }));
vi.mock("../api/runtime", async (real) => {
  const actual = await real<typeof import("../api/runtime")>();
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      runs: async () => ({ runs: app.runs }),
      hosts: async () => app.hosts,
      recentFolders: async () => app.folders,
    },
  };
});

afterEach(() => {
  app.runs = [];
  cleanup();
  core.reset();
  clipboard.copied = [];
});

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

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

/** The menu as the sidebar holds it: gone once it closes. */
function Menu({
  anchor,
  onClose,
  fields = {},
}: {
  anchor: HTMLElement;
  onClose: () => void;
  fields?: Partial<Session>;
}) {
  const [open, setOpen] = useState(true);
  return open ? (
    <SessionMenu
      session={session({ id: "s-1", title: "Fix the login", ...fields })}
      anchor={anchor}
      onClose={() => {
        setOpen(false);
        onClose();
      }}
    />
  ) : null;
}

/** The menu of session `s-1`, with `fields` in its place. */
async function menu(route = "/", fields: Partial<Session> = {}) {
  core.answer("deleteSession", undefined);
  const anchor = document.createElement("button");
  document.body.append(anchor);
  const onClose = vi.fn();
  await render(
    <>
      <Menu anchor={anchor} onClose={onClose} fields={fields} />
      <Where />
      <Toasts />
    </>,
    { route },
  );
  return { onClose };
}

async function open(route = "/") {
  const { onClose } = await menu(route);
  await userEvent.click(page.getByRole("menuitem", { name: /^Delete/ }));
  return { onClose, dialog: page.getByRole("dialog", { name: "Delete Fix the login?" }) };
}

describe("deleting a session", () => {
  test("asks first, with Keep it focused, and Keep it deletes nothing", async () => {
    const { dialog, onClose } = await open();
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog).toMatchTextContent("Its decided reviews stay in History");
    await expect.element(dialog.getByRole("button", { name: "Keep it" })).toHaveFocus();
    await userEvent.click(dialog.getByRole("button", { name: "Keep it" }));
    expect(core.calls("deleteSession")).toEqual([]);
    expect(onClose).toHaveBeenCalled();
  });

  test("Delete deletes it and says so", async () => {
    const { dialog } = await open();
    await userEvent.click(dialog.getByRole("button", { name: "Delete", exact: true }));
    await expect.poll(() => core.calls("deleteSession")).toEqual([["claude-code", "s-1"]]);
    await expect.element(page.getByTestId("toasts")).toHaveTextContent("Deleted Fix the login");
  });

  test("a second click on Delete while the first is answered deletes once", async () => {
    const { dialog } = await open();
    let answer = () => {};
    core.answer("deleteSession", () => new Promise<void>((resolve) => (answer = resolve)));
    const button = dialog.getByRole("button", { name: "Delete", exact: true });
    const el = button.element() as HTMLButtonElement;
    el.click();
    el.click();
    await expect.element(button).toBeDisabled();
    answer();
    await expect.element(page.getByTestId("toasts")).toHaveTextContent("Deleted Fix the login");
    expect(core.calls("deleteSession")).toEqual([["claude-code", "s-1"]]);
    expect(page.getByTestId("toasts").element().textContent).not.toContain("Could not");
  });

  test("from the session's own page, leaves it for the Sessions page", async () => {
    const { dialog } = await open("/sessions/claude-code/s-1");
    await userEvent.click(dialog.getByRole("button", { name: "Delete", exact: true }));
    await expect.element(page.getByTestId("where")).toHaveTextContent("/sessions");
  });
});

describe("copying the session id", () => {
  test("copies the agent's own id for the session", async () => {
    await menu("/", { id: "ses_01ABC", agent_session: "3f2a9c1e-5b7d" });
    await userEvent.click(page.getByRole("menuitem", { name: /^Copy session id/ }));
    await expect.poll(() => clipboard.copied).toEqual(["3f2a9c1e-5b7d"]);
    await expect.element(page.getByTestId("toasts")).toHaveTextContent("Copied the session id");
  });

  test("says the id is not known yet while the agent has not reported it", async () => {
    await menu("/", { id: "ses_01ABC", agent_session: null });
    const copy = page.getByRole("menuitem", { name: /^Copy session id/ });
    await expect.element(copy).toBeDisabled();
    await expect.element(copy).toMatchTextContent("Not known yet");
    expect(clipboard.copied).toEqual([]);
  });
});

describe("opening a terminal", () => {
  const entry = page.getByRole("menuitem", { name: "Open terminal here" });

  test("opens one in the session's folder", async () => {
    const asked: unknown[] = [];
    const listen = (event: Event) => asked.push((event as CustomEvent).detail);
    window.addEventListener("pinrail:open-terminal", listen);
    await menu("/", { folder: "/work/api", repo: "acme/api", host: null });
    await userEvent.click(entry);
    window.removeEventListener("pinrail:open-terminal", listen);
    expect(asked).toEqual([{ folder: "/work/api", host: null, repo: "acme/api" }]);
  });

  test("is off while the session's server is not connected, and absent without a folder", async () => {
    app.hosts = [{ id: "h1", name: "build-01", kind: "ssh", link: { state: "unreachable" } }];
    await menu("/", { folder: "/srv/api", host: "h1" });
    await expect.element(entry).toBeDisabled();
    await expect.element(entry).toHaveAttribute("title", "build-01 cannot be reached");
    cleanup();
    await menu("/", { folder: null });
    await expect.element(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect.element(entry).not.toBeInTheDocument();
  });
});

describe("with the agent runtime on", () => {
  /** A run of Claude Code, live, in session `id`. */
  const live = (id: string): Run => ({
    id: "run_1",
    host: "local",
    agent: "claude-code",
    state: "running",
    terminal: "local:t1",
    folder: "/work/app",
    started_at: "2026-11-19T09:00:00Z",
    ended_at: null,
    end_reason: null,
    exit_code: null,
    exit_signal: null,
    session: { agent: "claude-code", id, agent_session: null },
  });

  test("a run that went on in another session, as after /clear, is not this session's to stop", async () => {
    core.answer("settings", {
      appearance: { theme: "system", dark_theme: "dark", light_theme: "light", text_size: "default" },
      sidebar: { open: true },
      notifications: { enabled: true, paused_until: null, sound: true, muted_plugins: [] },
      shortcut: { global: "", global_opens: "oldest" },
      port: 4747,
    } as unknown as ServerSettings);
    app.runs = [live("s-2")];
    await menu("/", {
      resume: { resume: true, while_running: false },
      presence: { state: "stopped" },
    } as Partial<Session>);
    await expect.element(page.getByRole("menuitem", { name: "Resume Claude Code" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Stop Claude Code" })).not.toBeInTheDocument();
  });
});

describe("marking a session unread", () => {
  /** A finished turn, seen or not. */
  const turn = (seen: boolean): Partial<Session> => ({
    attention: seen ? "idle" : "finished",
    presence: {
      state: "idle",
      wait: null,
      stop_reason: null,
      since: "2026-11-19T09:00:00Z",
      turn: 1,
      turn_started: "2026-11-19T09:00:00Z",
      finished_at: "2026-11-19T09:05:00Z",
      seen_at: seen ? "2026-11-19T09:06:00Z" : null,
      updated_at: "2026-11-19T09:05:00Z",
      attention: seen ? "idle" : "finished",
    },
  });
  /** The open thread, which marks its session seen. */
  function Shown({ session }: { session: Session }) {
    useMarkSeen(session);
    return null;
  }
  const seenCalls = () => core.calls("setSeen").map((args) => args[2]);

  test("from the sidebar, the open session stays unread until it is shown again", async () => {
    core.answer("setSeen", undefined);
    const anchor = document.createElement("button");
    document.body.append(anchor);
    let show: (s: Session) => void = () => {};
    function Page() {
      const [shown, setShown] = useState(session({ id: "s-1", ...turn(true) }));
      useEffect(() => {
        show = setShown;
      }, []);
      return <Shown session={shown} />;
    }
    await render(
      <>
        <Page />
        <Menu anchor={anchor} onClose={() => {}} fields={turn(true)} />
      </>,
      { route: "/sessions/claude-code/s-1" },
    );
    await userEvent.click(page.getByRole("menuitem", { name: "Mark as unread" }));
    expect(seenCalls()).toEqual([false]);
    // the session as it now reads: unread
    await inAct(() => show(session({ id: "s-1", ...turn(false) })));
    await new Promise((r) => setTimeout(r, 1300));
    expect(seenCalls()).toEqual([false]);
    // another session, then this one again
    await inAct(() => show(session({ id: "s-2", ...turn(true) })));
    await inAct(() => show(session({ id: "s-1", ...turn(false) })));
    await expect.poll(seenCalls, { timeout: 3000 }).toEqual([false, true]);
  });
});

describe("moving a chat to a repository", () => {
  const chat = { kind: "chat", repo: null, ref: null } as const;
  const openDialog = async (fields: Partial<Session>) => {
    core.answer("moveChat", undefined);
    const { onClose } = await menu("/", fields);
    await userEvent.click(page.getByRole("menuitem", { name: "Move to a repository…" }));
    return { onClose, dialog: page.getByRole("dialog", { name: "Move to a repository" }) };
  };

  test("is offered for a chat only", async () => {
    await menu("/");
    await expect.element(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    expect(page.getByRole("menuitem", { name: "Move to a repository…" }).query()).toBeNull();
  });

  test("takes a repository the person picks, and shows why one is refused", async () => {
    app.folders = [
      { folder: "/code/web", repo: "acme/web", branch: "main", exists: true },
      // one that Pinrail has seen no session in
      { folder: "/code/new", repo: null, branch: "main", exists: true },
      { folder: "/notes", repo: null, branch: null, exists: true },
    ];
    const { dialog, onClose } = await openDialog(chat);
    const move = dialog.getByRole("button", { name: "Move", exact: true });
    await expect.element(move).toBeDisabled();
    await userEvent.click(dialog.getByRole("button", { name: "Repository: none" }));
    await expect.element(dialog.getByRole("option", { name: /^\/code\/new/ })).toBeVisible();
    expect(dialog.getByRole("option", { name: /^\/notes/ }).query()).toBeNull();
    await userEvent.click(dialog.getByRole("option", { name: /^\/code\/web/ }));
    await expect.element(dialog.getByRole("button", { name: "Repository: acme/web" })).toBeVisible();
    core.answer("moveChat", () => {
      throw new ApiError(422, {
        violations: [{ path: "/folder", message: "This folder is not in a Git repository." }],
      });
    });
    await userEvent.click(move);
    await expect.element(dialog.getByRole("alert")).toHaveTextContent("This folder is not in a Git repository.");
    core.answer("moveChat", undefined);
    await userEvent.click(move);
    await expect.element(page.getByTestId("toasts")).toHaveTextContent("Moved to acme/web");
    expect(core.calls("moveChat").at(-1)).toEqual(["claude-code", "s-1", "/code/web"]);
    expect(onClose).toHaveBeenCalled();
  });
});

test("deleting a chat says where its files stay", async () => {
  await menu("/", { kind: "chat", repo: null, folder: "/data/chats/ses_1" });
  await userEvent.click(page.getByRole("menuitem", { name: "Delete…" }));
  await expect.element(page.getByRole("dialog")).toMatchTextContent("are not deleted: /data/chats/ses_1");
});
