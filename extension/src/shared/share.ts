// Sharing a tab with sessions: what the extension keeps of each shared
// tab, the list of what each session's agent did with it, and what the
// side panel asks of the service worker. A tab can be shared with several
// sessions at once, each with its own options. The shared tabs and the lists live in the
// extension's session storage, so they outlast a restart of the service
// worker and end with the browser.

import { hasDebugger } from "./debugger";
import type { SessionRef } from "./originMemory";

/** A session, with the name the panel shows for it. */
export type SharedWith = SessionRef & { name: string };

/** A session a tab is shared with, and the options the person chose for it. */
export type ShareSession = SharedWith & {
  /** whether cookie and authorization headers are hidden from this session's agent */
  redact: boolean;
  /** whether this session's agent may navigate the tab and run JavaScript in it; off until the person turns it on */
  actions?: boolean;
  /** whether this session asks for full capture */
  full?: boolean;
  /** whether this session's agent opened the tab itself, with `pinrail browser open` */
  own?: boolean;
  /** when the tab was shared with this session */
  sharedAt?: number;
};

/** A tab that the person shares with one or more sessions. */
export type Share = {
  tabId: number;
  sessions: ShareSession[];
  /** the site the person agreed to share, such as `http://localhost:5173` */
  origin: string;
  url: string;
  title: string;
  /** `paused` after the tab moved to another site, until the person confirms */
  state: "shared" | "paused";
  /** the site the tab moved to, while it is paused */
  movedTo?: string;
  /** light, the default, reads the tab without keeping the browser's debugger
   *  attached, so Chrome shows no debugging bar; full keeps it attached, for
   *  the browser's own warnings and response bodies, while any of the tab's
   *  sessions asks for it */
  mode?: "light" | "full";
  /** the browser's id of the tab's main frame */
  frameId?: string;
  /** whether the extension records what the person does in the tab, for
   *  `pinrail browser replay`; off until the person turns it on */
  recording?: boolean;
  /** the framework the page is a development build of, such as `react` */
  framework?: string;
  /** the slower network or CPU an agent set on the tab, while it is on */
  throttle?: Throttle;
  sharedAt: number;
};

/** The networks an agent can emulate on a tab, by the names the CLI takes. */
export type NetworkPreset = "fast-4g" | "slow-4g" | "3g" | "offline";

/** A slower network, a slower CPU, or both, on a shared tab. */
export type Throttle = {
  network?: NetworkPreset;
  /** how many times slower the CPU runs, 2 or more */
  cpu?: number;
};

/** Each network as the side panel names it, and as the browser emulates it:
 *  the latency in milliseconds and the throughputs in bytes a second, as
 *  Chrome's DevTools set them. */
export const NETWORKS: Record<
  NetworkPreset,
  { label: string; offline: boolean; latency: number; download: number; upload: number }
> = {
  "fast-4g": {
    label: "Fast 4G",
    offline: false,
    latency: 165,
    download: (9_000_000 * 0.9) / 8,
    upload: (1_500_000 * 0.9) / 8,
  },
  "slow-4g": {
    label: "Slow 4G",
    offline: false,
    latency: 562.5,
    download: (1_600_000 * 0.9) / 8,
    upload: (750_000 * 0.9) / 8,
  },
  "3g": { label: "3G", offline: false, latency: 2000, download: (400_000 * 0.9) / 8, upload: (400_000 * 0.9) / 8 },
  offline: { label: "Offline", offline: true, latency: 0, download: 0, upload: 0 },
};

/** What a throttle does, as the side panel says it, such as `Slow 4G · CPU 4× slower`. */
export function throttleText(throttle: Throttle): string {
  return [
    throttle.network ? NETWORKS[throttle.network].label : null,
    throttle.cpu ? `CPU ${throttle.cpu}× slower` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Something the agent did with a shared tab. */
export type Activity = {
  at: number;
  /** the command, such as `console` or `screenshot` */
  command: string;
  /** its options, as the agent gave them */
  detail: string;
  /** human-readable audit summary for structured actions, such as `Clicked button.save` */
  label?: string;
  /** what the agent said the command does, with --title */
  title?: string;
  /** whether the app or the extension refused it, as actions were not allowed */
  refused?: boolean;
  /** how big its result was, such as `9 items` */
  size?: string;
  /** how long it took, in milliseconds */
  ms?: number;
  /** the script of an eval */
  script?: string;
  /** the id its result is kept under, for a script */
  result?: string;
  /** how many times in a row */
  count: number;
  /** why it failed, when it did */
  error?: string;
};

/** The keys in the extension's session storage. */
export const SHARES = "shares";
export const ACTIVITY = "activity";
/** Why the link to the app is down, when it is. */
export const LINK_PROBLEM = "linkProblem";
/** The key in the extension's local storage: the session each site was last shared with. */
export const SHARED_ORIGINS = "sharedOrigins";

/** How many entries the list of a tab keeps. */
export const ACTIVITY_KEPT = 50;

export type Shares = Record<number, Share>;
/** What each session's agent did with each tab: by tab, then by {@link sessionKey}. */
export type Activities = Record<number, Record<string, Activity[]>>;

/** What the side panel asks of the service worker about sharing. Each request
 *  but `share-tab` acts for one session of the tab. */
export type ShareRequest =
  | { type: "share-tab"; tabId: number; with: SharedWith; reload: boolean; full?: boolean; actions?: boolean }
  | { type: "set-mode"; tabId: number; session: SessionRef; full: boolean }
  | { type: "stop-sharing"; tabId: number; session: SessionRef }
  /** share the site that a paused tab moved to */
  | { type: "share-moved-tab"; tabId: number; session: SessionRef }
  | { type: "set-redact"; tabId: number; session: SessionRef; redact: boolean }
  | { type: "set-actions"; tabId: number; session: SessionRef; actions: boolean }
  /** record what the person does in the tab, for every session it is shared with */
  | { type: "set-recording"; tabId: number; recording: boolean }
  /** the person sent the session a message: its recorded tabs mark the moment */
  | { type: "mark-sent"; session: SessionRef }
  /** the network and the CPU of the tab go back to normal */
  | { type: "stop-throttle"; tabId: number };

/** Whether the service worker did it, or why not. */
export type ShareAnswer = { ok: true } | { ok: false; error: string };

export function sendShare(request: ShareRequest): Promise<ShareAnswer> {
  return chrome.runtime.sendMessage(request);
}

/** A session as the activity lists are keyed: `<agent>/<id>`. */
export const sessionKey = (session: SessionRef) => `${session.agent}/${session.id}`;

export const sameSession = (a: SessionRef, b: SessionRef) => a.agent === b.agent && a.id === b.id;

/** The tab's entry for the session, if the tab is shared with it. */
export function sessionOf(share: Share | undefined, session: SessionRef): ShareSession | undefined {
  return share?.sessions.find((s) => sameSession(s, session));
}

/**
 * The session the panel moves to beside a tab, while it shows `open`: the
 * one the tab was shared with last, or null when the tab is shared with
 * `open` or with no session.
 */
export function sessionToFollow(share: Share | undefined, open: SessionRef): SessionRef | null {
  if (!share?.sessions.length || sessionOf(share, open)) return null;
  const last = share.sessions.reduce((a, b) => ((b.sharedAt ?? 0) > (a.sharedAt ?? 0) ? b : a));
  return { agent: last.agent, id: last.id };
}

/** The tab's other sessions than this one. */
export function otherSessions(share: Share | undefined, session: SessionRef): ShareSession[] {
  return share?.sessions.filter((s) => !sameSession(s, session)) ?? [];
}

/** Whether the extension hides cookie and authorization headers before they
 *  leave the browser: when every session of the tab hides them. The app
 *  hides them from each session that asks, whatever reaches it. */
export const redacts = (share: Share) => share.sessions.every((s) => s.redact);

/** The tab's capture: full while any of its sessions asks for it. */
export const wantedMode = (share: Share): "light" | "full" => (share.sessions.some((s) => s.full) ? "full" : "light");

/** The list with one more entry: a repeat of the last one is counted, not added. */
export function withActivity(list: Activity[], entry: Omit<Activity, "count">): Activity[] {
  const last = list[list.length - 1];
  if (
    last &&
    last.command === entry.command &&
    last.detail === entry.detail &&
    last.label === entry.label &&
    last.title === entry.title &&
    last.error === entry.error
  ) {
    // the newest of the repeats says how big its result was and how long it took
    return [
      ...list.slice(0, -1),
      { ...last, at: entry.at, size: entry.size, ms: entry.ms, result: entry.result, count: last.count + 1 },
    ];
  }
  return [...list, { ...entry, count: 1 }].slice(-ACTIVITY_KEPT);
}

/** How much a tab is shared with: read only, with actions, or with
 *  actions and full capture for debugging. */
export type ShareLevel = "read" | "actions" | "full";

/** The ways to share a tab, as the Share menu offers them. */
export const SHARE_LEVELS: { level: ShareLevel; label: string; detail: string }[] = [
  {
    level: "read",
    label: "Share read only",
    detail: "The agent reads the console, network requests, storage, elements, styles and screenshots.",
  },
  {
    level: "actions",
    label: "Share with actions",
    detail: "The agent can also click, type, open pages and run JavaScript in this tab.",
  },
  {
    level: "full",
    label: "Share for full debugging",
    detail:
      "Actions, and full capture: the browser's warnings, response bodies and HttpOnly cookies. Chrome shows its debugging bar.",
  },
];

/** The ways to share a tab in this browser: full capture needs the debugger. */
export const shareLevels = () => SHARE_LEVELS.filter(({ level }) => level !== "full" || hasDebugger());

/** The way a tab is shared when the person has not chosen one for its site. */
export const DEFAULT_SHARE_LEVEL: ShareLevel = "actions";

/** The key in the extension's local storage that holds how each site was last shared. */
export const SITE_LEVELS = "siteShareLevels";

/** The level of a session's options on a shared tab. */
export const levelOf = (options: { actions?: boolean; full?: boolean }): ShareLevel =>
  options.full ? "full" : options.actions ? "actions" : "read";

/** How the person last shared the site, if they did. */
export async function siteLevel(origin: string): Promise<ShareLevel | null> {
  const stored = await chrome.storage.local.get(SITE_LEVELS);
  return (stored[SITE_LEVELS] as Record<string, ShareLevel> | undefined)?.[origin] ?? null;
}

/** Remembers how the person shared the site, for the next time they share it. */
export async function rememberSiteLevel(origin: string, level: ShareLevel): Promise<void> {
  const stored = await chrome.storage.local.get(SITE_LEVELS);
  const all = (stored[SITE_LEVELS] as Record<string, ShareLevel> | undefined) ?? {};
  await chrome.storage.local.set({ [SITE_LEVELS]: { ...all, [origin]: level } });
}

/**
 * Whether the site looks like a production site: not on this computer or
 * the local network, and with no word in its name such as dev, staging or
 * test.
 */
export function looksLikeProduction(origin: string): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname;
  } catch {
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host === "[::1]") return false;
  if (/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
  if (/\.(local|test|internal|lan|home|example|invalid)$/.test(host)) return false;
  return !/(^|[.-])(dev|develop|development|staging|stage|stg|test|testing|qa|uat|preview|sandbox|demo|local|int|integration)\d*([.-]|$)/.test(
    host,
  );
}

export async function rememberedShare(origin: string): Promise<SharedWith | null> {
  const stored = await chrome.storage.local.get(SHARED_ORIGINS);
  return (stored[SHARED_ORIGINS] as Record<string, SharedWith> | undefined)?.[origin] ?? null;
}

export async function rememberShare(origin: string, session: SharedWith): Promise<void> {
  const stored = await chrome.storage.local.get(SHARED_ORIGINS);
  const all = (stored[SHARED_ORIGINS] as Record<string, SharedWith> | undefined) ?? {};
  await chrome.storage.local.set({ [SHARED_ORIGINS]: { ...all, [origin]: session } });
}
