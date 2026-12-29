// The browser link: one WebSocket from the service worker to the Pinrail
// app, open while a tab is shared. It carries the list of the shared tabs,
// their console and network events, and the app's commands with their
// answers. The link opens with a ticket, since a browser cannot set
// `Authorization` on a WebSocket. Each side first says `hello` with the
// protocol's version. A ping every 20 seconds keeps the browser from
// stopping the service worker, and a link that closes is opened again.

/** The link protocol's version, which is not the extension's. */
export const VERSION = 1;
/** How often the link pings the app, in milliseconds. */
export const PING_EVERY = 20_000;
/** How long the app may stay silent before the link is opened again. */
export const SILENT_FOR = 45_000;
/** How long a command may take, and a reload that waits for the page. */
export const COMMAND_WITHIN = 9_000;
export const RELOAD_WITHIN = 28_000;
/** How long to wait before opening the link again, by attempt. */
const RETRY_AFTER = [1_000, 2_000, 5_000, 15_000];

/** A session a tab is shared with, as the app is told of it. */
export type LinkSession = {
  agent: string;
  session: string;
  /** whether the session's agent may change the page */
  actions: boolean;
  /** whether cookie and authorization headers are hidden from the session's agent */
  redact: boolean;
  /** whether the session's agent opened the tab, with `pinrail browser open` */
  own: boolean;
};

/** A shared tab, as the app is told of it. */
export type LinkTab = {
  tab: number;
  sessions: LinkSession[];
  url: string;
  title: string;
  state: "shared" | "paused";
  /** light reads the page without the debugger attached; full keeps it attached */
  capture: "light" | "full";
  /** whether the extension records what the person does in the tab */
  recording: boolean;
  /** the framework the page is a development build of, when one is detected */
  framework?: string;
  /** the browser the tab is in, such as Firefox */
  browser: string;
};

/** A session as the app names it in what it sends. */
export type LinkSessionRef = { agent: string; id: string };

/** A command of the app on a shared tab, for one of the tab's sessions. */
export type Command = {
  id: number;
  /** the shared tab it is for; null for `open`, which opens a tab */
  tab: number;
  agent: string;
  session: string;
  command: string;
  params: Record<string, unknown>;
  /** what the agent says the command does, with --title */
  title?: string;
};

/** A command's answer, and the bytes that follow it, such as a screenshot's. */
export type CommandResult = { result: unknown; binary?: Uint8Array };

/** Why a command could not be done, with the kind the app answers the agent with. */
export class CommandError extends Error {
  constructor(
    readonly kind:
      "not_found" | "invalid" | "browser_failed" | "browser_timeout" | "actions_not_allowed" | "files_needed",
    message: string,
  ) {
    super(message);
  }
}

/** What the link needs of the worker around it. */
export type LinkHost = {
  /** The app's address and the browser token. */
  connection(): Promise<{ url: string; token: string | null }>;
  /** The tabs shared now. */
  tabs(): LinkTab[];
  /** The tab currently beside an open side panel, if any. */
  activeTab?: () => number | null;
  run(command: Command): Promise<CommandResult>;
  /** The link opened: what waited can be sent. */
  opened(): void;
  /** Sends the events that wait, before a command's answer. */
  flush(): void;
  /** The person stopped sharing the tab with the session in the app. */
  /** The app stopped sharing a tab with a session; with `close`, a tab the session's agent opened closes. */
  unshare(tab: number, session: LinkSessionRef, close: boolean): void;
  /** The session's agent read the tab's console or network from the app. */
  activity(tab: number, session: LinkSessionRef, command: string, detail: string): void;
  /** a command the app refused before it reached the extension */
  refusedCommand(
    tab: number,
    session: LinkSessionRef,
    command: Pick<Command, "command" | "params" | "title">,
    error: string,
  ): void;
  /** The app does not take the tab for the session, and says why. */
  refused(tab: number, session: LinkSessionRef, message: string): void;
  /** Why the link is down for good, or `null` once it is open. */
  problem(message: string | null): void;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
};

export type Link = ReturnType<typeof createLink>;

export function createLink(host: LinkHost) {
  let socket: WebSocket | null = null;
  let open = false;
  let wanted = false;
  let connecting = false;
  let attempt = 0;
  let ping: ReturnType<typeof setInterval> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** who waits to know whether the link opened */
  const waiting: ((open: boolean) => void)[] = [];

  const settle = (opened: boolean) => {
    for (const resolve of waiting.splice(0)) resolve(opened);
  };

  const say = (message: unknown) => socket?.send(JSON.stringify(message));

  /** Gives up for good: the app will not take this extension as it is. */
  const giveUp = (message: string) => {
    wanted = false;
    host.problem(message);
    settle(false);
  };

  const heard = () => {
    clearTimeout(silence);
    silence = setTimeout(() => socket?.close(), SILENT_FOR);
  };

  const again = () => {
    if (!wanted || retry) return;
    const after = RETRY_AFTER[Math.min(attempt, RETRY_AFTER.length - 1)];
    attempt += 1;
    retry = setTimeout(() => {
      retry = undefined;
      void connect();
    }, after);
  };

  async function answer(command: Command) {
    const within =
      (command.command === "reload" && command.params.wait) || ["wait", "open", "a11y"].includes(command.command)
        ? RELOAD_WITHIN
        : COMMAND_WITHIN;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new CommandError("browser_timeout", "The browser did not answer in time.")),
        within,
      );
    });
    try {
      const { result, binary } = await Promise.race([host.run(command), late]);
      // what the command caused is with the app before its answer
      host.flush();
      say({ t: "reply", id: command.id, ok: true, result, ...(binary ? { binary: true } : {}) });
      if (binary) socket?.send(binary);
    } catch (error) {
      host.flush();
      const kind = error instanceof CommandError ? error.kind : "browser_failed";
      say({ t: "reply", id: command.id, ok: false, error: kind, message: (error as Error).message });
    } finally {
      clearTimeout(timer);
    }
  }

  function onMessage(data: unknown) {
    heard();
    if (typeof data !== "string") return;
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    const session = { agent: String(message.agent ?? ""), id: String(message.session ?? "") };
    switch (message.t) {
      case "hello": {
        const oldest = Number(message.oldest ?? message.v);
        if (VERSION > Number(message.v)) return giveUp("Update the Pinrail app to share tabs with this extension.");
        if (VERSION < oldest) return giveUp("Update the Pinrail extension to share tabs with this app.");
        const activeTab = host.activeTab?.() ?? null;
        say({ t: "hello", v: VERSION, tabs: host.tabs(), ...(activeTab !== null ? { active_tab: activeTab } : {}) });
        open = true;
        attempt = 0;
        ping = setInterval(() => say({ t: "ping" }), PING_EVERY);
        host.problem(null);
        settle(true);
        host.opened();
        return;
      }
      case "command":
        void answer(message as unknown as Command);
        return;
      case "unshare":
        host.unshare(Number(message.tab), session, message.close === true);
        return;
      case "activity":
        if (message.refused === true) {
          const title = typeof message.title === "string" ? message.title : undefined;
          const params = (message.params ?? {}) as Record<string, unknown>;
          host.refusedCommand(
            Number(message.tab),
            session,
            { command: String(message.command), params, ...(title ? { title } : {}) },
            String(message.error ?? "Refused"),
          );
          return;
        }
        host.activity(Number(message.tab), session, String(message.command), String(message.detail ?? ""));
        return;
      case "refused":
        host.refused(Number(message.tab), session, String(message.message));
        return;
    }
  }

  function onClose(closed: WebSocket, code: number) {
    if (socket !== closed) return;
    socket = null;
    open = false;
    clearInterval(ping);
    clearTimeout(silence);
    // the person removed this browser in the app
    if (code === 4010) return giveUp("This browser was removed in Pinrail.");
    if (code === 4002) return giveUp("The Pinrail app and this extension are of versions that do not work together.");
    settle(false);
    again();
  }

  async function connect() {
    if (socket || connecting || !wanted) return;
    connecting = true;
    try {
      const { url, token } = await host.connection();
      if (!token) return giveUp("This browser is not connected to Pinrail.");
      const response = await (host.fetch ?? fetch)(`${url}/api/v1/browser/link/tickets`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      });
      if (response.status === 401) return giveUp("This browser is no longer connected to Pinrail.");
      if (response.status === 403) return giveUp("This browser was not allowed to share tabs when it was connected.");
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { ticket } = (await response.json()) as { ticket: string };
      if (!wanted) return;
      const opened = new (host.WebSocket ?? WebSocket)(
        `${url.replace(/^http/, "ws")}/api/v1/browser/link?ticket=${ticket}`,
      );
      opened.binaryType = "arraybuffer";
      socket = opened;
      heard();
      opened.onmessage = (event) => onMessage(event.data);
      opened.onclose = (event) => onClose(opened, event.code);
    } catch {
      // the app is closed or restarting
      settle(false);
      again();
    } finally {
      connecting = false;
    }
  }

  return {
    /** Opens the link and keeps it open. Resolves with whether it opened at this attempt. */
    start(): Promise<boolean> {
      wanted = true;
      if (open) return Promise.resolve(true);
      const opened = new Promise<boolean>((resolve) => waiting.push(resolve));
      void connect();
      return opened;
    },
    /** Closes the link, and leaves it closed. */
    stop() {
      wanted = false;
      clearTimeout(retry);
      retry = undefined;
      socket?.close();
    },
    isOpen: () => open,
    /** Tells the app which tabs are shared now. */
    sendTabs() {
      if (open) say({ t: "tabs", tabs: host.tabs() });
    },
    /** Tells the app which tab is beside the open side panel, or null when closed or not a web page. */
    sendActiveTab(tab: number | null) {
      if (open) say({ t: "active_tab", tab });
    },
    /** Forwards the events of a tab. Answers whether they were sent. */
    sendEvents(tab: number, events: { console: unknown[]; network: unknown[] }): boolean {
      if (!open) return false;
      say({ t: "events", tab, ...events });
      return true;
    },
  };
}
