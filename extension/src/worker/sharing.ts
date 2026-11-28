// Sharing tabs with sessions. The worker attaches the browser's debugger
// to a shared tab, forwards its console and network events to the Pinrail
// app over the browser link, and answers the app's commands on the tab.
// Sharing ends when the person stops it in the panel or in the app, closes
// the tab, or dismisses the browser's debugging bar. A shared tab that
// moves to another site is paused until the person confirms it.

import { appUrl } from "../shared/app";
import { savedConnection } from "../shared/connection";
import { originOf } from "../shared/originMemory";
import {
  ACTIVITY,
  LINK_PROBLEM,
  SHARES,
  rememberShare,
  withActivity,
  type Activities,
  type Share,
  type ShareAnswer,
  type ShareRequest,
  type SharedWith,
  type Shares,
} from "../shared/share";
import { describe, runCommand } from "./commands";
import { PROTOCOL, debuggerMessage, heard, send, target, type Params } from "./debuggee";
import { createForwarder } from "./forwarding";
import { CommandError, createLink, type Command, type CommandResult, type LinkTab } from "./link";

let shares: Shares = {};
let activities: Activities = {};
/** resolves once the shared tabs are read from the session storage */
let ready: Promise<void> = Promise.resolve();
let listening = false;

const link = createLink({
  async connection() {
    const { port, token } = await savedConnection();
    return { url: appUrl(port), token };
  },
  tabs: () => Object.values(shares).map(linkTab),
  run: (command) => run(command),
  opened: () => forwarder.flush(),
  flush: () => forwarder.flush(),
  unshare: (tab) => void stop(tab),
  activity: (tab, command, detail) => record(tab, { command, detail }),
  refused: (tab, message) => void stop(tab, message),
  problem: (message) => void chrome.storage.session.set({ [LINK_PROBLEM]: message }),
});

const forwarder = createForwarder((tabId, events) => link.sendEvents(tabId, events));

function linkTab(share: Share): LinkTab {
  return {
    tab: share.tabId,
    agent: share.with.agent,
    session: share.with.id,
    url: share.url,
    title: share.title,
    state: share.state,
    actions: share.actions === true,
  };
}

async function save() {
  await chrome.storage.session.set({ [SHARES]: shares });
}

/** Adds to the list of what the agent did with a tab. */
function record(tabId: number, entry: { command: string; detail: string; error?: string }) {
  if (!shares[tabId]) return;
  activities = { ...activities, [tabId]: withActivity(activities[tabId] ?? [], { at: Date.now(), ...entry }) };
  void chrome.storage.session.set({ [ACTIVITY]: activities });
}

/** The commands that act on the page, which the person allows per tab. */
const ACTIONS = ["navigate", "eval"];

/** Runs a command of the app on a shared tab, and lists it for the person. */
async function run(command: Command): Promise<CommandResult> {
  await ready;
  const done = { command: command.command, detail: describe(command) };
  try {
    if (!shares[command.tab]) throw new CommandError("not_found", "This tab is no longer shared.");
    // the core checks this too; the extension does not take the core's word for it
    if (ACTIONS.includes(command.command) && !shares[command.tab].actions)
      throw new CommandError("actions_not_allowed", "The person has not allowed actions on this tab.");
    const answer = await runCommand(target(command.tab), command);
    record(command.tab, done);
    return answer;
  } catch (error) {
    record(command.tab, { ...done, error: (error as Error).message });
    // what the debugger refused is said in its own words
    if (error instanceof CommandError) throw error;
    throw new CommandError("browser_failed", debuggerMessage(error));
  }
}

/** The site of the page that a tab's main frame moved to, if it is a web page. */
function movedTo(method: string, params: Params): string | null {
  if (method !== "Page.frameNavigated" || params.frame?.parentId) return null;
  return originOf(params.frame.unreachableUrl ?? params.frame.url);
}

async function onEvent(source: chrome.debugger.Debuggee, method: string, params: Params = {}) {
  const tabId = source.tabId;
  if (tabId === undefined) return;
  heard(tabId, method, params);
  await ready;
  const share = shares[tabId];
  if (!share) return;

  const site = movedTo(method, params);
  if (site && site !== share.origin && share.state === "shared") {
    shares = { ...shares, [tabId]: { ...share, state: "paused", movedTo: site, url: params.frame.url } };
    forwarder.drop(tabId);
    await save();
    link.sendTabs();
    return;
  }
  if (site && site === share.origin && share.state === "paused") {
    // back on the site the person shared
    const { movedTo: _moved, ...back } = share;
    shares = { ...shares, [tabId]: { ...back, state: "shared", url: params.frame.url } };
    await save();
    link.sendTabs();
  }
  if (shares[tabId].state === "shared") forwarder.take(shares[tabId], method, params);
}

function onDetach(source: chrome.debugger.Debuggee) {
  // the person dismissed the browser's debugging bar, or the tab closed
  if (source.tabId !== undefined) void forget(source.tabId);
}

/** Listens to the debugger, once the person granted its permission. */
function listen() {
  if (listening || !chrome.debugger) return;
  listening = true;
  chrome.debugger.onEvent.addListener((source, method, params) => void onEvent(source, method, params as Params));
  chrome.debugger.onDetach.addListener(onDetach);
}

async function mark(tabId: number, share: Share | undefined) {
  try {
    await chrome.action.setBadgeText({ tabId, text: share ? "on" : (null as unknown as string) });
    if (share) await chrome.action.setBadgeBackgroundColor({ tabId, color: "#1f7a3a" });
    await chrome.action.setTitle({
      tabId,
      title: share ? `Pinrail: this tab is shared with ${share.with.name}` : "Pinrail",
    });
  } catch {
    // the tab is gone
  }
}

/** Turns on what the worker hears of a tab. The console replays the messages that the page still holds. */
async function enable(tabId: number) {
  const to = send(tabId);
  await to("Page.enable");
  await to("Network.enable");
  await to("Log.enable");
  await to("Runtime.enable");
}

async function share(tabId: number, session: SharedWith, reload: boolean): Promise<ShareAnswer> {
  listen();
  if (!chrome.debugger) return { ok: false, error: "Allow Pinrail to use the debugger to share a tab." };
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const origin = originOf(tab?.url);
  if (!tab || !origin) return { ok: false, error: "Pinrail can share web pages only." };
  await chrome.storage.session.set({ [LINK_PROBLEM]: null });
  // the app takes the tab before the first event of it
  if (!(await link.start())) {
    if (Object.keys(shares).length === 0) link.stop();
    const { [LINK_PROBLEM]: problem } = await chrome.storage.session.get(LINK_PROBLEM);
    return { ok: false, error: (problem as string | null) ?? "The Pinrail app could not be reached." };
  }
  const before = shares[tabId];
  if (!before) {
    try {
      await chrome.debugger.attach({ tabId }, PROTOCOL);
    } catch (error) {
      if (Object.keys(shares).length === 0) link.stop();
      return { ok: false, error: `The browser did not let Pinrail read this tab: ${debuggerMessage(error)}` };
    }
  }
  shares = {
    ...shares,
    [tabId]: {
      tabId,
      with: session,
      origin,
      url: tab.url ?? "",
      title: tab.title ?? "",
      state: "shared",
      redact: before?.redact ?? true,
      frameId: before?.frameId,
      told: false,
      sharedAt: Date.now(),
    },
  };
  activities = { ...activities, [tabId]: [] };
  await Promise.all([save(), chrome.storage.session.set({ [ACTIVITY]: activities })]);
  link.sendTabs();
  void mark(tabId, shares[tabId]);
  void rememberShare(origin, session);
  try {
    if (!before) {
      const { frameTree } = await send(tabId)("Page.getFrameTree");
      shares = { ...shares, [tabId]: { ...shares[tabId], frameId: frameTree.frame.id } };
      await save();
      await enable(tabId);
    }
    if (reload) await send(tabId)("Page.reload");
  } catch (error) {
    await stop(tabId);
    return { ok: false, error: `The browser did not let Pinrail read this tab: ${debuggerMessage(error)}` };
  }
  return { ok: true };
}

/** Forgets a tab that is no longer shared, and tells the app. */
async function forget(tabId: number, problem?: string) {
  await ready;
  if (!shares[tabId]) return;
  const { [tabId]: _gone, ...left } = shares;
  const { [tabId]: _list, ...lists } = activities;
  shares = left;
  activities = lists;
  forwarder.forget(tabId);
  await chrome.storage.session.set({ [SHARES]: shares, [ACTIVITY]: activities });
  if (problem) await chrome.storage.session.set({ [LINK_PROBLEM]: problem });
  link.sendTabs();
  if (Object.keys(shares).length === 0) link.stop();
  void mark(tabId, undefined);
}

/** Stops sharing a tab: the debugger lets go of it. */
async function stop(tabId: number, problem?: string) {
  await ready;
  if (!shares[tabId]) return;
  await chrome.debugger?.detach({ tabId }).catch(() => {});
  await forget(tabId, problem);
}

async function change(tabId: number, with_: (share: Share) => Share): Promise<ShareAnswer> {
  const share = shares[tabId];
  if (!share) return { ok: false, error: "This tab is not shared." };
  shares = { ...shares, [tabId]: with_(share) };
  await save();
  link.sendTabs();
  return { ok: true };
}

async function onRequest(request: ShareRequest): Promise<ShareAnswer> {
  await ready;
  switch (request.type) {
    case "share-tab":
      return share(request.tabId, request.with, request.reload);
    case "stop-sharing":
      await stop(request.tabId);
      return { ok: true };
    case "share-moved-tab":
      return change(request.tabId, ({ movedTo: site, ...share }) => {
        if (site) void rememberShare(site, share.with);
        return { ...share, origin: site ?? share.origin, state: "shared" };
      });
    case "set-redact":
      return change(request.tabId, (share) => ({ ...share, redact: request.redact }));
    case "set-actions":
      return change(request.tabId, (share) => ({ ...share, actions: request.actions }));
    case "set-told":
      return change(request.tabId, (share) => ({ ...share, told: true }));
  }
}

const REQUESTS = ["share-tab", "stop-sharing", "share-moved-tab", "set-redact", "set-actions", "set-told"];

/** Reads the shared tabs a stopped worker left, and takes them up again. */
async function restore() {
  const stored = await chrome.storage.session.get([SHARES, ACTIVITY]);
  shares = (stored[SHARES] as Shares | undefined) ?? {};
  activities = (stored[ACTIVITY] as Activities | undefined) ?? {};
  for (const share of Object.values(shares)) {
    try {
      // the debugger is still attached when the worker alone was stopped
      await send(share.tabId)("Page.enable");
    } catch {
      const { [share.tabId]: _gone, ...left } = shares;
      shares = left;
    }
  }
  await save();
  if (Object.keys(shares).length > 0) void link.start();
}

/** Starts sharing in the worker: its messages, and the tabs it follows. */
export function watchSharing() {
  listen();
  ready = restore();
  chrome.permissions.onAdded.addListener(listen);
  chrome.runtime.onMessage.addListener((message: ShareRequest, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !REQUESTS.includes(message?.type)) return false;
    void onRequest(message).then(reply, (error: unknown) => reply({ ok: false, error: (error as Error).message }));
    return true;
  });
  chrome.tabs.onRemoved.addListener((tabId) => void forget(tabId));
  chrome.tabs.onUpdated.addListener((tabId, changed, tab) => {
    // the app shows the page's address and title beside the session
    if (changed.url === undefined && changed.title === undefined) return;
    void ready.then(() => {
      const share = shares[tabId];
      if (!share || (share.url === tab.url && share.title === tab.title)) return;
      void change(tabId, (share) => ({ ...share, url: tab.url ?? share.url, title: tab.title ?? share.title }));
    });
  });
  // the minute's alarm wakes a stopped worker, which opens the link again
  chrome.alarms.onAlarm.addListener(() => {
    void ready.then(() => {
      if (Object.keys(shares).length > 0) void link.start();
    });
  });
}
