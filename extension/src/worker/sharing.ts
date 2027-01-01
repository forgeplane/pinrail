// Sharing tabs with sessions. The worker attaches the browser's debugger
// to a shared tab, forwards its console and network events to the Pinrail
// app over the browser link, and answers the app's commands on the tab.
// A tab can be shared with several sessions, each with its own options.
// Stopping in a session's panel or in the app ends sharing with that
// session alone; closing the tab or dismissing the browser's debugging bar
// ends it for all of them. A shared tab that moves to another site is
// paused until the person confirms it.

import { runScrollCommand } from "./scroll";
import { activityLabel } from "../shared/actions";
import { ACTIONS, keptResult, resultSize, RESULTS, withResult, type Results } from "../shared/activityRows";
import { appUrl } from "../shared/app";
import { hasDebugger, needsDebugger } from "../shared/debugger";
import { savedConnection } from "../shared/connection";
import { originOf, type SessionRef } from "../shared/originMemory";
import { browserAlone } from "../shared/pairing";
import {
  ACTIVITY,
  LINK_PROBLEM,
  NETWORKS,
  SHARES,
  otherSessions,
  redacts,
  rememberShare,
  sameSession,
  sessionKey,
  sessionOf,
  wantedMode,
  withActivity,
  type Activity,
  type Activities,
  type Share,
  type ShareAnswer,
  type ShareRequest,
  type ShareSession,
  type SharedWith,
  type Shares,
  type Throttle,
} from "../shared/share";
import type { ConsoleEntry } from "../shared/capture";
import { RECORD_REQUESTS, RECORDING_NOW, type RecordingNow, type RecordRequest, type Step } from "../shared/recording";
import { contentsOf, type DialogContext, type OpenDialog } from "./actions";
import { runA11yCommand } from "./a11y";
import { describe, runCommand, runSourceCommand } from "./commands";
import { injectCapture, registerCapture, sitePattern, unregisterCapture, watchRequests } from "./light";
import { PROTOCOL, debuggerMessage, heard, send, target, type Params } from "./debuggee";
import { createForwarder } from "./forwarding";
import { FRAMEWORK_TRIES_MS, frameworkIn } from "../shared/framework";
import { withoutDrawings } from "./cleanPage";
import { debuggerRefusal, onlyWithDebugger, runWithoutDebugger } from "./scripted";
import { CommandError, createLink, type Command, type CommandResult, type LinkTab } from "./link";
import { clearSpotlight, spotlightCommand } from "./spotlight";
import { LeftTab, whileOn, type MayShow } from "./visibleTab";
import {
  draftSteps,
  dropDrafts,
  limitScreenshots,
  markSent,
  pruneDrafts,
  recordingNow,
  recordStep,
  runReplayCommand,
  startButtonRecording,
  startRecording,
  stopButtonRecording,
  stopRecording,
} from "./recording";
import { runStorageCommand } from "./storage";
import { runWaitCommand } from "./wait";

let shares: Shares = {};
let activities: Activities = {};
/** resolves once the shared tabs are read from the session storage */
let ready: Promise<void> = Promise.resolve();
let listening = false;
/** The web tab beside each open side panel, keyed by its runtime port. */
const panelTabs = new Map<chrome.runtime.Port, number | null>();
let lastActiveTab: number | null = null;
/** Whether the person lets agents open tabs of their own, as the app said last. The link stays open for it. */
let agentTabs = false;
/** The tab group of each session's own tabs, by session. */
const GROUPS = "agentTabGroups";

/** Whether the link should be open: while a tab is shared, or agents may open tabs. */
const linkWanted = () => Object.keys(shares).length > 0 || agentTabs;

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
  unshare: (tab, session, close) => void (close ? closeOrLeave(tab, session) : leave(tab, session)),
  activity: (tab, session, command, detail) => record(tab, session, { command, detail }),
  refusedCommand: (tab, session, command, error) => record(tab, session, { ...listed(command), error, refused: true }),
  refused: (tab, session, message) => void leave(tab, session, message),
  problem: (message) => void chrome.storage.session.set({ [LINK_PROBLEM]: message }),
});

const forwarder = createForwarder((tabId, events) => link.sendEvents(tabId, events));

function linkTab(share: Share): LinkTab {
  return {
    tab: share.tabId,
    sessions: share.sessions.map((s) => ({
      agent: s.agent,
      session: s.id,
      actions: s.actions === true,
      redact: s.redact,
      own: s.own === true,
    })),
    url: share.url,
    title: share.title,
    state: share.state,
    capture: share.mode === "full" ? "full" : "light",
    recording: share.recording === true,
    browser: browserAlone(),
    ...(share.framework ? { framework: share.framework } : {}),
  };
}

/** The timers of each tab that look for its page's framework. */
const frameworkTimers = new Map<number, ReturnType<typeof setTimeout>[]>();

/** Looks for the framework of a shared tab's page, a few times while it
 *  draws, and tells the app when it is found. */
function detectFramework(tabId: number) {
  frameworkTimers.get(tabId)?.forEach(clearTimeout);
  let found = false;
  const timers = FRAMEWORK_TRIES_MS.map((ms) =>
    setTimeout(() => {
      if (found || shares[tabId]?.state !== "shared") return;
      void frameworkIn(tabId).then((name) => {
        if (!name || found) return;
        found = true;
        if (shares[tabId] && shares[tabId].framework !== name)
          void change(tabId, (share) => ({ ...share, framework: name }));
      });
    }, ms),
  );
  frameworkTimers.set(tabId, timers);
}

const NOT_SHARED: ShareAnswer = { ok: false, error: "This tab is not shared with this session." };

async function save() {
  await chrome.storage.session.set({ [SHARES]: shares });
}

/** Adds to the list of what a session's agent did with a tab. */
function record(tabId: number, session: SessionRef, entry: Omit<Activity, "at" | "count">) {
  if (!sessionOf(shares[tabId], session)) return;
  const lists = activities[tabId] ?? {};
  const key = sessionKey(session);
  const list = withActivity(lists[key] ?? [], { at: Date.now(), ...entry });
  activities = { ...activities, [tabId]: { ...lists, [key]: list } };
  void chrome.storage.session.set({ [ACTIVITY]: activities });
}

let results: Results | null = null;

/** Keeps the start of a script's result for the person, and answers the id it is kept under. */
async function keepResult(tabId: number, result: unknown): Promise<string> {
  results ??= ((await chrome.storage.session.get(RESULTS))[RESULTS] as Results | undefined) ?? {};
  const id = `${tabId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  results = withResult(results, id, keptResult(result));
  await chrome.storage.session.set({ [RESULTS]: results });
  return id;
}

/** Tabs that currently have `chrome.debugger` attached by this worker. */
const attached = new Set<number>();
/** Open JavaScript dialogs (`alert`/`confirm`/`prompt`) keyed by tab id. */
const openDialogs = new Map<number, OpenDialog>();

function dialogContext(tabId: number): DialogContext {
  return {
    get: () => openDialogs.get(tabId),
    clear: () => {
      openDialogs.delete(tabId);
    },
  };
}

/** A command as the person's list shows it: its title, and the action's label or its options. */
function listed(command: Pick<Command, "command" | "params" | "title">) {
  const label = activityLabel(command.command, command.params);
  return {
    command: command.command,
    detail: label ? "" : describe(command as Command),
    ...(label ? { label } : {}),
    ...(command.title ? { title: command.title } : {}),
    ...(command.command === "eval" ? { script: String(command.params.expression ?? "") } : {}),
  };
}

/** Takes a screenshot for an agent, and drops it when the tab left the site it is shared on meanwhile. */
async function onSharedSite(tabId: number, mayShow: MayShow, take: () => Promise<CommandResult>) {
  try {
    return await whileOn(tabId, mayShow, take);
  } catch (error) {
    if (!(error instanceof LeftTab)) throw error;
    throw new CommandError(
      "browser_failed",
      "The tab went to another site while its screenshot was taken, so there is no screenshot.",
    );
  }
}

/** Runs a command of the app on a shared tab, and lists it for the person. */
async function run(command: Command): Promise<CommandResult> {
  await ready;
  if (command.command === "open") return openOwnTab(command);
  const done = listed(command);
  const session = { agent: command.agent, id: command.session };
  const started = Date.now();
  try {
    const entry = sessionOf(shares[command.tab], session);
    if (!entry) throw new CommandError("not_found", "This tab is no longer shared with this session.");
    if (command.command === "capture") return await setOwnCapture(command, entry);
    if (command.command === "close") {
      if (!entry.own)
        throw new CommandError(
          "invalid",
          "This tab is the person's. Close only the tabs you opened with pinrail browser open.",
        );
      await chrome.tabs.remove(command.tab);
      return { result: { tab: command.tab } };
    }
    // the core checks this too; the extension does not take the core's word for it
    if (ACTIONS.includes(command.command) && !entry.actions)
      throw new CommandError("actions_not_allowed", "The person has not allowed actions on this tab.");
    const share = shares[command.tab];
    if (!hasDebugger()) {
      const only = onlyWithDebugger(command);
      if (only) throw new CommandError("invalid", needsDebugger(only));
    }
    // the agent then sends the files themselves
    if (command.command === "upload" && !contentsOf(command.params) && (command.params.remote || !hasDebugger()))
      throw new CommandError("files_needed", "The browser cannot read the files by their paths. Send their content.");
    if (command.command === "throttle") {
      const answer = await throttle(command.tab, throttleOf(command.params));
      record(command.tab, session, { ...done, ms: Date.now() - started });
      return answer;
    }
    if (share.mode !== "full" && command.command === "body")
      throw new CommandError(
        "invalid",
        "Response bodies are kept in full capture only: the person turns it on for the tab in the Pinrail side panel.",
      );
    // the outline of the command before goes when the agent takes a screenshot
    if (command.command === "screenshot") await clearSpotlight(command.tab);
    const dialogs = dialogContext(command.tab);
    // the agent's own tab may go to any site; the person shared one site of theirs
    const mayShow: MayShow = (url) =>
      agentsOwn(share) ||
      originOf(url) === share.origin ||
      // full capture hears of a move from the debugger, also where Chrome gives no address
      (url === undefined && share.mode === "full" && shares[command.tab]?.state === "shared");
    const inTab = async () =>
      share.mode === "full"
        ? await runCommand(target(command.tab), command, dialogs)
        : ((await runWithoutDebugger(command.tab, command, mayShow)) ??
          (await whileAttached(command.tab, () => runCommand(target(command.tab), command, dialogs))));
    const answer =
      command.command === "source"
        ? await runSourceCommand(
            command.tab,
            command.params,
            share.mode === "full"
              ? (work) => work(target(command.tab))
              : command.params.debugger && hasDebugger()
                ? (work) => whileAttached(command.tab, () => work(target(command.tab)))
                : undefined,
          )
        : command.command === "replay"
          ? await runReplayCommand(command.tab, share.recording === true, command.params)
          : command.command === "storage"
            ? await runStorageCommand(command.tab, share.url, command.params, entry.redact, share.mode === "full")
            : command.command === "a11y"
              ? await runA11yCommand(command.tab, command.params)
              : command.command === "wait"
                ? await runWaitCommand(command.tab, command.params)
                : command.command === "scroll"
                  ? await runScrollCommand(command.tab, command.params)
                  : command.command === "screenshot"
                    ? await onSharedSite(command.tab, mayShow, () => withoutDrawings(command.tab, inTab))
                    : await inTab();
    // in light capture, what the page logged while it loaded comes from its
    // content script, behind the debugger's load event: it goes out first
    if (share.mode !== "full" && (answer.result as { loaded?: boolean } | undefined)?.loaded === true) {
      await pageLoaded(command.tab, started, PAGE_LOAD_WITHIN);
      forwarder.flush();
    }
    const size = resultSize(command.command, answer.result);
    const result = command.command === "eval" ? await keepResult(command.tab, answer.result) : undefined;
    record(command.tab, session, {
      ...done,
      ms: Date.now() - started,
      ...(size ? { size } : {}),
      ...(result ? { result } : {}),
    });
    if (!openDialogs.has(command.tab)) void spotlightCommand(command.tab, command, share, entry);
    return answer;
  } catch (error) {
    if (error instanceof CommandError && error.kind === "files_needed") throw error;
    const refused = error instanceof CommandError && error.kind === "actions_not_allowed";
    record(command.tab, session, {
      ...done,
      error: refused ? "Refused: actions are not allowed on this tab" : (error as Error).message,
      ...(refused ? { refused } : {}),
    });
    // what the debugger refused is said in its own words
    if (error instanceof CommandError) throw error;
    const what = `pinrail browser ${command.command}`;
    const said = debuggerMessage(error);
    throw new CommandError("browser_failed", (await debuggerRefusal(command.tab, said, what)) ?? said);
  }
}

/** Asks the app whether agents may open tabs of their own, and opens or closes the link to match. */
async function checkAgentTabs() {
  const { port, token } = await savedConnection();
  if (!token) agentTabs = false;
  else {
    try {
      const response = await fetch(`${appUrl(port)}/api/v1/browser/link/wanted`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!response.ok) return;
      agentTabs = ((await response.json()) as { agent_tabs?: boolean }).agent_tabs === true;
    } catch {
      // the app is closed: the link tries again on its own
      return;
    }
  }
  if (linkWanted()) void link.start();
  else link.stop();
}

/** How long a new tab may take to load its page, in milliseconds. */
const OPENS_WITHIN = 10_000;

/**
 * A new tab's address and title, once the browser starts loading its page.
 * Chrome shows them only on a site the extension has access to; elsewhere
 * the debugger reads them, once the page has loaded. Answers whether the
 * extension has the site's access.
 */
async function addressed(tabId: number): Promise<{ url: string; title: string; access: boolean }> {
  const until = Date.now() + OPENS_WITHIN;
  for (;;) {
    const tab = await chrome.tabs.get(tabId);
    const late = Date.now() > until;
    const complete = tab.status === "complete";
    // Firefox runs no script in the page until it has loaded
    if (originOf(tab.url) && (hasDebugger() || complete || late))
      return { url: tab.url as string, title: tab.title ?? "", access: true };
    // before it starts the page, Firefox has the tab as blank and complete
    if ((complete && hasDebugger()) || late) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!hasDebugger()) throw new CommandError("browser_failed", "The new tab did not start loading the page.");
  if (!attached.has(tabId)) {
    await chrome.debugger.attach({ tabId }, PROTOCOL);
    attached.add(tabId);
  }
  const { targetInfo } = await send(tabId)("Target.getTargetInfo");
  if (!originOf(targetInfo?.url))
    throw new CommandError("browser_failed", "The new tab did not start loading the page.");
  return { url: targetInfo.url, title: targetInfo.title ?? "", access: false };
}

/** Puts a tab in the tab group of its session's own tabs, which is made on the first. */
async function groupOwnTab(tabId: number, session: SharedWith) {
  if (!chrome.tabGroups) return;
  const groups = ((await chrome.storage.session.get(GROUPS))[GROUPS] ?? {}) as Record<string, number>;
  const key = sessionKey(session);
  const known = groups[key];
  const exists = known !== undefined && (await chrome.tabGroups.get(known).catch(() => null)) !== null;
  const groupId = await chrome.tabs.group(exists ? { groupId: known, tabIds: [tabId] } : { tabIds: [tabId] });
  if (!exists) await chrome.tabGroups.update(groupId, { title: session.name, color: "purple" });
  await chrome.storage.session.set({ [GROUPS]: { ...groups, [key]: groupId } });
}

/** Whether the extension may add its scripts to the site's pages, which light capture needs. */
const hasSiteAccess = (origin: string) =>
  chrome.permissions.contains({ origins: [sitePattern(origin)] }).catch(() => false);

/**
 * Opens a tab of the session's own, in the background, in its session's
 * tab group, and shares it with the session with actions allowed. Light
 * capture reads it when the extension has the site's access; full capture
 * otherwise, since only a click of the person's can ask for that access.
 * The page loads again once shared, so that its console and requests are
 * read from the start.
 */
async function openOwnTab(command: Command): Promise<CommandResult> {
  const url = String(command.params.url ?? "");
  if (!originOf(url)) throw new CommandError("invalid", "Pinrail opens web pages only.");
  const session: SharedWith = { agent: command.agent, id: command.session, name: String(command.params.name ?? "") };
  const created = await chrome.tabs.create({ url, active: false });
  const tabId = created.id as number;
  try {
    const { url: at, title, access } = await addressed(tabId);
    await groupOwnTab(tabId, session);
    const full = !access || !(await hasSiteAccess(originOf(at) as string));
    const since = Date.now();
    const shared = await share(tabId, session, true, full, access ? undefined : { url: at, title });
    if (!shared.ok) throw new CommandError("browser_failed", shared.error);
    await changeSession(tabId, session, { actions: true, own: true });
    // without the debugger, the next command would run in the page that goes
    if (!hasDebugger()) await pageLoaded(tabId, since, OPENS_WITHIN);
  } catch (error) {
    await chrome.tabs.remove(tabId).catch(() => {});
    throw error;
  }
  return { result: { tab: tabId, url, capture: shares[tabId]?.mode === "full" ? "full" : "light" } };
}

/** Turns full capture of one of the session's own tabs on or off, as its agent asks. */
async function setOwnCapture(command: Command, entry: ShareSession): Promise<CommandResult> {
  if (!entry.own)
    throw new CommandError(
      "invalid",
      "This tab is the person's, who turns full capture on in the side panel. You change it only in the tabs you opened.",
    );
  const full = command.params.full === true;
  if (full && !hasDebugger()) throw new CommandError("invalid", needsDebugger("Full capture"));
  const share = shares[command.tab];
  if (!full && !(await hasSiteAccess(share.origin)))
    throw new CommandError(
      "invalid",
      `Light capture needs Pinrail's access to ${share.origin}, which it does not have. Ask the person to allow the site from the Pinrail side panel, or keep full capture.`,
    );
  const answer = await setMode(command.tab, { agent: command.agent, id: command.session }, full);
  if (!answer.ok) throw new CommandError("browser_failed", answer.error);
  return { result: { tab: command.tab, capture: shares[command.tab]?.mode === "full" ? "full" : "light" } };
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

async function detachIfIdle(tabId: number) {
  const share = shares[tabId];
  if (share?.mode === "full" || share?.throttle || (holding.get(tabId) ?? 0) > 0 || openDialogs.has(tabId)) return;
  if (!attached.has(tabId)) return;
  attached.delete(tabId);
  await chrome.debugger.detach({ tabId }).catch(() => {});
}

/** Runs `work` with the debugger attached to a light share's tab, and lets it go after. */
async function whileAttached<T>(tabId: number, work: () => Promise<T>): Promise<T> {
  if (!hasDebugger()) throw new CommandError("invalid", needsDebugger("This command"));
  const held = holding.get(tabId) ?? 0;
  holding.set(tabId, held + 1);
  try {
    if (!attached.has(tabId)) {
      listen();
      await chrome.debugger.attach({ tabId }, PROTOCOL);
      attached.add(tabId);
      await send(tabId)("Page.enable");
      await send(tabId)("Runtime.enable");
    }
    return await work();
  } finally {
    const left = (holding.get(tabId) ?? 1) - 1;
    if (left > 0) holding.set(tabId, left);
    else {
      holding.delete(tabId);
      // Chrome takes the debugging bar away a moment after this (unless a JS dialog is still open)
      await detachIfIdle(tabId);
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
/** Whether only agents that opened the tab use it: it then goes wherever
 *  they take it, with nobody to confirm the site. */
const agentsOwn = (share: Share) => share.sessions.length > 0 && share.sessions.every((s) => s.own);

function movedTo(method: string, params: Params): string | null {
  if (method !== "Page.frameNavigated" || params.frame?.parentId) return null;
  return originOf(params.frame.unreachableUrl ?? params.frame.url);
}

async function onEvent(source: chrome.debugger.Debuggee, method: string, params: Params = {}) {
  const tabId = source.tabId;
  if (tabId === undefined) return;
  if (method === "Page.javascriptDialogOpening") {
    openDialogs.set(tabId, {
      type: String(params.type ?? "alert"),
      message: String(params.message ?? ""),
      url: String(params.url ?? ""),
      default_prompt: String(params.defaultPrompt ?? ""),
    });
  } else if (method === "Page.javascriptDialogClosed") {
    openDialogs.delete(tabId);
    void detachIfIdle(tabId);
  }
  heard(tabId, method, params);
  await ready;
  const share = shares[tabId];
  // a light share has the debugger only while a command runs, and takes its events from the page
  if (!share || share.mode !== "full") return;

  const site = movedTo(method, params);
  if (site && site !== share.origin && share.state === "shared" && agentsOwn(share)) {
    shares = { ...shares, [tabId]: { ...share, origin: site, url: params.frame.url } };
    await save();
    link.sendTabs();
  } else if (site && site !== share.origin && share.state === "shared") {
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
  if (source.tabId !== undefined) {
    attached.delete(source.tabId);
    openDialogs.delete(source.tabId);
    if (shares[source.tabId]?.mode === "full") void forget(source.tabId);
    // the browser undoes the emulation with the debugger
    else if (shares[source.tabId]?.throttle) void dropThrottle(source.tabId);
  }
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
      title: share ? `Pinrail: this tab is shared with ${share.sessions.map((s) => s.name).join(", ")}` : "Pinrail",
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

/**
 * Shares a tab with a session, beside the sessions it is shared with
 * already. A paused tab is on a site that its sessions did not agree to,
 * so sharing it again is for this session alone. A session the tab is
 * shared with keeps its options.
 */
async function share(
  tabId: number,
  session: SharedWith,
  reload: boolean,
  full?: boolean,
  /** the tab's address and title, when Chrome hides them for want of the site's access */
  seen?: { url: string; title: string },
): Promise<ShareAnswer> {
  listen();
  if (full && !hasDebugger()) return { ok: false, error: needsDebugger("Full capture") };
  const tab = seen ?? (await chrome.tabs.get(tabId).catch(() => undefined));
  const origin = originOf(tab?.url);
  if (!tab || !origin) return { ok: false, error: "Pinrail can share web pages only." };
  await chrome.storage.session.set({ [LINK_PROBLEM]: null });
  // the app takes the tab before the first event of it
  if (!(await link.start())) {
    if (!linkWanted()) link.stop();
    const { [LINK_PROBLEM]: problem } = await chrome.storage.session.get(LINK_PROBLEM);
    return { ok: false, error: (problem as string | null) ?? "The Pinrail app could not be reached." };
  }
  const before = shares[tabId];
  const listsBefore = activities[tabId];
  const kept =
    before?.state === "paused" ? before.sessions.filter((s) => sameSession(s, session)) : (before?.sessions ?? []);
  const known = kept.find((s) => sameSession(s, session));
  const entry: ShareSession = {
    agent: session.agent,
    id: session.id,
    name: session.name,
    redact: known?.redact ?? true,
    actions: known?.actions,
    full: full ?? known?.full ?? false,
    sharedAt: known?.sharedAt ?? Date.now(),
  };
  const mode = before?.mode ?? (entry.full ? "full" : "light");
  if (!before && mode === "full") {
    try {
      if (!attached.has(tabId)) {
        await chrome.debugger.attach({ tabId }, PROTOCOL);
        attached.add(tabId);
      }
    } catch (error) {
      if (!linkWanted()) link.stop();
      return { ok: false, error: await refusedFullCapture(tabId, error) };
    }
  }
  const sessions = known ? kept.map((s) => (sameSession(s, session) ? entry : s)) : [...kept, entry];
  shares = {
    ...shares,
    [tabId]: {
      tabId,
      sessions,
      origin,
      url: tab.url ?? "",
      title: tab.title ?? "",
      state: "shared",
      mode,
      frameId: before?.frameId,
      sharedAt: before?.sharedAt ?? Date.now(),
    },
  };
  // the lists of the sessions that stay, and a new one for a session that joins
  const lists = Object.fromEntries(
    Object.entries(activities[tabId] ?? {}).filter(([key]) => sessions.some((s) => sessionKey(s) === key)),
  );
  activities = { ...activities, [tabId]: known ? lists : { ...lists, [sessionKey(session)]: [] } };
  await Promise.all([save(), chrome.storage.session.set({ [ACTIVITY]: activities })]);
  link.sendTabs();
  void mark(tabId, shares[tabId]);
  void rememberShare(origin, session);
  try {
    if (mode === "light") {
      // the capture scripts of a new site, in the tab now or from its reload
      if (!before || before.state === "paused") await captureLightly(tabId, origin, reload);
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
    if (before) {
      // the tab goes back to how it was shared, with all its sessions
      shares = { ...shares, [tabId]: before };
      activities = { ...activities, [tabId]: listsBefore ?? {} };
      await Promise.all([save(), chrome.storage.session.set({ [ACTIVITY]: activities })]);
      link.sendTabs();
      void mark(tabId, before);
    } else await stop(tabId);
    return { ok: false, error: `The browser did not let Pinrail read this tab: ${debuggerMessage(error)}` };
  }
  // once the page is captured, so that the scripts of both are not injected at once
  detectFramework(tabId);
  // the capture that the tab's sessions ask for now, such as full capture for the session that joined
  if (wantedMode(shares[tabId]) !== mode) {
    const answer = await applyMode(tabId);
    if (!answer.ok) shares = { ...shares, [tabId]: withSession(shares[tabId], session, { full: false }) };
    await save();
    link.sendTabs();
    return answer;
  }
  return { ok: true };
}

/** Forgets a tab that is no longer shared, and tells the app. */
async function forget(tabId: number, problem?: string) {
  await ready;
  if (!shares[tabId]) return;
  frameworkTimers.get(tabId)?.forEach(clearTimeout);
  frameworkTimers.delete(tabId);
  const { [tabId]: _gone, ...left } = shares;
  const { [tabId]: _list, ...lists } = activities;
  shares = left;
  activities = lists;
  forwarder.forget(tabId);
  await chrome.storage.session.set({ [SHARES]: shares, [ACTIVITY]: activities });
  const gone = _gone as Share;
  // the Record button's recording of the tab goes on
  if (gone.recording && buttonNow?.tabId !== tabId)
    await stopRecording(tabId, gone.origin, siteRecordedBesides(tabId, gone.origin));
  if (gone.mode !== "full") {
    const pattern = sitePattern(gone.origin);
    const used = Object.values(shares).some((s) => s.mode !== "full" && sitePattern(s.origin) === pattern);
    if (!used) await unregisterCapture(gone.origin);
  }
  if (problem) await chrome.storage.session.set({ [LINK_PROBLEM]: problem });
  link.sendTabs();
  if (!linkWanted()) link.stop();
  void clearSpotlight(tabId);
  void mark(tabId, undefined);
}

/** Stops sharing a tab with all its sessions: the debugger lets go of it. */
async function stop(tabId: number, problem?: string) {
  await ready;
  if (!shares[tabId]) return;
  attached.delete(tabId);
  openDialogs.delete(tabId);
  await chrome.debugger?.detach({ tabId }).catch(() => {});
  await forget(tabId, problem);
}

/** Stops sharing a tab with one session. The tab's capture stops with its last session. */
async function leave(tabId: number, session: SessionRef, problem?: string) {
  await ready;
  const share = shares[tabId];
  if (!sessionOf(share, session)) return;
  if (share.sessions.length === 1) return stop(tabId, problem);
  shares = { ...shares, [tabId]: { ...share, sessions: otherSessions(share, session) } };
  const { [sessionKey(session)]: _list, ...lists } = activities[tabId] ?? {};
  activities = { ...activities, [tabId]: lists };
  // full capture ends with the last session that asked for it
  await applyMode(tabId);
  await chrome.storage.session.set({ [SHARES]: shares, [ACTIVITY]: activities });
  if (problem) await chrome.storage.session.set({ [LINK_PROBLEM]: problem });
  link.sendTabs();
  void mark(tabId, shares[tabId]);
}

/** A tab the session's agent opened closes; any other tab stops being shared with the session. */
async function closeOrLeave(tabId: number, session: SessionRef) {
  await ready;
  if (sessionOf(shares[tabId], session)?.own) await chrome.tabs.remove(tabId).catch(() => {});
  else await leave(tabId, session);
}

/**
 * The person moved a tab out of the tab group of its session's own tabs:
 * it becomes theirs, so it stays open, and shared, when the session ends.
 */
async function onRegrouped(tabId: number, groupId: number) {
  await ready;
  const share = shares[tabId];
  if (!share?.sessions.some((s) => s.own)) return;
  const groups = ((await chrome.storage.session.get(GROUPS))[GROUPS] ?? {}) as Record<string, number>;
  for (const session of share.sessions)
    if (session.own && groups[sessionKey(session)] !== groupId) await changeSession(tabId, session, { own: false });
}

/** The tab with the options of one of its sessions changed. */
function withSession(share: Share, session: SessionRef, changes: Partial<ShareSession>): Share {
  return { ...share, sessions: share.sessions.map((s) => (sameSession(s, session) ? { ...s, ...changes } : s)) };
}

async function change(tabId: number, with_: (share: Share) => Share): Promise<ShareAnswer> {
  const share = shares[tabId];
  if (!share) return { ok: false, error: "This tab is not shared." };
  shares = { ...shares, [tabId]: with_(share) };
  await save();
  link.sendTabs();
  return { ok: true };
}

/** Changes the options of one of a tab's sessions. */
function changeSession(tabId: number, session: SessionRef, changes: Partial<ShareSession>): Promise<ShareAnswer> {
  if (!sessionOf(shares[tabId], session)) return Promise.resolve(NOT_SHARED);
  return change(tabId, (share) => withSession(share, session, changes));
}

async function onRequest(request: ShareRequest): Promise<ShareAnswer> {
  await ready;
  switch (request.type) {
    case "share-tab": {
      const shared = await share(request.tabId, request.with, request.reload, request.full);
      if (!shared.ok || request.actions === undefined) return shared;
      return changeSession(request.tabId, request.with, { actions: request.actions });
    }
    case "set-mode":
      return setMode(request.tabId, request.session, request.full);
    case "stop-sharing":
      await leave(request.tabId, request.session);
      return { ok: true };
    case "share-moved-tab": {
      // the session confirms the site the tab moved to, for itself
      const entry = sessionOf(shares[request.tabId], request.session);
      return entry ? share(request.tabId, entry, false) : NOT_SHARED;
    }
    case "set-redact":
      return changeSession(request.tabId, request.session, { redact: request.redact });
    case "set-actions":
      return changeSession(request.tabId, request.session, { actions: request.actions });
    case "set-recording":
      return setRecording(request.tabId, request.recording);
    case "stop-throttle":
      if (!shares[request.tabId]) return NOT_SHARED;
      await throttle(request.tabId, {});
      return { ok: true };
    case "mark-sent": {
      const recorded = Object.values(shares).filter(
        (share) => share.recording && share.state === "shared" && sessionOf(share, request.session),
      );
      await markSent(recorded.map((share) => share.tabId));
      return { ok: true };
    }
  }
}

const REQUESTS = [
  "share-tab",
  "stop-sharing",
  "share-moved-tab",
  "set-redact",
  "set-actions",
  "set-mode",
  "set-recording",
  "mark-sent",
  "stop-throttle",
];

/** The tab the Record button records, kept in step with the extension's session storage. */
let buttonNow: RecordingNow | null = null;

/** Whether another recorded tab is of the same site as this one, and so needs the site's recorder script. */
const siteRecordedBesides = (tabId: number, origin: string) =>
  Object.values(shares).some(
    (s) => s.tabId !== tabId && s.recording && sitePattern(s.origin) === sitePattern(origin),
  ) ||
  (buttonNow !== null && buttonNow.tabId !== tabId && sitePattern(buttonNow.origin) === sitePattern(origin));

/** The sites that the recorder records the tab on, for its toggle and for the Record button. */
const recordedSites = (tabId: number) => {
  const share = shares[tabId];
  return [
    ...(share?.recording === true && share.state === "shared" ? [share.origin] : []),
    ...(buttonNow?.tabId === tabId ? [buttonNow.origin] : []),
  ];
};

/** Whether the recorder records the tab: its toggle is on, or the Record button records it. */
const isRecorded = (tabId: number) => {
  const share = shares[tabId];
  return (share?.recording === true && share.state === "shared") || buttonNow?.tabId === tabId;
};

/** What the side panel's Record button asks of the worker. */
async function onRecordRequest(request: RecordRequest): Promise<unknown> {
  switch (request.type) {
    case "start-button-recording": {
      if (buttonNow) return { ok: false, error: "Pinrail is already recording a tab." };
      try {
        await startButtonRecording(request.tab, (now) => (buttonNow = now));
      } catch (error) {
        buttonNow = null;
        await chrome.storage.session.remove(RECORDING_NOW);
        return { ok: false, error: `The browser did not let Pinrail record this tab: ${(error as Error).message}` };
      }
      return { ok: true };
    }
    case "stop-button-recording": {
      const draft = await stopButtonRecording(
        (tabId) => shares[tabId]?.recording === true,
        (tabId, origin) => {
          buttonNow = null;
          return siteRecordedBesides(tabId, origin);
        },
      );
      buttonNow = null;
      return draft;
    }
    case "draft-steps":
      return draftSteps(request.id);
    case "drop-drafts":
      await dropDrafts(request.ids);
      return { ok: true };
  }
}

/** Turns recording a shared tab on or off. Turning it off forgets what was recorded. */
async function setRecording(tabId: number, recording: boolean): Promise<ShareAnswer> {
  const share = shares[tabId];
  if (!share) return { ok: false, error: "This tab is not shared." };
  if ((share.recording === true) === recording) return { ok: true };
  try {
    if (recording) await startRecording(tabId, share.origin);
    // the Record button's recording of the tab goes on
    else if (buttonNow?.tabId !== tabId)
      await stopRecording(tabId, share.origin, siteRecordedBesides(tabId, share.origin));
  } catch (error) {
    return { ok: false, error: `The browser did not let Pinrail record this tab: ${(error as Error).message}` };
  }
  return change(tabId, (share) => ({ ...share, recording }));
}

/** A step the recorder sent from a recorded tab's page. */
function onRecordedStep(tabId: number | undefined, frameId: number | undefined, step: Step, shootFirst: boolean) {
  if (tabId === undefined || frameId !== 0) return;
  if (isRecorded(tabId)) void recordStep(tabId, step, shootFirst);
}

/** Sets whether a session asks for full capture of a tab, which is on while any of its sessions asks. */
async function setMode(tabId: number, session: SessionRef, full: boolean): Promise<ShareAnswer> {
  const entry = sessionOf(shares[tabId], session);
  if (!entry) return NOT_SHARED;
  if (full && !hasDebugger()) return { ok: false, error: needsDebugger("Full capture") };
  shares = { ...shares, [tabId]: withSession(shares[tabId], session, { full }) };
  const answer = await applyMode(tabId);
  if (!answer.ok) shares = { ...shares, [tabId]: withSession(shares[tabId], session, { full: entry.full }) };
  await save();
  link.sendTabs();
  return answer;
}

/** Turns full capture of a shared tab on, with the debugger attached all the time, or off, as its sessions ask. */
async function applyMode(tabId: number): Promise<ShareAnswer> {
  const share = shares[tabId];
  if (!share) return { ok: true };
  const full = wantedMode(share) === "full";
  if ((share.mode === "full") === full) return { ok: true };
  try {
    if (full) {
      if (!attached.has(tabId)) {
        await chrome.debugger.attach({ tabId }, PROTOCOL);
        attached.add(tabId);
      }
      const { frameTree } = await send(tabId)("Page.getFrameTree");
      shares = { ...shares, [tabId]: { ...shares[tabId], mode: "full", frameId: frameTree.frame.id } };
      await enable(tabId);
    } else {
      shares = { ...shares, [tabId]: { ...shares[tabId], mode: "light" } };
      await detachIfIdle(tabId);
      await captureLightly(tabId, share.origin, false);
    }
  } catch (error) {
    return { ok: false, error: await refusedFullCapture(tabId, error) };
  }
  return { ok: true };
}

/** What the light capture scripts of a tab caught: the console, and navigations among the requests. */
/** How long a command that loaded a page waits for the content script's
 *  word of the load, in milliseconds. */
const PAGE_LOAD_WITHIN = 2_000;
/** When the worker last heard of each tab's page load from its content script. */
const loadsHeard = new Map<number, number>();
/** Who waits to hear of a tab's page load. */
const loadWaiters = new Set<(tabId: number) => void>();

/** Resolves once the content script of `tabId` has said that a page loaded
 *  after `since`, or after `within` milliseconds. Its console entries came
 *  before the word, in the same order. */
function pageLoaded(tabId: number, since: number, within: number): Promise<void> {
  if ((loadsHeard.get(tabId) ?? 0) >= since) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      loadWaiters.delete(heard);
      resolve();
    };
    const heard = (loaded: number) => {
      if (loaded === tabId) done();
    };
    const timer = setTimeout(done, within);
    loadWaiters.add(heard);
  });
}

function onPageConsole(tabId: number | undefined, frameId: number | undefined, entries: ConsoleEntry[]) {
  if (tabId === undefined || frameId !== 0) return;
  if (entries.some((e) => e.kind === "load")) {
    loadsHeard.set(tabId, Date.now());
    for (const heard of [...loadWaiters]) heard(tabId);
  }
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
  if (site !== share.origin && share.state === "shared" && agentsOwn(share)) {
    shares = { ...shares, [tabId]: { ...share, origin: site, url } };
  } else if (site !== share.origin && share.state === "shared") {
    shares = { ...shares, [tabId]: { ...share, state: "paused", movedTo: site, url } };
    forwarder.drop(tabId);
  } else if (site === share.origin && share.state === "paused") {
    const { movedTo: _moved, ...back } = share;
    shares = { ...shares, [tabId]: { ...back, state: "shared", url } };
  } else return;
  await save();
  link.sendTabs();
}

/** The throttle an agent asked for: a network by its name, and a CPU slowed 2 times or more. */
function throttleOf(params: Params): Throttle {
  const network = params.network == null ? undefined : String(params.network);
  if (network !== undefined && !(network in NETWORKS))
    throw new CommandError("invalid", `${network} is not a network: use ${Object.keys(NETWORKS).join(", ")}.`);
  const cpu = params.cpu == null ? undefined : Number(params.cpu);
  if (cpu !== undefined && !(cpu >= 1 && cpu <= 20))
    throw new CommandError("invalid", "The CPU slowdown is a number from 1, for none, to 20.");
  return {
    ...(network ? { network: network as Throttle["network"] } : {}),
    ...(cpu && cpu > 1 ? { cpu } : {}),
  };
}

/**
 * Slows the tab's network and CPU, or sets them back to normal with an
 * empty throttle. The debugger stays attached while either is slowed, as
 * the browser undoes the emulation when it detaches.
 */
async function throttle(tabId: number, wanted: Throttle): Promise<CommandResult> {
  const on = Boolean(wanted.network || wanted.cpu);
  if (on && !attached.has(tabId)) {
    listen();
    await chrome.debugger.attach({ tabId }, PROTOCOL);
    attached.add(tabId);
  }
  if (attached.has(tabId)) {
    const network = wanted.network ? NETWORKS[wanted.network] : null;
    await send(tabId)("Network.enable");
    await send(tabId)("Network.emulateNetworkConditions", {
      offline: network?.offline ?? false,
      latency: network?.latency ?? 0,
      downloadThroughput: network ? network.download : -1,
      uploadThroughput: network ? network.upload : -1,
    });
    await send(tabId)("Emulation.setCPUThrottlingRate", { rate: wanted.cpu ?? 1 });
  }
  const { throttle: _was, ...rest } = shares[tabId];
  shares = { ...shares, [tabId]: on ? { ...rest, throttle: wanted } : rest };
  await save();
  link.sendTabs();
  if (!on) await detachIfIdle(tabId);
  return { result: { tab: tabId, network: wanted.network ?? null, cpu: wanted.cpu ?? 1 } };
}

/** Forgets the throttle of a tab whose debugger detached, which undid it. */
async function dropThrottle(tabId: number) {
  await ready;
  const share = shares[tabId];
  if (!share?.throttle) return;
  const { throttle: _gone, ...rest } = share;
  shares = { ...shares, [tabId]: rest };
  await save();
  link.sendTabs();
}

/** Takes up a throttled tab after the worker restarted: the debugger is
 *  still attached and the browser still slows it. */
async function keepThrottle(tabId: number) {
  try {
    listen();
    await send(tabId)("Runtime.evaluate", { expression: "1" });
    attached.add(tabId);
  } catch {
    const { throttle: _gone, ...rest } = shares[tabId];
    shares = { ...shares, [tabId]: rest };
  }
}

/** Reads the shared tabs a stopped worker left, and takes them up again. */
async function restore() {
  const stored = await chrome.storage.session.get([SHARES, ACTIVITY, RECORDING_NOW]);
  shares = (stored[SHARES] as Shares | undefined) ?? {};
  buttonNow = (stored[RECORDING_NOW] as RecordingNow | undefined) ?? null;
  // the drafts' list goes with the browser's session, and their steps would stay
  void pruneDrafts().catch(() => {});
  activities = (stored[ACTIVITY] as Activities | undefined) ?? {};
  for (const share of Object.values(shares)) {
    try {
      // the debugger is still attached when the worker alone was stopped;
      // a light share's scripts stay registered
      if (share.mode === "full") {
        await send(share.tabId)("Page.enable");
        attached.add(share.tabId);
      } else {
        await registerCapture(share.origin);
        if (share.throttle) await keepThrottle(share.tabId);
      }
    } catch {
      const { [share.tabId]: _gone, ...left } = shares;
      shares = left;
    }
  }
  await save();
  if (Object.keys(shares).length > 0) void link.start();
  void checkAgentTabs();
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
      return { redact: redacts(share) };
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
  chrome.runtime.onMessage.addListener((message: { type?: string; step?: Step; shootFirst?: boolean }, sender) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "recorded-step" || !message.step) return false;
    void ready.then(() => onRecordedStep(sender.tab?.id, sender.frameId, message.step!, message.shootFirst === true));
    return false;
  });
  chrome.runtime.onMessage.addListener((message: { type?: string }, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "recording-hint?") return false;
    // whether the Record button records the recorder's tab, which shows the bar
    void recordingNow().then((now) => reply(now !== null && now.tabId === sender.tab?.id));
    return true;
  });
  chrome.runtime.onMessage.addListener((message: RecordRequest, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !RECORD_REQUESTS.includes(message?.type)) return false;
    void ready
      .then(() => onRecordRequest(message))
      .then(reply, (error: unknown) => reply({ ok: false, error: (error as Error).message }));
    return true;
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
  chrome.tabs.onRemoved.addListener((tabId) => {
    // a recording of a closed tab ends with what it holds
    if (buttonNow?.tabId === tabId) void onRecordRequest({ type: "stop-button-recording" });
    loadsHeard.delete(tabId);
    void forget(tabId);
  });
  limitScreenshots(recordedSites);
  chrome.tabs.onUpdated.addListener((tabId, changed, tab) => {
    if (changed.groupId !== undefined) void onRegrouped(tabId, changed.groupId);
    if (changed.url !== undefined) void ready.then(() => onMoved(tabId, changed.url!));
    // a recorded tab's page changes, including those a single-page app makes
    if (changed.url !== undefined)
      void ready.then(() => {
        const origin = shares[tabId]?.origin ?? (buttonNow?.tabId === tabId ? buttonNow.origin : null);
        if (isRecorded(tabId) && originOf(changed.url!) === origin)
          void recordStep(tabId, { at: Date.now(), kind: "navigation", url: changed.url! });
      });
    // a page that loaded may be a development build of another framework
    if (changed.status === "complete") void ready.then(() => shares[tabId] && detectFramework(tabId));
    // the app shows the page's address and title beside the session
    if (changed.url === undefined && changed.title === undefined) return;
    void ready.then(() => {
      const share = shares[tabId];
      if (!share || (share.url === tab.url && share.title === tab.title)) return;
      void change(tabId, (share) => {
        const url = tab.url ?? share.url;
        // a page of another site is not known to be built with the same framework
        const framework = originOf(url) === originOf(share.url) ? share.framework : undefined;
        return { ...share, url, title: tab.title ?? share.title, framework };
      });
    });
  });
  // the minute's alarm wakes a stopped worker, which opens the link again
  chrome.alarms.onAlarm.addListener(() => {
    void ready.then(() => {
      if (Object.keys(shares).length > 0) void link.start();
      void checkAgentTabs();
    });
  });
}
