// The sessions a session started, in its header.

import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { ChevronDown } from "lucide-react";
import { AgentIcon } from "@pinrail/agent-icons";
import { sessionLabel } from "@pinrail/client";
import type { Session } from "../../api/types";
import { age } from "../../lib/format";
import { STATE_LABEL, stateOf } from "../../lib/sidebarSessions";
import { branchesOf, doing, flat, groupsOf, GROUP_LABEL, type Branch } from "../../lib/startedSessions";
import { sessionPath } from "../../lib/url";
import { useSessionList } from "../../lib/useSessionList";
import { PopoverMenu, type MenuEntry } from "../PopoverMenu";

/** The sessions this session started, as a button that lists them by state,
 *  each with what it is doing and those it started in turn. Nothing shows
 *  while it has started none. */
export function StartedSessions({ session }: { session: Session }) {
  const [total, setTotal] = useState(0);
  const listed = useSessionList(200, true, null, (_, all) => setTotal(all), `${session.agent}/${session.id}`);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const branches = useMemo(() => branchesOf(listed ?? []), [listed]);
  if (!listed?.length) return null;
  const all = total > listed.length ? total : branches.length;
  const count = all === 1 ? "1 started session" : `${all} started sessions`;
  const agents = [...new Set(listed.map((s) => s.agent))];
  const inState = (state: string) => listed.filter((s) => stateOf(s) === state).length;
  const needs = inState("needs_you");
  const working = inState("working");
  return (
    <span className="thread-meta-children">
      <button
        type="button"
        className="thread-meta-children-button"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        data-testid="thread-started-sessions"
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        <span className="thread-meta-children-agents" aria-hidden>
          {agents.slice(0, 3).map((agent) => (
            <AgentIcon key={agent} requestedBy={agent} size={13} />
          ))}
        </span>
        {agents.length > 3 ? <span className="thread-meta-children-more">+{agents.length - 3}</span> : null}
        {count}
        {needs ? (
          <span className="thread-meta-children-now is-needs_you">
            {needs} {needs === 1 ? "needs" : "need"} you
          </span>
        ) : working ? (
          <span className="thread-meta-children-now">{working} working</span>
        ) : null}
        <ChevronDown size={12} aria-hidden />
      </button>
      {anchor ? <StartedMenu anchor={anchor} branches={branches} onClose={() => setAnchor(null)} /> : null}
    </span>
  );
}

function StartedMenu({ anchor, branches, onClose }: { anchor: HTMLElement; branches: Branch[]; onClose: () => void }) {
  const navigate = useNavigate();
  // the branches open, by their session, and whether the stopped ones show
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [stopped, setStopped] = useState(false);
  const toggle = (key: string) => {
    const next = new Set(open);
    if (!next.delete(key)) next.add(key);
    setOpen(next);
  };

  const rows = ({ session, under }: Branch, depth: number): MenuEntry[] => {
    const state = stateOf(session);
    const key = `${session.agent}/${session.id}`;
    const below = flat(under);
    return [
      {
        label: sessionLabel(session),
        mark: (
          <span className={`agent-mark is-${state}`}>
            <AgentIcon requestedBy={session.agent} size={14} />
          </span>
        ),
        tooltip: STATE_LABEL[state],
        hint: age(session.last_at),
        detail: doing(session) ?? undefined,
        asks_person: state === "needs_you",
        depth,
        branch: below.length
          ? {
              count: below.length,
              needs: below.some((s) => stateOf(s) === "needs_you"),
              open: open.has(key),
              onToggle: () => toggle(key),
            }
          : undefined,
        onPick: () => navigate(sessionPath(session)),
      },
      ...(open.has(key) ? under.flatMap((b) => rows(b, depth + 1)) : []),
    ];
  };

  const entries = groupsOf(branches).flatMap(({ group, branches }): MenuEntry[] => {
    const label = GROUP_LABEL[group];
    const count = branches.length;
    const listed = () => branches.flatMap((b) => rows(b, 0));
    if (group === "stopped")
      return [
        { kind: "fold", label, count, open: stopped, onToggle: () => setStopped(!stopped) },
        ...(stopped ? listed() : []),
      ];
    return [{ kind: "heading", label, count, needs: group === "needs_you" }, ...listed()];
  });
  return (
    <PopoverMenu
      anchor={anchor}
      label="Started sessions"
      className="started-sessions-menu"
      onClose={onClose}
      entries={entries}
    />
  );
}
