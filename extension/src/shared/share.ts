// Sharing a tab with a session: what the extension keeps of each shared
// tab, the list of what the agent did with it, and what the side panel
// asks of the service worker. The shared tabs and the lists live in the
// extension's session storage, so they outlast a restart of the service
// worker and end with the browser.

import type { SessionRef } from "./originMemory";

/** A session, with the name the panel shows for it. */
export type SharedWith = SessionRef & { name: string };

/** A tab that the person shares with a session. */
export type Share = {
  tabId: number;
  with: SharedWith;
  /** the site the person agreed to share, such as `http://localhost:5173` */
  origin: string;
  url: string;
  title: string;
  /** `paused` after the tab moved to another site, until the person confirms */
  state: "shared" | "paused";
  /** the site the tab moved to, while it is paused */
  movedTo?: string;
  /** whether cookie and authorization headers are hidden from the agent */
  redact: boolean;
  /** light, the default, reads the tab without keeping the browser's debugger
   *  attached, so Chrome shows no debugging bar; full keeps it attached, for
   *  the browser's own warnings and response bodies */
  mode?: "light" | "full";
  /** whether the agent may navigate the tab and run JavaScript in it; off until the person turns it on */
  actions?: boolean;
  /** the browser's id of the tab's main frame */
  frameId?: string;
  /** whether the person answered the offer to tell the agent */
  told: boolean;
  sharedAt: number;
};

/** Something the agent did with a shared tab. */
export type Activity = {
  at: number;
  /** the command, such as `console` or `screenshot` */
  command: string;
  /** its options, as the agent gave them */
  detail: string;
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
export type Activities = Record<number, Activity[]>;

/** What the side panel asks of the service worker about sharing. */
export type ShareRequest =
  | { type: "share-tab"; tabId: number; with: SharedWith; reload: boolean; full?: boolean }
  | { type: "set-mode"; tabId: number; full: boolean }
  | { type: "stop-sharing"; tabId: number }
  /** share the site that a paused tab moved to */
  | { type: "share-moved-tab"; tabId: number }
  | { type: "set-redact"; tabId: number; redact: boolean }
  | { type: "set-actions"; tabId: number; actions: boolean }
  | { type: "set-told"; tabId: number };

/** Whether the service worker did it, or why not. */
export type ShareAnswer = { ok: true } | { ok: false; error: string };

export function sendShare(request: ShareRequest): Promise<ShareAnswer> {
  return chrome.runtime.sendMessage(request);
}

/** The list with one more entry: a repeat of the last one is counted, not added. */
export function withActivity(list: Activity[], entry: Omit<Activity, "count">): Activity[] {
  const last = list[list.length - 1];
  if (last && last.command === entry.command && last.detail === entry.detail && last.error === entry.error) {
    return [...list.slice(0, -1), { ...last, at: entry.at, count: last.count + 1 }];
  }
  return [...list, { ...entry, count: 1 }].slice(-ACTIVITY_KEPT);
}

/** The message the panel offers to send the agent after sharing a tab. */
export function sharedMessage(origin: string): string {
  return `The tab ${origin} is shared with you. Run \`pinrail browser --help\`.`;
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
