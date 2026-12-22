// The terminal panel's state: the person's own terminals, read again when
// the core says they changed, whether the panel is open and on which tab,
// and opening and closing a terminal. The panel belongs to the window, so
// the state is the layout's and outlives the page shown.

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { ApiError, errorMessage } from "../../api/client";
import { runtime, type Shell } from "../../api/runtime";
import { activeAfter, foldersToOpen, type TerminalPlace } from "../../lib/shells";
import { readStored, writeStored } from "../../lib/storage";
import { useBusy } from "../../lib/useBusy";
import { useNotice, useReads } from "../../state/live";
import { useToast } from "../../state/toasts";
import { useWorkspace } from "../../state/workspace";
import { terminalPool } from "./TerminalPane";

const OPEN = "pinrail:terminals-open";
const ACTIVE = "pinrail:terminals-active";

/** A shell that fails within this long of its start keeps its tab, so that
 *  the person can read why. */
const FAILED_START_MS = 2000;

/** The grid a terminal `width` × `height` pixels large fits. */
async function gridOf({ width, height }: { width: number; height: number }) {
  try {
    const { cols, rows } = await terminalPool().gridFor(width, height);
    return { cols: Math.min(1000, Math.max(20, cols)), rows: Math.min(1000, Math.max(2, rows)) };
  } catch {
    return { cols: 120, rows: 12 };
  }
}

export function useShells(area: () => { width: number; height: number }) {
  const toast = useToast();
  const { shows, select: selectWorkspace } = useWorkspace();
  const [listed, setListed] = useState<Shell[]>([]);
  const [open, setOpen] = useState(() => readStored(OPEN) === "true");
  const [chosen, setChosen] = useState(() => readStored(ACTIVE));
  const [maximized, setMaximized] = useState(false);
  // the terminal takes the keyboard once the person opens the panel or
  // picks a tab, and not as the window starts
  const [focus, setFocus] = useState(false);
  // the terminal whose program the person is asked about
  const [closing, setClosing] = useState<Shell | null>(null);
  const { isBusy, run: once } = useBusy();

  // when this window opened each terminal, and those that ended well: a
  // terminal that fails at its start is kept after the core forgot it
  const opened = useRef(new Map<string, number>());
  const kept = useRef(new Map<string, Shell>());
  const now = useRef<Shell[]>([]);

  const show = (next: boolean) => {
    setOpen(next);
    writeStored(OPEN, String(next));
    if (!next) setMaximized(false);
  };
  const activate = (terminal: string | null) => {
    setChosen(terminal);
    writeStored(ACTIVE, terminal);
  };

  const apply = (shells: Shell[]) => {
    const before = now.current;
    const there = new Set(shells.map((s) => s.terminal));
    for (const shell of before) {
      const at = opened.current.get(shell.terminal);
      if (!there.has(shell.terminal) && at && Date.now() - at < FAILED_START_MS) {
        kept.current.set(shell.terminal, shell);
        opened.current.delete(shell.terminal);
      }
    }
    for (const terminal of there) kept.current.delete(terminal);
    const after = [...shells, ...kept.current.values()].sort((a, b) => a.started_at.localeCompare(b.started_at));
    now.current = after;
    setListed(after);
    setChosen((active) => {
      const next = activeAfter(
        active,
        before.filter((s) => shows(s.repo)),
        after.filter((s) => shows(s.repo)),
      );
      if (next !== active) writeStored(ACTIVE, next);
      return next;
    });
  };

  // only the last read counts, whichever answers first
  const read = useRef(0);
  const refresh = async () => {
    const mine = ++read.current;
    const shells = await runtime.shells();
    if (mine === read.current) apply(shells);
    return shells;
  };
  const reads = useReads();
  useEffect(() => {
    if (reads) refresh().catch(() => {});
  }, [reads]); // eslint-disable-line react-hooks/exhaustive-deps -- as the window connects
  useNotice((notice) => {
    if (notice.kind === "shells_changed") refresh().catch(() => {});
  });

  const visible = useMemo(() => listed.filter((s) => shows(s.repo)), [listed, shows]);
  const active = visible.find((s) => s.terminal === chosen) ?? visible.at(-1) ?? null;
  // with no terminal at all there is nothing to show, also while the host
  // is not connected yet: the panel comes back with the terminals
  const shown = open && listed.length > 0;

  // the keyboard goes back where it was as the panel hides
  const from = useRef<Element | null>(null);
  const inPanel = () => !!document.activeElement?.closest(".terminal-panel");
  const takeFocus = () => {
    // a menu that asked for a terminal is gone by then
    const at = document.activeElement;
    if (!inPanel() && !at?.closest(".menu-popup")) from.current = at;
    setFocus(true);
  };
  // once the keyboard is elsewhere, a terminal that shows does not take it
  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      if (!(event.target as Element | null)?.closest?.(".terminal-panel")) setFocus(false);
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, []);
  const wasShown = useRef(shown);
  useEffect(() => {
    const hid = wasShown.current && !shown;
    wasShown.current = shown;
    if (!hid) return;
    // the panel hid, also when its last terminal ended
    setFocus(false);
    setMaximized(false);
    // the keyboard is elsewhere when the person moved it there
    if (document.activeElement && document.activeElement !== document.body) return;
    const back = from.current;
    if (back instanceof HTMLElement && back !== document.body && back.isConnected) back.focus({ preventScroll: true });
    else document.querySelector<HTMLElement>(".app-main")?.focus({ preventScroll: true });
  }, [shown]);

  /** Opens a terminal at `place`, or, without one, in the first folder
   *  there is for the page shown. */
  const create = (place?: TerminalPlace) =>
    once("open", async () => {
      takeFocus();
      try {
        const grid = await gridOf(area());
        const openAt = ({ folder, host, repo }: TerminalPlace) =>
          runtime.openShell({ folder, host: host ?? undefined, repo: repo ?? undefined, ...grid });
        let shell: Shell | null = place ? await openAt(place) : null;
        for (const folder of shell ? [] : await foldersToOpen(active)) {
          try {
            shell = await openAt(folder);
            break;
          } catch (e) {
            // a folder that is gone leaves the next one
            if (!(e instanceof ApiError && e.kind === "folder_missing")) throw e;
          }
        }
        shell ??= await openAt({});
        opened.current.set(shell.terminal, Date.now());
        // a read under way may have been answered before it opened
        read.current++;
        if (!now.current.some((s) => s.terminal === shell.terminal)) apply([...now.current, shell]);
        activate(shell.terminal);
        show(true);
        await refresh().catch(() => {});
      } catch (e) {
        toast(`Could not open a terminal: ${errorMessage(e)}`, "danger");
      }
    });

  const onOpen = useEffectEvent((event: Event) => void create((event as CustomEvent<TerminalPlace>).detail));
  useEffect(() => {
    const listener = (event: Event) => onOpen(event);
    window.addEventListener("pinrail:open-terminal", listener);
    return () => window.removeEventListener("pinrail:open-terminal", listener);
  }, []);

  const onShow = useEffectEvent((event: Event) => {
    const shell = (event as CustomEvent<Shell>).detail;
    // the panel has the terminals of the selected workspace alone
    if (!shows(shell.repo)) selectWorkspace(null);
    takeFocus();
    activate(shell.terminal);
    show(true);
  });
  useEffect(() => {
    const listener = (event: Event) => onShow(event);
    window.addEventListener("pinrail:show-terminal", listener);
    return () => window.removeEventListener("pinrail:show-terminal", listener);
  }, []);

  const end = (shell: Shell) =>
    once("close", async () => {
      setClosing(null);
      opened.current.delete(shell.terminal);
      if (kept.current.delete(shell.terminal)) {
        apply(now.current.filter((s) => s.terminal !== shell.terminal && !kept.current.has(s.terminal)));
        return;
      }
      try {
        await runtime.closeShell(shell.terminal);
      } catch (e) {
        // it ended by itself meanwhile
        if (!(e instanceof ApiError && e.status === 404)) {
          toast(`Could not close the terminal: ${errorMessage(e)}`, "danger");
          return;
        }
      }
      await refresh().catch(() => {});
    });

  /** Closes a terminal, after asking when a program runs in it. */
  const close = async (shell: Shell) => {
    if (kept.current.has(shell.terminal)) return end(shell);
    // what runs now, since only the terminal shown reports it as it changes
    const fresh = await refresh().catch(() => null);
    const current = fresh ? fresh.find((s) => s.terminal === shell.terminal) : shell;
    if (current?.busy) setClosing(current);
    else if (current) await end(current);
  };

  return {
    shells: visible,
    active,
    shown,
    maximized,
    focus,
    closing,
    shows,
    opening: isBusy("open"),
    inPanel,
    create,
    close,
    confirmClose: () => {
      setFocus(true);
      if (closing) void end(closing);
    },
    cancelClose: () => setClosing(null),
    maximize: () => setMaximized((m) => !m),
    hide: () => show(false),
    toggle: () => {
      if (shown) return show(false);
      if (!listed.length) return void create();
      takeFocus();
      show(true);
    },
    select: (terminal: string) => {
      takeFocus();
      activate(terminal);
    },
    /** Selects the tab before or after the active one, in a circle. */
    step: (by: 1 | -1) => {
      if (!shown || !active) return false;
      takeFocus();
      const at = visible.indexOf(active);
      activate(visible[(at + by + visible.length) % visible.length].terminal);
    },
    /** The shell of a terminal ended: one that failed at its start keeps
     *  its tab, and any other loses it as the core reports. */
    ended: (terminal: string, failed: boolean) => {
      if (failed) return;
      opened.current.delete(terminal);
      if (kept.current.delete(terminal))
        apply(now.current.filter((s) => s.terminal !== terminal && !kept.current.has(s.terminal)));
    },
  };
}

export type Shells = ReturnType<typeof useShells>;
