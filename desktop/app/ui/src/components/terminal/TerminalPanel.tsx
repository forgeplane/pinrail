// The terminal panel at the bottom of the window: a tab for each of the
// person's own terminals, and the one selected under them. The edge at its
// top sets its height, and maximized, it covers the page. Closing a tab in
// which a program runs asks first.

import { ChevronDown, ChevronUp, Plus, SquareTerminal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import type { Shell } from "../../api/runtime";
import { useHosts } from "../../lib/hosts";
import { MOD, SHIFT, combo, isMac } from "../../lib/keys";
import { shellFolder, shellProgram } from "../../lib/shells";
import { useResizableWidth } from "../../lib/useResizableWidth";
import { Dialog } from "../Dialog";
import { Tooltip } from "../Tooltip";
import { NewTerminalMenu, loadPlaces, type Places } from "./NewTerminalMenu";
import { TerminalPane } from "./TerminalPane";
import type { Shells } from "./useShells";

const HEIGHT = "pinrail:terminals-height";
const HEIGHT_MIN = 120;
const HEIGHT_DEFAULT = 300;
/** The room the page keeps above the panel. */
const PAGE_MIN = 160;
/** The tabs above the terminal and the bar under it, with the space the
 *  terminal keeps from the panel's edges. */
const TABS_HEIGHT = 34;
const BAR_HEIGHT = 26;
const INSET = { left: 12, top: 6 };

const NEW_KEYS = isMac ? [MOD, "T"] : [MOD, SHIFT, "N"];
const CLOSE_KEYS = isMac ? [MOD, "W"] : [MOD, SHIFT, "W"];
const HINTS = [{ keys: isMac ? [combo(MOD, "J")] : [MOD, SHIFT, "J"], label: "Hide" }];

export function useTerminalPanelHeight() {
  const { width, keep, onKeyDown, edgeProps } = useResizableWidth({
    key: HEIGHT,
    min: HEIGHT_MIN,
    max: () => window.innerHeight - PAGE_MIN,
    fallback: HEIGHT_DEFAULT,
    grows: "up",
    anchor: (edge) => edge.parentElement?.getBoundingClientRect().bottom ?? window.innerHeight,
  });
  return { height: width ?? HEIGHT_DEFAULT, edgeProps, onKeyDown, reset: () => keep(HEIGHT_DEFAULT) };
}

/** The pixels a terminal has in the panel, also before the panel shows. */
export function terminalPanelArea(page: HTMLElement | null, height: number) {
  return {
    width: Math.max(0, (page?.clientWidth ?? window.innerWidth) - INSET.left),
    height: Math.max(0, height - TABS_HEIGHT - BAR_HEIGHT - INSET.top),
  };
}

export function TerminalPanel({
  terminals,
  size,
}: {
  terminals: Shells;
  size: ReturnType<typeof useTerminalPanelHeight>;
}) {
  const { shells, active, maximized, closing } = terminals;
  const [menu, setMenu] = useState<{ anchor: HTMLElement; places: Places } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  return (
    <section
      className={`terminal-panel ${maximized ? "is-maximized" : ""}`}
      style={{ height: size.height }}
      aria-label="Terminals"
    >
      <div className="terminal-panel-box">
        {maximized ? null : (
          <div
            {...size.edgeProps}
            className="terminal-panel-edge"
            aria-label="Resize the terminals"
            onKeyDown={size.onKeyDown}
            onDoubleClick={size.reset}
          />
        )}
        <header className="terminal-tabs">
          <div className="terminal-tabs-list" role="tablist" aria-label="Open terminals">
            {shells.map((shell) => (
              <Tab key={shell.terminal} shell={shell} active={shell === active} terminals={terminals} />
            ))}
          </div>
          <Tooltip label="New terminal" keys={NEW_KEYS}>
            <button
              type="button"
              className="bar-button"
              aria-label="New terminal"
              disabled={terminals.opening}
              onClick={() => void terminals.create()}
            >
              <Plus size={16} />
            </button>
          </Tooltip>
          <Tooltip label="New terminal in…">
            <button
              type="button"
              className="bar-button terminal-tabs-menu"
              aria-label="New terminal in…"
              aria-haspopup="menu"
              onClick={(event) => {
                const anchor = event.currentTarget;
                if (menu) return setMenu(null);
                void loadPlaces(active).then((places) => setMenu({ anchor, places }));
              }}
            >
              <ChevronDown size={12} />
            </button>
          </Tooltip>
          {menu ? (
            <NewTerminalMenu
              places={menu.places}
              shows={terminals.shows}
              anchor={menu.anchor}
              onOpen={(place) => void terminals.create(place)}
              onClose={closeMenu}
            />
          ) : null}
          <span className="terminal-tabs-end">
            <Tooltip label={maximized ? "Restore" : "Maximize"}>
              <button
                type="button"
                className="bar-button"
                aria-label={maximized ? "Restore the terminals" : "Maximize the terminals"}
                onMouseDown={keepKeyboard}
                onClick={terminals.maximize}
              >
                {maximized ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
              </button>
            </Tooltip>
            <Tooltip label="Hide terminals" keys={[MOD, "J"]}>
              <button type="button" className="bar-button" aria-label="Close the panel" onClick={terminals.hide}>
                <X size={16} />
              </button>
            </Tooltip>
          </span>
        </header>
        {active ? (
          <div className="terminal-panel-body" role="tabpanel" aria-label={shellFolder(active)}>
            <TerminalPane
              key={active.terminal}
              terminal={active.terminal}
              autoFocus={terminals.focus}
              takeControl
              hints={HINTS}
              onExit={(exit) => terminals.ended(active.terminal, exit.code !== 0)}
            />
          </div>
        ) : (
          <p className="terminal-panel-empty dim">This workspace has no terminals.</p>
        )}
      </div>
      {closing ? (
        <CloseDialog shell={closing} onClose={terminals.cancelClose} onConfirm={terminals.confirmClose} />
      ) : null}
    </section>
  );
}

/** A press on the panel's own buttons leaves the keyboard in the terminal. */
const keepKeyboard = (event: MouseEvent) => event.preventDefault();

function Tab({ shell, active, terminals }: { shell: Shell; active: boolean; terminals: Shells }) {
  const remote = shell.host !== "local";
  const host = useHosts(remote)?.get(shell.host);
  const server = remote ? (host?.name ?? shell.host) : null;
  const folder = shellFolder(shell);
  const program = shellProgram(shell);
  const tab = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) tab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  return (
    <div
      ref={tab}
      className={`terminal-tab ${active ? "is-active" : ""}`}
      // a middle click closes it, as in a browser
      onAuxClick={(event) => {
        if (event.button === 1) void terminals.close(shell);
      }}
    >
      <Tooltip label={[server, shell.folder].filter(Boolean).join(": ")}>
        <button
          type="button"
          role="tab"
          aria-selected={active}
          className="terminal-tab-name"
          onMouseDown={keepKeyboard}
          onClick={() => terminals.select(shell.terminal)}
        >
          <SquareTerminal size={14} aria-hidden="true" />
          <span className="terminal-tab-text">
            <span className="terminal-tab-folder">{folder}</span>
            {server ? <span className="terminal-tab-server">{server}</span> : null}
            {program ? <span className="terminal-tab-program">{program}</span> : null}
          </span>
        </button>
      </Tooltip>
      <Tooltip label="Close terminal" keys={active ? CLOSE_KEYS : undefined}>
        <button
          type="button"
          className="terminal-tab-close"
          aria-label={`Close the terminal in ${folder}`}
          onMouseDown={keepKeyboard}
          onClick={() => void terminals.close(shell)}
        >
          <X size={13} />
        </button>
      </Tooltip>
    </div>
  );
}

function CloseDialog({ shell, onClose, onConfirm }: { shell: Shell; onClose: () => void; onConfirm: () => void }) {
  const confirm = useRef<HTMLButtonElement>(null);
  return (
    <Dialog labelledBy="close-terminal-title" className="discard-dialog" initialFocus={confirm} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="close-terminal-title">Close this terminal?</h2>
      </div>
      <p className="dim close-terminal-what">
        <code>{shellProgram(shell)}</code> is running in {shellFolder(shell)}. Closing the terminal stops it.
      </p>
      <div className="dialog-actions">
        <button type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button ref={confirm} type="button" className="chrome-button button-danger" onClick={onConfirm}>
          Close terminal
        </button>
      </div>
    </Dialog>
  );
}
