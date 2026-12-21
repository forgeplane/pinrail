// A hosted terminal: the pooled view in the pane, attached once the pane
// has its size, the bar under it with the viewer's role and the terminal's
// size, and find over it with Cmd+F (Ctrl+Shift+F on Linux). It takes its
// tickets, attach address and links from the page's host (host.ts) and
// its settings from its props, so a page other than the app's window can
// show it.

import { KeyHints, type KeyHint } from "./ui/KeyHints";
import type { ExitInfo } from "./stream";
import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import type { Found } from "./lib/findText";
import { isMac } from "./lib/keys";
import { reachesApp } from "./lib/terminalKeys";
import { FindBar, useFindBar } from "./ui/FindBar";
import { terminalHost, type TerminalSettings } from "./host";
import { appearanceFrom, TerminalPool, type PooledTerminal, type TerminalState } from "./terminalPool";
import { chooseRenderer } from "./view";

let rendererSetting: readonly string[] = ["auto"];
/** The terminal settings a view is made with. */
let viewSettings: Omit<TerminalSettings, "renderer"> = {
  optionAsMeta: "off",
  screenReader: false,
  clipboardWrite: true,
};
let shared: TerminalPool | undefined;

/** The page's pool of attached terminals. */
export function terminalPool(): TerminalPool {
  if (shared) return shared;
  const host = terminalHost();
  const pool = new TerminalPool({
    renderer: () => chooseRenderer(rendererSetting, host.renderers),
    appearance: () => ({ ...appearanceFrom(document.body), ...viewSettings }),
    ticket: (terminal) => host.ticket(terminal),
    url: (terminal) => host.attachUrl(terminal),
  });
  // the terminals follow the app's theme
  window.addEventListener("pinrail:appearance", () => pool.restyle());
  shared = pool;
  return pool;
}

const none = () => () => {};

/** A hosted terminal; with `autoFocus`, it takes the keyboard once it is
 *  shown, and with `takeControl`, control of the terminal once it is
 *  connected, so that the terminal fits it. With `takeFreeControl`, it
 *  takes control while it is shown whenever no other viewer has it.
 *  `hints` are the page's keys shown in the bar, and `onExit` hears that
 *  its program ended. */
export function HostedTerminal({
  terminal,
  settings,
  autoFocus = false,
  takeControl = false,
  takeFreeControl = false,
  hints = [],
  onExit,
}: {
  terminal: string;
  settings: TerminalSettings;
  autoFocus?: boolean;
  takeControl?: boolean;
  takeFreeControl?: boolean;
  hints?: KeyHint[];
  /** called once the program in the terminal has ended */
  onExit?: (exit: ExitInfo) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const { renderer, optionAsMeta, screenReader, clipboardWrite } = settings;
  useEffect(() => {
    rendererSetting = renderer;
  }, [renderer]);
  useEffect(() => {
    const before = viewSettings;
    viewSettings = { optionAsMeta, screenReader, clipboardWrite };
    // terminals already shown take the change
    if (
      before.screenReader !== screenReader ||
      before.optionAsMeta !== optionAsMeta ||
      before.clipboardWrite !== clipboardWrite
    )
      terminalPool().restyle();
  }, [optionAsMeta, screenReader, clipboardWrite]);
  const [entry, setEntry] = useState<PooledTerminal | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    const pane = host.current!;
    const pool = terminalPool();
    let shown: PooledTerminal | null = null;
    let started = false;
    let gone = false;
    // the terminal attaches after the pane's first layout, so the snapshot
    // comes at the size it shows
    const observer = new ResizeObserver(() => {
      if (pane.clientWidth === 0 || pane.clientHeight === 0) return;
      if (started) return shown?.refit();
      started = true;
      pool.show(terminal, pane).then(
        (pooled) => {
          if (gone) return;
          shown = pooled;
          setEntry(pooled);
        },
        (error: unknown) => {
          if (!gone) setFailed(error instanceof Error ? error.message : String(error));
        },
      );
    });
    observer.observe(pane);
    return () => {
      gone = true;
      observer.disconnect();
      pool.hide(terminal);
      setEntry(null);
      setFailed(null);
    };
  }, [terminal]);

  useEffect(() => {
    if (entry && autoFocus) entry.view.focus();
  }, [entry, autoFocus]);

  // a link Cmd-clicked (Ctrl-clicked on Linux) in the terminal opens
  useEffect(() => entry?.view.onLink((uri) => terminalHost().openLink(uri, terminal)), [entry, terminal]);

  // find in the screen and the scrollback: the next match is older, as the
  // newest output is at the bottom
  const { open: finding, focus: findFocus, query, setQuery, show: showFind, hide: hideFind } = useFindBar();
  const [found, setFound] = useState<Found | null>(null);
  const find = useCallback(
    (text: string, backwards?: boolean) => {
      if (!entry) return;
      const result = entry.view.search(text, { backwards });
      // the terminal counts its matches but does not say which is selected
      setFound(text ? { count: result.count ?? (result.found ? 1 : 0), current: 0 } : null);
    },
    [entry],
  );
  const closeFind = () => {
    entry?.view.search("", {});
    hideFind();
    setFound(null);
    entry?.view.focus();
  };

  // keys the terminal took stay with the program, except those the app
  // keeps: Cmd on macOS, Ctrl+Shift on Linux, and the view switch. Cmd+F
  // (Ctrl+Shift+F) opens find.
  useEffect(() => {
    const pane = host.current!;
    const keep = (event: KeyboardEvent) => {
      const findKey = isMac
        ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
        : event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey;
      if (findKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        event.stopPropagation();
        showFind();
        return;
      }
      if (!reachesApp(event, isMac)) event.stopPropagation();
    };
    pane.addEventListener("keydown", keep);
    return () => pane.removeEventListener("keydown", keep);
  }, [showFind]);

  const state = useSyncExternalStore(
    entry ? (listener) => entry.subscribe(listener) : none,
    () => entry?.state ?? null,
  );

  const exit = state?.exit;
  const exited = useEffectEvent((how: ExitInfo) => onExit?.(how));
  useEffect(() => {
    if (exit) exited(exit);
  }, [exit]);

  // control is taken once, when the terminal is first connected
  const tookControl = useRef(false);
  useEffect(() => {
    tookControl.current = false;
  }, [terminal]);
  useEffect(() => {
    if (!takeControl || tookControl.current || !entry || state?.stream !== "live" || !state.role) return;
    tookControl.current = true;
    entry.takeControl();
  }, [takeControl, entry, state]);

  // asked again after a reconnect, which starts as an observer, and when
  // the pane changes size, as the controller may have gone away since
  const watching = state?.stream === "live" && state.role === "observer";
  const fit = state?.fit;
  useEffect(() => {
    if (takeFreeControl && watching) entry?.takeFreeControl();
  }, [takeFreeControl, watching, entry, fit]);

  return (
    <div className="terminal-pane">
      {finding && entry ? (
        <FindBar
          label="Find in the terminal"
          query={query}
          onQuery={setQuery}
          found={found}
          onFind={find}
          onClose={closeFind}
          focus={findFocus}
        />
      ) : null}
      <div className="terminal-host" ref={host} />
      <TerminalBar state={state} failed={failed} hints={hints} />
    </div>
  );
}

/** What the bar says of the terminal, and the tone of the dot before it:
 *  you type (ok), you view or it ended (idle), the link is coming
 *  (waiting), or it failed (danger). */
export function barStatus(
  state: TerminalState | null,
  failed: string | null,
): { text: string; tone: "ok" | "idle" | "waiting" | "danger" } {
  if (failed) return { text: `The terminal could not be shown: ${failed}`, tone: "danger" };
  if (!state || state.stream === "connecting") return { text: "Connecting…", tone: "waiting" };
  if (state.exit) return { text: exitText(state.exit), tone: "idle" };
  if (state.stream === "reconnecting") return { text: "Reconnecting to the terminal…", tone: "waiting" };
  if (state.stream === "closed") return { text: "Disconnected from the terminal.", tone: "danger" };
  if (state.role === "controller") return { text: "You are typing", tone: "ok" };
  if (state.pty && state.fit && (state.pty.cols !== state.fit.cols || state.pty.rows !== state.fit.rows)) {
    return { text: "Size set by another viewer · click to take control", tone: "idle" };
  }
  return { text: "Viewing · click or type to take control", tone: "idle" };
}

export function TerminalBar({
  state,
  failed,
  hints = [],
}: {
  state: TerminalState | null;
  failed: string | null;
  hints?: KeyHint[];
}) {
  const status = barStatus(state, failed);
  const grid = state?.role === "controller" ? state.fit : (state?.pty ?? state?.fit);
  return (
    <div className="terminal-bar" data-testid="terminal-bar">
      <span className="terminal-status" role="status" aria-live="polite">
        <span className={`terminal-dot is-${status.tone}`} aria-hidden />
        {status.text}
      </span>
      <span className="terminal-bar-end">
        {grid ? (
          <span className="terminal-size">
            {grid.cols} × {grid.rows}
          </span>
        ) : null}
        {hints.length ? <KeyHints className="terminal-hint" hints={hints} /> : null}
      </span>
    </div>
  );
}

function exitText(exit: NonNullable<TerminalState["exit"]>): string {
  if (exit.code !== undefined) return `Exited with code ${exit.code}.`;
  if (exit.signal !== undefined) return `Ended by signal ${exit.signal}.`;
  return "The program ended.";
}
