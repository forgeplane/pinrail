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
import type { ConsoleEntry } from "../shared/capture";
import { describe, runCommand, runSourceCommand } from "./commands";
import { injectCapture, registerCapture, sitePattern, unregisterCapture, watchRequests } from "./light";
import { PROTOCOL, debuggerMessage, heard, send, target, type Params } from "./debuggee";
import { createForwarder } from "./forwarding";
import { debuggerRefusal, runWithoutDebugger } from "./scripted";
import { CommandError, createLink, type Command, type CommandResult, type LinkTab } from "./link";

let shares: Shares = {};
let activities: Activities = {};
/** resolves once the shared tabs are read from the session storage */
let ready: Promise<void> = Promise.resolve();
let listening = false;
/** The web tab beside each open side panel, keyed by its runtime port. */
const panelTabs = new Map<chrome.runtime.Port, number | null>();
let lastActiveTab: number | null = null;

function currentActiveTab(): number | null {
  let active: number | null = null;
  for (const tabId of panelTabs.values()) if (tabId !== null) active = tabId;
  return active;
}

function syncActiveTab() {
  const next = currentActiveTab();
  if (next === lastActiveTab) return;
  lastActiveTab = next;
  link.sendActiveTab(next);
}

const link = createLink({
  async connection() {
    const { port, token } = await savedConnection();
    return { url: appUrl(port), token };
  },
  tabs: () => Object.values(shares).map(linkTab),
  activeTab: currentActiveTab,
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
    capture: share.mode === "full" ? "full" : "light",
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
    const share = shares[command.tab];
    if (share.mode !== "full" && command.command === "body")
      throw new CommandError(
        "invalid",
        "Response bodies are kept in full capture only: the person turns it on for the tab in the Pinrail side panel.",
      );
    const answer =
      command.command === "source"
        ? await runSourceCommand(command.tab, command.params)
        : share.mode === "full"
          ? await runCommand(target(command.tab), command)
          : ((await runWithoutDebugger(command.tab, command)) ??
            (await whileAttached(command.tab, () => runCommand(target(command.tab), command))));
    record(command.tab, done);
    return answer;
  } catch (error) {
    record(command.tab, { ...done, error: (error as Error).message });
    // what the debugger refused is said in its own words
    if (error instanceof CommandError) throw error;
    const what = `pinrail browser ${command.command}`;
    const said = debuggerMessage(error);
    throw new CommandError("browser_failed", (await debuggerRefusal(command.tab, said, what)) ?? said);
  }
}

/** Why the debugger could not be attached for full capture. */
async function refusedFullCapture(tabId: number, error: unknown): Promise<string> {
  const said = debuggerMessage(error);
  return (
    (await debuggerRefusal(tabId, said, "Full capture")) ?? `The browser did not let Pinrail read this tab: ${said}`
  );
}

/** How many commands of each light share hold the debugger. */
const holding = new Map<number, number>();

/** Runs `work` with the debugger attached to a light share's tab, and lets it go after. */
async function whileAttached<T>(tabId: number, work: () => Promise<T>): Promise<T> {
  const held = holding.get(tabId) ?? 0;
  holding.set(tabId, held + 1);
  try {
    if (held === 0) {
      listen();
      await chrome.debugger.attach({ tabId }, PROTOCOL);
      await send(tabId)("Page.enable");
      await send(tabId)("Runtime.enable");
    }
    return await work();
  } finally {
    const left = (holding.get(tabId) ?? 1) - 1;
    if (left > 0) holding.set(tabId, left);
    else {
      holding.delete(tabId);
      // Chrome takes the debugging bar away a moment after this
      if (shares[tabId]?.mode !== "full") await chrome.debugger.detach({ tabId }).catch(() => {});
    }
  }
}

/** Starts light capture of a tab: the capture scripts for its site, in it now or from its reload. */
async function captureLightly(tabId: number, origin: string, reload: boolean) {
  await registerCapture(origin);
  if (reload) await chrome.tabs.reload(tabId);
  else await injectCapture(tabId);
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
  // a light share has the debugger only while a command runs, and takes its events from the page
  if (!share || share.mode !== "full") return;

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
  // the person dismissed the browser's debugging bar, or the tab closed; a
  // light share lets the debugger go after each command
  if (source.tabId !== undefined && shares[source.tabId]?.mode === "full") void forget(source.tabId);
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

async function share(tabId: number, session: SharedWith, reload: boolean, full = false): Promise<ShareAnswer> {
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
  const mode = before?.mode ?? (full ? "full" : "light");
  if (!before && mode === "full") {
    try {
      await chrome.debugger.attach({ tabId }, PROTOCOL);
    } catch (error) {
      if (Object.keys(shares).length === 0) link.stop();
      return { ok: false, error: await refusedFullCapture(tabId, error) };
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
      mode,
      frameId: before?.frameId,
      sharedAt: Date.now(),
    },
  };
  activities = { ...activities, [tabId]: [] };
  await Promise.all([save(), chrome.storage.session.set({ [ACTIVITY]: activities })]);
  link.sendTabs();
  void mark(tabId, shares[tabId]);
  void rememberShare(origin, session);
  try {
    if (mode === "light") {
      if (!before) await captureLightly(tabId, origin, reload);
      else if (reload) await chrome.tabs.reload(tabId);
    } else {
      if (!before) {
        const { frameTree } = await send(tabId)("Page.getFrameTree");
        shares = { ...shares, [tabId]: { ...shares[tabId], frameId: frameTree.frame.id } };
        await save();
        await enable(tabId);
      }
      if (reload) await send(tabId)("Page.reload");
    }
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
  const gone = _gone as Share;
  if (gone.mode !== "full") {
    const pattern = sitePattern(gone.origin);
    const used = Object.values(shares).some((s) => s.mode !== "full" && sitePattern(s.origin) === pattern);
    if (!used) await unregisterCapture(gone.origin);
  }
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
      return share(request.tabId, request.with, request.reload, request.full);
    case "set-mode":
      return setMode(request.tabId, request.full);
    case "stop-sharing":
      await stop(request.tabId);
      return { ok: true };
    case "share-moved-tab": {
      const answer = await change(request.tabId, ({ movedTo: site, ...share }) => {
        if (site) void rememberShare(site, share.with);
        return { ...share, origin: site ?? share.origin, state: "shared" };
      });
      const moved = shares[request.tabId];
      if (answer.ok && moved?.mode !== "full") await captureLightly(request.tabId, moved.origin, false).catch(() => {});
      return answer;
    }
    case "set-redact":
      return change(request.tabId, (share) => ({ ...share, redact: request.redact }));
    case "set-actions":
      return change(request.tabId, (share) => ({ ...share, actions: request.actions }));
  }
}

const REQUESTS = ["share-tab", "stop-sharing", "share-moved-tab", "set-redact", "set-actions", "set-mode"];

/** Turns full capture of a shared tab on, with the debugger attached all the time, or off. */
async function setMode(tabId: number, full: boolean): Promise<ShareAnswer> {
  const share = shares[tabId];
  if (!share) return { ok: false, error: "This tab is not shared." };
  if ((share.mode === "full") === full) return { ok: true };
  try {
    if (full) {
      await chrome.debugger.attach({ tabId }, PROTOCOL);
      const { frameTree } = await send(tabId)("Page.getFrameTree");
      shares = { ...shares, [tabId]: { ...share, mode: "full", frameId: frameTree.frame.id } };
      await enable(tabId);
    } else {
      shares = { ...shares, [tabId]: { ...share, mode: "light" } };
      await chrome.debugger.detach({ tabId }).catch(() => {});
      await captureLightly(tabId, share.origin, false);
    }
  } catch (error) {
    return { ok: false, error: await refusedFullCapture(tabId, error) };
  }
  await save();
  link.sendTabs();
  return { ok: true };
}

/** What the light capture scripts of a tab caught: the console, and navigations among the requests. */
function onPageConsole(tabId: number | undefined, frameId: number | undefined, entries: ConsoleEntry[]) {
  if (tabId === undefined || frameId !== 0) return;
  const share = shares[tabId];
  if (!share || share.mode === "full" || share.state !== "shared") return;
  const markers = entries
    .filter((e) => e.kind === "navigation" || e.kind === "load")
    .map((e) => ({
      marker: e.kind,
      url: e.kind === "navigation" ? e.text.replace(/^Navigated to /, "") : "",
      at: e.at,
    }));
  forwarder.push(share, { console: entries, network: markers });
}

/** A light share's tab moved to another site, or back: what the debugger says of a full share. */
async function onMoved(tabId: number, url: string) {
  const share = shares[tabId];
  if (!share || share.mode === "full") return;
  const site = originOf(url);
  if (!site) return;
  if (site !== share.origin && share.state === "shared") {
    shares = { ...shares, [tabId]: { ...share, state: "paused", movedTo: site, url } };
    forwarder.drop(tabId);
  } else if (site === share.origin && share.state === "paused") {
    const { movedTo: _moved, ...back } = share;
    shares = { ...shares, [tabId]: { ...back, state: "shared", url } };
  } else return;
  await save();
  link.sendTabs();
}

/** Reads the shared tabs a stopped worker left, and takes them up again. */
async function restore() {
  const stored = await chrome.storage.session.get([SHARES, ACTIVITY]);
  shares = (stored[SHARES] as Shares | undefined) ?? {};
  activities = (stored[ACTIVITY] as Activities | undefined) ?? {};
  for (const share of Object.values(shares)) {
    try {
      // the debugger is still attached when the worker alone was stopped;
      // a light share's scripts stay registered
      if (share.mode === "full") await send(share.tabId)("Page.enable");
      else await registerCapture(share.origin);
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
  watchRequests(
    (tabId, request) => {
      const share = shares[tabId];
      if (!share || share.mode === "full" || share.state !== "shared") return null;
      // the request for the next page, when it is of another site, is that site's
      if (request.type === "main_frame" && originOf(request.url) !== share.origin) return null;
      return { redact: share.redact };
    },
    (tabId, update) => {
      const share = shares[tabId];
      if (share) forwarder.push(share, { network: [update] });
    },
  );
  chrome.runtime.onMessage.addListener((message: { type?: string; entries?: ConsoleEntry[] }, sender) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "page-console") return false;
    void ready.then(() => onPageConsole(sender.tab?.id, sender.frameId, message.entries ?? []));
    return false;
  });
  chrome.runtime.onMessage.addListener((message: ShareRequest, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !REQUESTS.includes(message?.type)) return false;
    void onRequest(message).then(reply, (error: unknown) => reply({ ok: false, error: (error as Error).message }));
    return true;
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "panel" || port.sender?.id !== chrome.runtime.id) return;
    panelTabs.set(port, null);
    port.onMessage.addListener((message: { type?: string; tabId?: number | null }) => {
      if (message?.type !== "active-tab") return;
      panelTabs.set(port, typeof message.tabId === "number" ? message.tabId : null);
      syncActiveTab();
    });
    port.onDisconnect.addListener(() => {
      panelTabs.delete(port);
      syncActiveTab();
    });
  });
  chrome.tabs.onRemoved.addListener((tabId) => void forget(tabId));
  chrome.tabs.onUpdated.addListener((tabId, changed, tab) => {
    if (changed.url !== undefined) void ready.then(() => onMoved(tabId, changed.url!));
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
