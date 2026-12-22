// The server a session runs on, in its header: its name with where it
// works, and the state of the connection to it while it is not connected.

import { Server, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Host } from "../../api/runtime";
import { connectionLine, openHostPage, useHosts } from "../../lib/hosts";
import { useWindowKey } from "../../lib/useWindowKey";
import { viewportRect } from "../../lib/viewport";
import { problems, type Step } from "../settings/hosts/problems";

/** The server's name, as the header's meta line shows it. */
export function SessionHostName({ host }: { host: string }) {
  const hosts = useHosts();
  const name = hosts?.get(host)?.name;
  if (!hosts) return null;
  return (
    <span className="thread-meta-host" title={name ? `Runs on the server ${name}` : undefined}>
      <Server size={11} aria-hidden /> {name ?? "a removed server"}
    </span>
  );
}

/** The state of the connection to the server, while it is not connected:
 *  a button that opens what stops it, and where to fix it. */
export function SessionHostState({ host }: { host: string }) {
  const hosts = useHosts();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (!hosts) return null;
  const server = hosts.get(host);
  const line = connectionLine(server);
  if (!line) return null;
  if (!server) {
    return (
      <span className="host-state-chip" role="status" data-testid="host-state">
        {line}
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        className="host-state-chip"
        data-testid="host-state"
        aria-expanded={!!anchor}
        aria-haspopup="dialog"
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      >
        {line}
      </button>
      {anchor ? <HostStatePopover anchor={anchor} host={server} line={line} onClose={() => setAnchor(null)} /> : null}
    </>
  );
}

const STEP_NAMES: Record<Step, string> = {
  reach: "Reached",
  login: "Logged in",
  pinrail: "Pinrail",
  agents: "Agents",
};

const none = () => {};

/** The step that stops the server, what went wrong there, and a button
 *  that opens the server's page in Settings, where it is fixed. */
function HostStatePopover({
  anchor,
  host,
  line,
  onClose,
}: {
  anchor: HTMLElement;
  host: Host;
  line: string;
  onClose: () => void;
}) {
  const popover = useRef<HTMLDivElement>(null);
  useEffect(() => {
    popover.current?.focus();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!popover.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [anchor, onClose]);
  useWindowKey(
    (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      anchor.focus();
    },
    { capture: true },
  );

  // what the server's page would show first, without its buttons
  const found = problems(
    host,
    {
      onLogIn: none,
      onLoginDone: none,
      onInstall: none,
      onUninstall: none,
      onTryAgain: none,
      onTakeOver: none,
      onPairAgain: none,
      onReconnect: none,
      onRename: none,
      onChanged: none,
      onRemove: none,
      trying: false,
      tried: false,
    },
    { found: null, problem: null, busy: null, change: async () => {} },
  ).find((p) => !p.warning);
  const rect = viewportRect(anchor);
  const name = host.kind === "direct" && found?.step === "login" ? "Paired" : found ? STEP_NAMES[found.step] : null;
  return createPortal(
    <div
      ref={popover}
      className="menu-popup host-state-popover"
      role="dialog"
      aria-label={line}
      tabIndex={-1}
      style={{ left: Math.max(12, Math.min(rect.left, window.innerWidth - 332)), top: rect.bottom + 6 }}
    >
      <b>{line}</b>
      {found && name ? (
        <p>
          <span className="host-state-step">
            <X size={12} aria-label="Failed:" /> {name}
          </span>{" "}
          {found.text}
        </p>
      ) : null}
      <button
        type="button"
        className="chrome-button button-primary"
        onClick={() => {
          onClose();
          openHostPage(host.id);
        }}
      >
        Open {host.name} in Settings
      </button>
    </div>,
    document.body,
  );
}
