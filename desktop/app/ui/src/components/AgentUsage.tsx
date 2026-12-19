// The sidebar's button that shows how much is left of the agents'
// subscription limits, in a popover above it. The button takes the colour
// of the lowest limit. With no limits to show, the popover says why.

import { AgentIcon } from "@pinrail/agent-icons";
import { age, type AgentUsage as Agent, type UsageLimit } from "@pinrail/client";
import { Gauge, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { errorMessage } from "../api/client";
import { runtime } from "../api/runtime";
import { isPast, labelOf, left, levelOf, lowest, shown, until } from "../lib/agentUsage";
import { useNow } from "../lib/useNow";
import { useWindowKey } from "../lib/useWindowKey";
import { viewportRect } from "../lib/viewport";
import { Tooltip } from "./Tooltip";

/** How often the window asks the core, which asks the agents themselves
 *  less often. */
const EVERY = 5 * 60_000;
/** How soon it asks again after it got no answer, as while the app starts
 *  and its terminal host is not connected yet. */
const RETRY = 2_000;

type Usage = { agents: Agent[]; checked_at: string };

export function AgentUsage() {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  // the button, while its popover is open
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const now = useNow();

  /** Reads the limits, and returns whether there was an answer. */
  const load = useCallback(
    (fresh = false) =>
      runtime.usage(fresh).then(
        (answer) => {
          setUsage(answer);
          setError(null);
          return true;
        },
        (e) => {
          setError(errorMessage(e));
          return false;
        },
      ),
    [],
  );
  useEffect(() => {
    let timer = 0;
    let gone = false;
    const ask = async () => {
      const answered = await load();
      if (!gone) timer = window.setTimeout(() => void ask(), answered ? EVERY : RETRY);
    };
    void ask();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [load]);
  const check = (fresh: boolean) => {
    setChecking(true);
    void load(fresh).finally(() => setChecking(false));
  };
  const close = useCallback(() => setAnchor(null), []);

  const level = lowest(usage?.agents ?? [], now);
  return (
    <>
      <Tooltip label="Agent usage" side="top">
        <button
          type="button"
          className={`bar-button usage-button is-${level}`}
          aria-label="Agent usage"
          aria-haspopup="dialog"
          aria-expanded={!!anchor}
          onClick={(event) => {
            if (!anchor) check(false);
            setAnchor(anchor ? null : event.currentTarget);
          }}
        >
          <Gauge size={15} />
        </button>
      </Tooltip>
      {anchor ? (
        <UsagePopover
          anchor={anchor}
          usage={usage}
          error={error}
          checking={checking}
          now={now}
          onCheck={() => check(true)}
          onClose={close}
        />
      ) : null}
    </>
  );
}

function UsagePopover({
  anchor,
  usage,
  error,
  checking,
  now,
  onCheck,
  onClose,
}: {
  anchor: HTMLElement;
  usage: Usage | null;
  error: string | null;
  checking: boolean;
  now: number;
  onCheck: () => void;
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

  // above the button, from the sidebar's edge, and no higher than the window
  const top = viewportRect(anchor).top;
  return createPortal(
    <div
      ref={popover}
      className="menu-popup usage-popover"
      role="dialog"
      aria-label="Agent usage"
      tabIndex={-1}
      style={{ left: 12, bottom: window.innerHeight - top + 6, maxHeight: top - 14 }}
    >
      <header className="usage-head">
        <b>Agent usage</b>
        <span>{checking ? "Checking…" : usage ? `Checked ${age(usage.checked_at, now)} ago` : null}</span>
        <Tooltip label="Check again" side="top">
          <button type="button" className="bar-button" aria-label="Check again" disabled={checking} onClick={onCheck}>
            <RefreshCw size={13} />
          </button>
        </Tooltip>
      </header>
      {error ? <p className="usage-error">The limits could not be read: {error}</p> : null}
      {usage?.agents.map((agent) => (
        <AgentLimits key={agent.agent} agent={agent} now={now} />
      ))}
      {!usage && !error ? <p className="usage-empty">Asking the agents for their limits…</p> : null}
      {usage && !usage.agents.length ? (
        <p className="usage-empty">
          None of the agents installed here can tell their limits. Pinrail shows those of Claude Code, Codex,
          Antigravity CLI and Grok CLI.
        </p>
      ) : null}
    </div>,
    document.body,
  );
}

function AgentLimits({ agent, now }: { agent: Agent; now: number }) {
  const failed = agent.status === "failed";
  const stale = failed && agent.limits.length > 0;
  return (
    <section className={`usage-agent ${stale ? "is-stale" : ""}`} aria-label={agent.name}>
      <div className="usage-name">
        <AgentIcon requestedBy={agent.agent} size={15} />
        {agent.name}
        {agent.plan ? <small>{agent.plan}</small> : null}
        {stale ? (
          <em>{age(agent.checked_at, now)} ago</em>
        ) : agent.status === "ok" && agent.message ? (
          <em>{agent.message}</em>
        ) : null}
      </div>
      {shown(agent.limits).map((limit) => (
        <LimitRow key={limit.id} limit={limit} now={now} />
      ))}
      {stale ? (
        <p className="usage-message">Could not check again. These are the last known limits.</p>
      ) : agent.status !== "ok" ? (
        <p className="usage-message">
          <Code text={agent.message ?? "Its limits could not be read."} />
        </p>
      ) : !agent.limits.length ? (
        <p className="usage-message">This plan has no limits to show.</p>
      ) : null}
    </section>
  );
}

function LimitRow({ limit, now }: { limit: UsageLimit; now: number }) {
  // started again since it was read: how much is left is not known
  const past = isPast(limit, now);
  const percent = left(limit);
  const resets = until(limit.resets_at, now);
  return (
    <div className={`usage-row ${past ? "" : `is-${levelOf(percent)}`}`}>
      <span className="truncate" title={labelOf(limit)}>
        {labelOf(limit)}
      </span>
      <span className="usage-bar" aria-hidden="true">
        <i style={{ width: past ? 0 : `${percent}%` }} />
      </span>
      <span>{past ? "–" : `${percent}% left`}</span>
      <span title={resets ? `Resets in ${resets}` : undefined}>{resets}</span>
    </div>
  );
}

/** A line with its commands, which are in backticks, as code. */
function Code({ text }: { text: string }) {
  return <>{text.split("`").map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}</>;
}
