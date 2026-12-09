// Sharing the tab beside the panel with the open session: the button to
// share it and what a shared tab lets the agent read, then, once shared, one
// row with the site, its options as toggle buttons, the offer to tell the
// agent and Stop sharing, then a line with what the agent read last, which
// opens and closes the list of what it did.

import { api, errorMessage } from "@pinrail/client";
import {
  ChevronDown,
  ChevronRight,
  CircleStop,
  EyeOff,
  Globe,
  MousePointerClick,
  Radio,
  Send,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { originOf, type SessionRef } from "../shared/originMemory";
import {
  ACTIVITY,
  LINK_PROBLEM,
  SHARES,
  rememberedShare,
  sendShare,
  sharedMessage,
  type Activities,
  type ShareRequest,
  type SharedWith,
  type Shares,
} from "../shared/share";
import { useStored } from "../shared/stored";
import { useMinute } from "../shared/useMinute";
import { ActivityList } from "./Activity";
import "./share.css";

type Tab = { id: number; url: string; origin: string | null };

/** The tab that the panel is beside, or the one `?tab=` names when the panel is open as a page. */
function useTab(): Tab | null {
  const [tab, setTab] = useState<Tab | null>(null);
  useEffect(() => {
    const named = Number(new URLSearchParams(location.search).get("tab"));
    const read = async () => {
      const found = named
        ? await chrome.tabs.get(named).catch(() => undefined)
        : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      setTab(found?.id === undefined ? null : { id: found.id, url: found.url ?? "", origin: originOf(found.url) });
    };
    const changed = () => void read();
    void read();
    chrome.tabs.onActivated.addListener(changed);
    chrome.tabs.onUpdated.addListener(changed);
    chrome.windows.onFocusChanged.addListener(changed);
    return () => {
      chrome.tabs.onActivated.removeListener(changed);
      chrome.tabs.onUpdated.removeListener(changed);
      chrome.windows.onFocusChanged.removeListener(changed);
    };
  }, []);
  return tab;
}

/** A site as the panel names it: without the scheme. */
const site = (origin: string) => origin.replace(/^https?:\/\//, "");

/** The match pattern of a site's pages, on any port, which the light capture needs to read. */
const sitePattern = (origin: string) => {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
};

/** One of a shared tab's options, as a toggle button in its row. */
type Toggle = { label: string; detail: string; icon: LucideIcon; on: boolean; set: (on: boolean) => void };

/** How long ago a time was, as the shared tab's row says it. */
function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Whether this browser can share a tab: it offers the debugger, as Chromium browsers do. */
const canShare = (chrome.runtime.getManifest().permissions ?? []).includes("debugger");

export function ShareTab({ session, name }: { session: SessionRef; name: string }) {
  const tab = useTab();
  const shares = useStored<Shares>(SHARES);
  const activities = useStored<Activities>(ACTIVITY);
  const problem = useStored<string | null>(LINK_PROBLEM);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [before, setBefore] = useState<SharedWith | null>(null);
  const [showActivity, setShowActivity] = useState(false);
  const now = useMinute();

  const origin = tab?.origin ?? null;
  const share = tab ? shares?.[tab.id] : undefined;
  const isShared = Boolean(share);
  // read again when sharing ends, since sharing is what the extension remembers
  useEffect(() => {
    let gone = false;
    if (origin && !isShared) void rememberedShare(origin).then((remembered) => !gone && setBefore(remembered));
    return () => {
      gone = true;
    };
  }, [origin, isShared]);

  const ask = useCallback(async (request: ShareRequest) => {
    setBusy(true);
    setError(null);
    try {
      const answer = await sendShare(request);
      if (!answer.ok) setError(answer.error);
      return answer.ok;
    } finally {
      setBusy(false);
    }
  }, []);

  if (!tab || !origin) return null;
  const here: SharedWith = { ...session, name };

  const start = async (shareWith: SharedWith, reload: boolean) => {
    // asked first, while the click still counts: the page's console and requests are read through the site's access
    const site = await chrome.permissions.request({ origins: [sitePattern(origin)] }).catch(() => false);
    if (!site) return setError(`Pinrail needs access to ${origin.replace(/^https?:\/\//, "")} to read the tab.`);
    // the debugger is granted at install: Chrome does not let an extension ask for it later
    const allowed = await chrome.permissions.contains({ permissions: ["debugger"] });
    if (!allowed)
      return setError(
        "Chrome has not given Pinrail its debugger, which reads a shared tab. Reload the extension in chrome://extensions.",
      );
    if (await ask({ type: "share-tab", tabId: tab.id, with: shareWith, reload })) setAsking(false);
  };

  const tell = () => {
    setBusy(true);
    api.sendMessage(share!.with.agent, share!.with.id, sharedMessage(share!.origin), crypto.randomUUID()).then(
      () => void ask({ type: "set-told", tabId: tab.id }),
      (e: unknown) => {
        setBusy(false);
        setError(errorMessage(e, "The message could not be sent."));
      },
    );
  };

  // what went wrong here, or why the app does not take the tab
  const wrong = error ?? problem;
  const failure = wrong ? (
    <p className="error" role="alert">
      {wrong}
    </p>
  ) : null;

  if (share) {
    const mine = share.with.agent === session.agent && share.with.id === session.id;
    const paused = share.state === "paused";
    const entries = activities?.[tab.id] ?? [];
    const reads = entries.reduce((sum, entry) => sum + entry.count, 0);
    const latest = entries.at(-1);
    const toggles: Toggle[] = [
      {
        label: "Hide cookie and authorization headers",
        detail: "The agent sees the other headers of each request.",
        icon: EyeOff,
        on: share.redact,
        set: (redact) => void ask({ type: "set-redact", tabId: tab.id, redact }),
      },
      {
        label: "Allow actions",
        detail: "The agent can open pages and run JavaScript in this tab.",
        icon: MousePointerClick,
        on: share.actions === true,
        set: (actions) => void ask({ type: "set-actions", tabId: tab.id, actions }),
      },
      {
        label: "Full capture",
        detail: "Adds the browser's warnings and the response bodies. Chrome shows its debugging bar while it is on.",
        icon: Radio,
        on: share.mode === "full",
        set: (full) => void ask({ type: "set-mode", tabId: tab.id, full }),
      },
    ];
    return (
      <section className="share is-shared" aria-label="Shared tab">
        <div className="share-row">
          <span className={`share-dot ${paused ? "is-paused" : ""}`} aria-hidden />
          <span
            className="share-what"
            title={
              paused
                ? `This tab moved to ${site(share.movedTo ?? "another site")}. Sharing is paused.`
                : `Sharing ${site(share.origin)} with ${mine ? "this session" : share.with.name}`
            }
          >
            {paused ? (
              <>
                Paused · moved to <strong>{site(share.movedTo ?? "another site")}</strong>
              </>
            ) : (
              <>
                <strong>{site(share.origin)}</strong>
                {mine ? <span className="muted"> shared</span> : null}
              </>
            )}
          </span>
          {paused ? null : (
            <span className="share-toggles" role="group" aria-label="Sharing options">
              {toggles.map(({ label, detail, icon: Icon, on, set }) => (
                <button
                  key={label}
                  type="button"
                  className="share-toggle"
                  aria-label={label}
                  aria-pressed={on}
                  title={`${label}: ${on ? "on" : "off"}. ${detail}`}
                  disabled={busy}
                  onClick={() => set(!on)}
                >
                  <Icon size={13} aria-hidden />
                </button>
              ))}
            </span>
          )}
          {paused && share.movedTo ? (
            <button
              type="button"
              className="button button-primary share-small"
              disabled={busy}
              title={`Share ${site(share.movedTo)} with this session`}
              onClick={() => void ask({ type: "share-moved-tab", tabId: tab.id })}
            >
              Share
            </button>
          ) : null}
          {!mine && !paused ? (
            <button
              type="button"
              className="button share-small"
              disabled={busy}
              title="Share this tab with this session instead"
              onClick={() => void start(here, false)}
            >
              Share here
            </button>
          ) : null}
          {mine && !paused && !share.told ? (
            <button
              type="button"
              className="button share-small"
              disabled={busy}
              title={`Sends the agent: ${sharedMessage(share.origin)}`}
              onClick={tell}
            >
              <Send size={11} aria-hidden />
              Tell agent
            </button>
          ) : null}
          <button
            type="button"
            className="share-stop"
            aria-label="Stop sharing"
            title="Stop sharing"
            disabled={busy}
            onClick={() => void ask({ type: "stop-sharing", tabId: tab.id })}
          >
            <CircleStop size={15} aria-hidden />
          </button>
        </div>
        {!mine && !paused ? (
          <p className="share-last">
            Shared with {share.with.name}
            {latest ? ` · Read ${reads}× · ${ago(latest.at, now)}` : ""}
          </p>
        ) : latest && !paused ? (
          <button
            type="button"
            className="share-last"
            aria-expanded={showActivity}
            title={showActivity ? "Hide what the agent did" : "Show what the agent did"}
            onClick={() => setShowActivity(!showActivity)}
          >
            {showActivity ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
            <span>
              Read {reads}× · <code>{[latest.command, latest.detail].filter(Boolean).join(" ")}</code> ·{" "}
              {ago(latest.at, now)}
            </span>
          </button>
        ) : null}
        {failure}
        {showActivity && mine && !paused ? <ActivityList entries={entries} /> : null}
      </section>
    );
  }

  if (asking) {
    return (
      <section className="share is-asking" aria-label="Share this tab">
        <p>
          The agent of <strong>{name}</strong> will be able to read <strong>{site(origin)}</strong> in this tab: its
          console messages, network requests, elements, styles and screenshots.
        </p>
        <p className="muted">
          What the agent reads can be sent to the provider of its model. Cookie and authorization headers are hidden.
          Requests made before sharing are not captured, so reload the page to capture them.
        </p>
        {failure}
        <div className="share-actions">
          <button
            type="button"
            className="button button-primary"
            disabled={busy}
            onClick={() => void start(here, true)}
          >
            Share and reload
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => void start(here, false)}>
            Share without reloading
          </button>
          <button type="button" className="button button-quiet" disabled={busy} onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
      </section>
    );
  }

  const again = before && before.agent === session.agent && before.id === session.id;
  // sharing reads the tab through the browser's debugger, which Firefox has not
  if (!canShare)
    return (
      <section className="share" aria-label="Share this tab">
        <p className="share-what">
          Sharing a tab with the agent needs Chrome or another Chromium browser. Picks work here.
        </p>
      </section>
    );
  return (
    <section className="share" aria-label="Share this tab">
      <div className="share-row">
        <Globe size={14} className="share-icon" aria-hidden />
        <span
          className="share-what"
          title={
            before
              ? `You shared ${site(origin)} with ${again ? "this session" : before.name} before.`
              : `The agent can read ${site(origin)} when you share this tab.`
          }
        >
          {before ? <>Shared {site(origin)} before</> : site(origin)}
        </span>
        {before ? (
          <button
            type="button"
            className="button button-primary"
            disabled={busy}
            onClick={() => void start(before, true)}
          >
            Share again
          </button>
        ) : null}
        {!again ? (
          <button type="button" className="button" disabled={busy} onClick={() => setAsking(true)}>
            Share this tab
          </button>
        ) : null}
      </div>
      {failure}
    </section>
  );
}
