import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMMAND_WITHIN,
  CommandError,
  PING_EVERY,
  SILENT_FOR,
  VERSION,
  createLink,
  type Command,
  type CommandResult,
  type LinkHost,
} from "../src/worker/link";

/** The app's end of the link: what the extension sent, and what the app says. */
class Socket {
  static opened: Socket[] = [];
  sent: unknown[] = [];
  binaryType = "";
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    Socket.opened.push(this);
  }
  send(data: unknown) {
    this.sent.push(typeof data === "string" ? JSON.parse(data) : data);
  }
  close(code = 1000) {
    this.onclose?.({ code });
  }
  /** A message from the app. */
  say(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const tab = {
  tab: 7,
  sessions: [
    { agent: "claude-code", session: "ses_1", actions: false, redact: true, own: false },
    { agent: "claude-code", session: "ses_2", actions: true, redact: false, own: false },
  ],
  url: "http://localhost:5173/",
  title: "Shop",
  state: "shared" as const,
  capture: "light" as const,
  recording: false,
  browser: "Chrome",
};

function host(over: Partial<LinkHost> = {}) {
  const tickets: { url: string; authorization: string }[] = [];
  const problems: (string | null)[] = [];
  const link = createLink({
    connection: async () => ({ url: "http://127.0.0.1:4747", token: "tok" }),
    tabs: () => [tab],
    run: async () => ({ result: {} }),
    opened: () => {},
    flush: () => {},
    unshare: () => {},
    activity: () => {},
    refused: () => {},
    refusedCommand: () => {},
    problem: (message) => problems.push(message),
    fetch: (async (url: string, init: RequestInit) => {
      tickets.push({ url, authorization: (init.headers as Record<string, string>).authorization });
      return new Response(JSON.stringify({ ticket: `t${tickets.length}` }), { status: 201 });
    }) as typeof fetch,
    WebSocket: Socket as unknown as typeof WebSocket,
    ...over,
  });
  return { link, tickets, problems };
}

/** Lets the promises that are ready run, without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** Opens the link as far as the app's hello. */
async function opened(over: Partial<LinkHost> = {}) {
  const made = host(over);
  const started = made.link.start();
  await settle();
  const socket = Socket.opened.at(-1)!;
  socket.say({ t: "hello", v: VERSION, oldest: VERSION });
  expect(await started).toBe(true);
  return { ...made, socket };
}

beforeEach(() => {
  vi.useFakeTimers();
  Socket.opened = [];
});

afterEach(() => vi.useRealTimers());

describe("the browser link", () => {
  it("opens with a ticket and says hello with its tabs", async () => {
    const { tickets, socket, problems, link } = await opened();
    expect(tickets).toEqual([
      { url: "http://127.0.0.1:4747/api/v1/browser/link/tickets", authorization: "Bearer tok" },
    ]);
    expect(socket.url).toBe("ws://127.0.0.1:4747/api/v1/browser/link?ticket=t1");
    expect(socket.sent).toEqual([{ t: "hello", v: VERSION, tabs: [tab] }]);
    expect(problems).toEqual([null]);
    expect(link.isOpen()).toBe(true);
  });

  it("pings every 20 seconds while it is idle", async () => {
    const { socket } = await opened();
    socket.sent.length = 0;
    // three minutes with nothing to say, the app answering each ping
    for (let pings = 1; pings <= 9; pings++) {
      await vi.advanceTimersByTimeAsync(PING_EVERY);
      expect(socket.sent).toHaveLength(pings);
      socket.say({ t: "pong" });
    }
    expect(socket.sent.at(-1)).toEqual({ t: "ping" });
    expect(Socket.opened).toHaveLength(1);
  });

  it("opens again when the app goes silent or closes it", async () => {
    const { socket, tickets, link } = await opened();
    await vi.advanceTimersByTimeAsync(SILENT_FOR);
    expect(link.isOpen()).toBe(false);
    // again after a second, with a new ticket
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tickets).toHaveLength(2);
    const second = Socket.opened.at(-1)!;
    expect(second).not.toBe(socket);
    second.say({ t: "hello", v: VERSION, oldest: VERSION });
    expect(link.isOpen()).toBe(true);
    expect(second.sent).toEqual([{ t: "hello", v: VERSION, tabs: [tab] }]);

    second.close(1006);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(Socket.opened).toHaveLength(3);
  });

  it("keeps trying while the app is closed, and stops when told to", async () => {
    let attempts = 0;
    const { link } = host({
      fetch: (async () => {
        attempts += 1;
        throw new TypeError("Failed to fetch");
      }) as typeof fetch,
    });
    expect(await link.start()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 5_000);
    expect(attempts).toBe(4);
    link.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempts).toBe(4);
  });

  it("gives up when the app no longer takes the browser's token", async () => {
    const { link, problems } = host({
      fetch: (async () => new Response("{}", { status: 401 })) as typeof fetch,
    });
    expect(await link.start()).toBe(false);
    expect(problems).toEqual(["This browser is no longer connected to Pinrail."]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(Socket.opened).toHaveLength(0);
  });

  it("gives up when the app is of a version it does not speak", async () => {
    const { link, problems } = host();
    const started = link.start();
    await settle();
    Socket.opened[0].say({ t: "hello", v: VERSION + 2, oldest: VERSION + 1 });
    expect(await started).toBe(false);
    expect(problems).toEqual(["Update the Pinrail extension to share tabs with this app."]);
  });

  it("answers a command with its result, and the bytes after it", async () => {
    const ran: Command[] = [];
    const flushed: string[] = [];
    const png = new Uint8Array([137, 80, 78, 71]);
    const { socket } = await opened({
      run: async (command): Promise<CommandResult> => {
        ran.push(command);
        if (command.command === "styles") throw new CommandError("not_found", "No element matches .gone.");
        return command.command === "screenshot" ? { result: { width: 10 }, binary: png } : { result: { root: {} } };
      },
      flush: () => flushed.push("events"),
    });
    socket.sent.length = 0;
    socket.say({
      t: "command",
      id: 1,
      tab: 7,
      agent: "claude-code",
      session: "ses_2",
      command: "dom",
      params: { selector: "form" },
    });
    socket.say({ t: "command", id: 2, tab: 7, command: "screenshot", params: {} });
    socket.say({ t: "command", id: 3, tab: 7, command: "styles", params: { selector: ".gone" } });
    await settle();
    expect(ran.map((command) => command.command)).toEqual(["dom", "screenshot", "styles"]);
    // the session the command is for, whose options the worker checks
    expect(ran[0]).toMatchObject({ agent: "claude-code", session: "ses_2" });
    expect(socket.sent).toEqual([
      { t: "reply", id: 1, ok: true, result: { root: {} } },
      { t: "reply", id: 2, ok: true, result: { width: 10 }, binary: true },
      png,
      { t: "reply", id: 3, ok: false, error: "not_found", message: "No element matches .gone." },
    ]);
    // what each command caused went to the app before its answer
    expect(flushed).toHaveLength(3);
  });

  it("answers that the browser was too slow when a command does not finish", async () => {
    const { socket } = await opened({ run: () => new Promise(() => {}) });
    socket.sent.length = 0;
    socket.say({ t: "command", id: 4, tab: 7, command: "dom", params: {} });
    await vi.advanceTimersByTimeAsync(COMMAND_WITHIN);
    expect(socket.sent).toEqual([
      { t: "reply", id: 4, ok: false, error: "browser_timeout", message: "The browser did not answer in time." },
    ]);
  });

  it("passes on what the app says of a tab, for the session it names", async () => {
    const heard: unknown[] = [];
    const { socket } = await opened({
      unshare: (tab, session) => heard.push(["unshare", tab, session]),
      activity: (tab, session, command, detail) => heard.push(["activity", tab, session, command, detail]),
      refused: (tab, session, message) => heard.push(["refused", tab, session, message]),
      refusedCommand: (tab, session, command, error) => heard.push(["refusedCommand", tab, session, command, error]),
    });
    const ses1 = { agent: "claude-code", id: "ses_1" };
    const ses2 = { agent: "claude-code", id: "ses_2" };
    socket.say({
      t: "activity",
      tab: 7,
      agent: "claude-code",
      session: "ses_1",
      command: "console",
      detail: "--level error",
    });
    socket.say({
      t: "refused",
      tab: 9,
      agent: "claude-code",
      session: "ses_2",
      message: "4 tabs are already shared with this session.",
    });
    socket.say({ t: "unshare", tab: 7, agent: "claude-code", session: "ses_2" });
    // an action the app refused, with its title
    socket.say({
      t: "activity",
      tab: 7,
      agent: "claude-code",
      session: "ses_1",
      command: "eval",
      params: { expression: "1" },
      title: "Count the rows",
      error: "Refused: actions are not allowed on this tab",
      refused: true,
    });
    expect(heard).toEqual([
      ["activity", 7, ses1, "console", "--level error"],
      ["refused", 9, ses2, "4 tabs are already shared with this session."],
      ["unshare", 7, ses2],
      [
        "refusedCommand",
        7,
        ses1,
        { command: "eval", params: { expression: "1" }, title: "Count the rows" },
        "Refused: actions are not allowed on this tab",
      ],
    ]);
  });

  it("holds events back while it is closed", async () => {
    const { link, socket } = await opened();
    socket.sent.length = 0;
    expect(link.sendEvents(7, { console: [{ text: "a" }], network: [] })).toBe(true);
    expect(socket.sent).toEqual([{ t: "events", tab: 7, console: [{ text: "a" }], network: [] }]);
    socket.close(1006);
    expect(link.sendEvents(7, { console: [{ text: "b" }], network: [] })).toBe(false);
  });

  it("includes the active panel tab in hello and sends updates while open", async () => {
    let active: number | null = 7;
    const { link, socket } = await opened({ activeTab: () => active });
    expect(socket.sent).toEqual([{ t: "hello", v: VERSION, tabs: [tab], active_tab: 7 }]);
    socket.sent.length = 0;
    active = 12;
    link.sendActiveTab(12);
    link.sendActiveTab(null);
    expect(socket.sent).toEqual([
      { t: "active_tab", tab: 12 },
      { t: "active_tab", tab: null },
    ]);
    socket.close(1006);
    socket.sent.length = 0;
    link.sendActiveTab(99);
    expect(socket.sent).toEqual([]);
  });
});
