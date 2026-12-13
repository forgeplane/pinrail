// Sharing the tab beside the panel with the open session: the button to
// share it and what a shared tab lets the agent read, then, once shared, one
// row with the site, this session's options as toggle buttons and Stop
// sharing, then a line with what this session's agent read last, which
// opens and closes the list of what it did. A tab can be shared with other
// sessions too, which the row mentions.

import { FrameworkBadge, useFramework } from "./Framework";
import { activitySummary } from "../shared/activityRows";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  CircleStop,
  EyeOff,
  Gauge,
  Globe,
  MousePointerClick,
  Radio,
  Video,
  type LucideIcon,
} from "lucide-react";
import { api, sessionLabel } from "@pinrail/client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionRef } from "../shared/originMemory";
import {
  ACTIVITY,
  DEFAULT_SHARE_LEVEL,
  LINK_PROBLEM,
  SHARES,
  SHARE_LEVELS,
  levelOf,
  looksLikeProduction,
  otherSessions,
  rememberSiteLevel,
  rememberedShare,
  siteLevel,
  sendShare,
  sessionKey,
  sessionOf,
  throttleText,
  type Activities,
  type ShareRequest,
  type ShareLevel,
  type SharedWith,
  type Shares,
} from "../shared/share";
import { useStored } from "../shared/stored";
import { useMinute } from "../shared/useMinute";
import { ActivityList } from "./Activity";
import { allowSharing } from "./allowSharing";
import type { ActiveTab } from "./useTab";
import "./share.css";

/** A site as the panel names it: without the scheme. */
const site = (origin: string) => origin.replace(/^https?:\/\//, "");

/** One of a shared tab's options, as a toggle button in its row. */
type Toggle = { label: string; detail: string; icon: LucideIcon; on: boolean; set: (on: boolean) => void };

/** How long ago a time was, as the shared tab's row says it. */
function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The Share button's words for each level, short enough for the row. */
const BUTTON_LABELS: Record<ShareLevel, string> = {
  read: "Share read only",
  actions: "Share with actions",
  full: "Share for debugging",
};

/** The warning for actions on a site that looks like production. */
const productionWarning = (origin: string) =>
  `${site(origin)} looks like a production site. The agent's actions there change real data.`;

/**
 * The Share button, with a menu of the ways to share: the button shares
 * the way the person last shared the site, and the menu shares another way.
 */
function ShareButton({
  level,
  busy,
  onShare,
}: {
  level: ShareLevel;
  busy: boolean;
  onShare: (level: ShareLevel) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false);
    };
    const keys = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", keys);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", keys);
    };
  }, [open]);
  return (
    <div className="share-split" ref={wrap}>
      <button
        type="button"
        className="button button-primary share-split-main"
        disabled={busy}
        title={SHARE_LEVELS.find((option) => option.level === level)!.detail}
        onClick={() => onShare(level)}
      >
        {BUTTON_LABELS[level]}
      </button>
      <button
        ref={trigger}
        type="button"
        className="button button-primary share-split-more"
        aria-label="More ways to share"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen((was) => !was)}
      >
        <ChevronDown size={14} aria-hidden />
      </button>
      {open ? (
        <div className="settings-menu share-menu" role="menu" aria-label="Ways to share">
          {SHARE_LEVELS.map((option) => (
            <button
              key={option.level}
              type="button"
              role="menuitemradio"
              aria-checked={option.level === level}
              className="settings-item"
              onClick={() => {
                setOpen(false);
                onShare(option.level);
              }}
            >
              <span className="settings-item-text">
                <span className="settings-item-label">{option.label}</span>
                <span className="settings-item-detail">{option.detail}</span>
              </span>
              <Check size={14} className="share-menu-check" aria-hidden />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Whether this browser can share a tab: it offers the debugger, as Chromium browsers do. */
const canShare = (chrome.runtime.getManifest().permissions ?? []).includes("debugger");

/** The names the app gives these sessions now, by `<agent>/<id>`. A share
 *  keeps the name a session had when the tab was shared with it, which may
 *  have changed since. */
function useCurrentNames(keys: string[]): [Map<string, string>, () => void] {
  const [names, setNames] = useState(() => new Map<string, string>());
  const [asks, setAsks] = useState(0);
  const joined = keys.join("\n");
  useEffect(() => {
    let gone = false;
    const asked = joined ? joined.split("\n") : [];
    void Promise.all(
      asked.map((key) => {
        const at = key.indexOf("/");
        return api.session(key.slice(0, at), key.slice(at + 1)).then(
          (detail) => [key, sessionLabel(detail.session)] as const,
          () => null,
        );
      }),
    ).then((found) => {
      if (!gone) setNames(new Map(found.filter((entry) => entry !== null)));
    });
    return () => {
      gone = true;
    };
  }, [joined, asks]);
  return [names, () => setAsks((n) => n + 1)];
}

export function ShareTab({ session, name, tab }: { session: SessionRef; name: string; tab: ActiveTab | null }) {
  const shares = useStored<Shares>(SHARES);
  const activities = useStored<Activities>(ACTIVITY);
  const problem = useStored<string | null>(LINK_PROBLEM);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [before, setBefore] = useState<SharedWith | null>(null);
  /** how the person last shared the tab's site, which the Share button offers */
  const [level, setLevel] = useState<ShareLevel>(DEFAULT_SHARE_LEVEL);
  /** the level the person chose, while the first share of a site is explained */
  const [chosen, setChosen] = useState<ShareLevel>(DEFAULT_SHARE_LEVEL);
  const [showActivity, setShowActivity] = useState(false);
  const now = useMinute();
  const framework = useFramework(tab);

  const origin = tab?.origin ?? null;
  const share = tab ? shares?.[tab.id] : undefined;
  // the tab as this session has it, and the other sessions it is shared with
  const mine = sessionOf(share, session);
  const others = otherSessions(share, session);
  // read again on hover, as a session may be renamed while the panel is open
  const [names, readNames] = useCurrentNames(others.map(sessionKey));
  const isShared = Boolean(mine);
  // read again when sharing ends, since sharing is what the extension remembers
  useEffect(() => {
    let gone = false;
    if (origin && !isShared) void rememberedShare(origin).then((remembered) => !gone && setBefore(remembered));
    if (origin && !isShared)
      void siteLevel(origin).then((remembered) => !gone && setLevel(remembered ?? DEFAULT_SHARE_LEVEL));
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

  const start = async (shareWith: SharedWith, reload: boolean, how: ShareLevel) => {
    const refused = await allowSharing(origin);
    if (refused) return setError(refused);
    const full = how === "full";
    const actions = how !== "read";
    if (await ask({ type: "share-tab", tabId: tab.id, with: shareWith, reload, full, actions })) {
      setAsking(false);
      void rememberSiteLevel(origin, how);
    }
  };

  // a site shared before was already explained, so it shares at once,
  // without a reload that could lose what the page holds
  const shareAs = (how: ShareLevel) => {
    setLevel(how);
    if (before) void start(here, false, how);
    else {
      setChosen(how);
      setAsking(true);
    }
  };

  // the site a paused tab moved to, with its access asked for while the click still counts
  const shareMoved = async (movedTo: string) => {
    const refused = await allowSharing(movedTo);
    if (refused) return setError(refused);
    await ask({ type: "share-moved-tab", tabId: tab.id, session });
  };

  // what went wrong here, or why the app does not take the tab
  const wrong = error ?? problem;
  const failure = wrong ? (
    <p className="error" role="alert">
      {wrong}
    </p>
  ) : null;

  // the other sessions the tab is shared with, as a hint; sharing a paused tab
  // replaces them rather than joining them, so it has none
  const alsoShared =
    others.length && share?.state === "shared" ? (
      <span
        className="muted"
        onMouseEnter={readNames}
        title={`Also shared with ${others.map((s) => `“${names.get(sessionKey(s)) ?? s.name}”`).join(", ")}`}
      >
        {" "}
        · also shared with {others.length} other {others.length === 1 ? "session" : "sessions"}
      </span>
    ) : null;

  if (share && mine) {
    const paused = share.state === "paused";
    const movedTo = share.movedTo;
    const entries = activities?.[tab.id]?.[sessionKey(session)] ?? [];
    const reads = entries.reduce((sum, entry) => sum + entry.count, 0);
    const summary = activitySummary(entries);
    const latest = entries.at(-1);
    const toggles: Toggle[] = [
      {
        label: "Hide cookie and authorization headers",
        detail: "Hides cookie values, authorization headers, and token-like storage entries.",
        icon: EyeOff,
        on: mine.redact,
        set: (redact) => void ask({ type: "set-redact", tabId: tab.id, session, redact }),
      },
      {
        label: "Allow actions",
        detail:
          "The agent can click, type, press keys, select, upload, drag, answer dialogs, open pages and run JavaScript in this tab.",
        icon: MousePointerClick,
        on: mine.actions === true,
        set: (actions) =>
          void ask({ type: "set-actions", tabId: tab.id, session, actions }).then(
            (ok) => void (ok && rememberSiteLevel(share.origin, levelOf({ actions, full: mine.full }))),
          ),
      },
      {
        label: "Full capture",
        detail:
          !mine.full && share.mode === "full"
            ? "Adds the browser's warnings, response bodies and HttpOnly cookies. It is on for this tab because another session turned it on."
            : "Adds the browser's warnings, response bodies and HttpOnly cookies. Chrome shows its debugging bar while it is on.",
        icon: Radio,
        on: mine.full === true,
        set: (full) =>
          void ask({ type: "set-mode", tabId: tab.id, session, full }).then(
            (ok) => void (ok && rememberSiteLevel(share.origin, levelOf({ actions: mine.actions, full }))),
          ),
      },
      {
        label: "Record what happens",
        detail:
          "Keeps your clicks, typing and page changes of the last five minutes in the browser, with a screenshot after each. The agent reads them with pinrail browser replay. Text typed in password fields is never kept.",
        icon: Video,
        on: share.recording === true,
        set: (recording) => void ask({ type: "set-recording", tabId: tab.id, recording }),
      },
    ];
    const recording = share.recording === true && !paused;
    return (
      <section className="share is-shared" aria-label="Shared tab">
        <div className="share-row">
          <span className={`share-dot ${paused ? "is-paused" : recording ? "is-recording" : ""}`} aria-hidden />
          <span
            className="share-what"
            title={
              paused
                ? `This tab moved to ${site(share.movedTo ?? "another site")}. Sharing is paused.`
                : !reads
                  ? `Sharing ${site(share.origin)} with this session. The agent learns about this tab with your next message.`
                  : `Sharing ${site(share.origin)} with this session`
            }
          >
            {paused ? (
              <>
                Paused · moved to <strong>{site(share.movedTo ?? "another site")}</strong>
              </>
            ) : (
              <>
                <strong>{site(share.origin)}</strong>
                <span className="muted"> {recording ? "shared · recording" : "shared"}</span>
                {alsoShared}
              </>
            )}
          </span>
          {paused ? null : <FrameworkBadge framework={framework} />}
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
          {paused && movedTo ? (
            <button
              type="button"
              className="button button-primary share-small"
              disabled={busy}
              title={`Share ${site(movedTo)} with this session`}
              onClick={() => void shareMoved(movedTo)}
            >
              Share
            </button>
          ) : null}
          <button
            type="button"
            className="share-stop"
            aria-label="Stop sharing"
            title="Stop sharing"
            disabled={busy}
            onClick={() => void ask({ type: "stop-sharing", tabId: tab.id, session })}
          >
            <CircleStop size={15} aria-hidden />
          </button>
        </div>
        {share.throttle && !paused ? (
          <p className="share-throttle" role="status" aria-label="Slowed by the agent">
            <Gauge size={12} aria-hidden />
            <span>
              Slowed by the agent: <strong>{throttleText(share.throttle)}</strong>
            </span>
            <button
              type="button"
              className="share-throttle-stop"
              title="Set the network and the CPU back to full speed"
              disabled={busy}
              onClick={() => void ask({ type: "stop-throttle", tabId: tab.id })}
            >
              Stop
            </button>
          </p>
        ) : null}
        {latest && !paused ? (
          <button
            type="button"
            className="share-last"
            aria-expanded={showActivity}
            title={showActivity ? "Hide what the agent did" : "Show what the agent did"}
            onClick={() => setShowActivity(!showActivity)}
          >
            {showActivity ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
            <span>
              {summary.map((part, i) => (
                <span key={i} className={part.warn ? "share-last-warn" : undefined}>
                  {i ? " · " : ""}
                  {part.text}
                </span>
              ))}{" "}
              · {ago(latest.at, now)}
            </span>
          </button>
        ) : null}
        {mine.actions && !paused && looksLikeProduction(share.origin) ? (
          <p className="share-warn">
            <AlertTriangle size={12} aria-hidden />
            {productionWarning(share.origin)}
          </p>
        ) : null}
        {failure}
        {showActivity && !paused ? <ActivityList entries={entries} /> : null}
      </section>
    );
  }

  if (asking) {
    return (
      <section className="share is-asking" aria-label="Share this tab">
        <p>
          The agent of <strong>{name}</strong> will be able to read <strong>{site(origin)}</strong> in this tab: its
          console messages, network requests, storage, elements, styles and screenshots.
        </p>
        {chosen !== "read" ? (
          <p>
            {chosen === "full"
              ? "It will also be able to act in the tab, and to read the browser's warnings, response bodies and HttpOnly cookies. Chrome shows its debugging bar."
              : "It will also be able to act in the tab: click, type, open pages and run JavaScript."}
          </p>
        ) : null}
        {chosen !== "read" && looksLikeProduction(origin) ? (
          <p className="share-warn">
            <AlertTriangle size={12} aria-hidden />
            {productionWarning(origin)}
          </p>
        ) : null}
        <p className="muted">
          What the agent reads can be sent to the provider of its model. Cookie values, authorization headers, and
          token-like storage entries are hidden. Requests made before sharing are not captured, so reload the page to
          capture them.
        </p>
        {failure}
        <div className="share-actions">
          <button
            type="button"
            className="button button-primary"
            disabled={busy}
            onClick={() => void start(here, true, chosen)}
          >
            Share and reload
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => void start(here, false, chosen)}>
            Share without reloading
          </button>
          <button type="button" className="button button-quiet" disabled={busy} onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
      </section>
    );
  }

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
    <section className="share is-unshared" aria-label="Share this tab">
      <div className="share-row">
        <Globe size={14} className="share-icon" aria-hidden />
        <span className="share-what" title={`The agent can read ${site(origin)} when you share this tab.`}>
          {site(origin)}
          {alsoShared}
        </span>
        <FrameworkBadge framework={framework} />
        <ShareButton level={level} busy={busy} onShare={shareAs} />
      </div>
      {failure}
    </section>
  );
}
