// The sidebar's sessions: every session that is not archived, grouped and
// ordered as the heading's menu says, with what waits for the person under
// the session that sent it. The grouping, ordering and filtering are in
// lib/sidebarSessions; this draws them and keeps the choices in the
// settings.

import { waitingOn } from "@pinrail/client";
import { CountBadge } from "./CountBadge";
import {
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  FilterX,
  FolderGit2,
  GitBranch,
  MoreHorizontal,
  Pin,
  Plus,
  SlidersHorizontal,
} from "lucide-react";
import { Fragment, memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, NavLink } from "react-router";
import type { Review, Session } from "../api/types";
import { age, stamp } from "../lib/format";
import { fromSession, sessionLabel } from "../lib/sessions";
import {
  type Choices,
  type Group,
  type Row,
  DETAILS,
  HEADINGS,
  NO_FILTERS,
  STATE_LABEL,
  arrange,
  filtersSet,
  isSection,
  steadyOrder,
  waitingOf,
} from "../lib/sidebarSessions";
import { NO_PROJECT } from "../lib/url";
import { usePending, useProjects } from "../state/live";
import { useSettings } from "../state/settings";
import { AgentIcon } from "@pinrail/agent-icons";
import type { NewSessionInitial } from "./NewSession";
import { ReviewIcon } from "./ReviewIcon";
import { SessionMenu } from "./SessionMenu";
import { SidebarSessionsMenu, type ScopeChoice } from "./SidebarSessionsMenu";
import { ProjectAvatar } from "./ProjectAvatar";
import { sessionPath } from "./Thread";
import { Tooltip } from "./Tooltip";
import { useSessionList } from "../lib/useSessionList";
import { sameItems } from "../lib/reuse";
import { useSessionsSeen } from "../lib/useSessionsSeen";
import { useLatest } from "../lib/useLatest";
import { HostIcon } from "./HostIcon";
import { useHosts } from "../lib/hosts";

/** How often the working marks are checked against the time. */
const TICK_MS = 30_000;
/** At most this many sessions are fetched for the sidebar. */
const FETCHED = 200;

/** How long a row keeps its place under the pointer after its state changes. */
const HOLD_MS = 2_000;

const rowKey = (row: Row) => `${row.session.agent}/${row.session.id}`;

/** Each group's rows, by key, in the order shown. */
const orderOf = (groups: Group[]) => new Map(groups.map((group) => [group.key, group.rows.map(rowKey)]));

/** The groups with their rows in the order `held` keeps, where it keeps one. */
function holding(groups: Group[], held: Map<string, string[]> | null): Group[] {
  if (!held) return groups;
  return groups.map((group) => {
    const kept = held.get(group.key);
    if (!kept) return group;
    const byKey = new Map(group.rows.map((row) => [rowKey(row), row]));
    return { ...group, rows: steadyOrder(kept, group.rows.map(rowKey)).map((key) => byKey.get(key)!) };
  });
}

/**
 * The groups as `arrange` orders them, except while the pointer is over the
 * list: then the rows keep the places they had for 2 seconds after the
 * order changes, so the list does not move under the cursor.
 */
function useSteadyGroups(groups: Group[], hovering: boolean): Group[] {
  const [held, setHeld] = useState<Map<string, string[]> | null>(null);
  const [before, setBefore] = useState(groups);
  if (groups !== before) {
    setBefore(groups);
    if (hovering) {
      // a new order, not just a new list, holds the rows again
      const last = orderOf(before);
      const moved = groups.some((group) => {
        const kept = last.get(group.key);
        return !!kept && kept.join("\n") !== group.rows.map(rowKey).join("\n");
      });
      if (moved) setHeld(orderOf(holding(before, held)));
    }
  }
  useEffect(() => {
    if (!held) return;
    const timer = window.setTimeout(() => setHeld(null), HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [held]);
  return hovering ? holding(groups, held) : groups;
}

/**
 * A review on its own page, with the inbox as the way back. A question
 * from a session opens on its session's page, where it is answered: the
 * session's row then goes to the same page and keeps the thread drawn.
 */
const linkOf = (review: Review) =>
  review.kind !== "review" && review.requested_by && review.session
    ? sessionPath({ agent: review.requested_by, id: review.session })
    : `/reviews/${review.id}`;
// a review under its session names the session in its breadcrumb
const reviewLink = (review: Review, shown: string | null, session?: Session) => (
  <Link
    key={review.id}
    to={linkOf(review)}
    state={session && review.kind === "review" ? fromSession(session) : undefined}
    className={`sidebar-review sidebar-child ${review.kind !== "review" ? "is-question" : ""} ${shown === review.id ? "active" : ""}`}
    aria-current={shown === review.id ? "page" : undefined}
    data-testid="waiting-review"
  >
    <ReviewIcon review={review} size={13} strokeWidth={1.75} />
    <span className="sidebar-review-title truncate">{review.title}</span>
  </Link>
);

type RowProps = {
  row: Row;
  /** whether its group mixes repositories, which then names each row's */
  mixed: boolean;
  grouped: boolean;
  choices: Choices;
  now: number;
  shown: string | null;
  onMenu: (menu: { session: Session; anchor: HTMLElement }) => void;
  /** whether the sessions it started are hidden, for a row that has some */
  folded: boolean;
  /** whether a session hidden under it needs the person */
  hiddenNeedsYou: boolean;
  onFold: (row: Row) => void;
  /** the name of the session that started it, for a row not nested under it */
  startedFrom: string | null;
};

/** A session's row, drawn again only when what it shows changes: its
 *  session, its state, what waits in it, or the age it shows. */
const SessionRow = memo(function SessionRow({
  row,
  mixed,
  grouped,
  choices,
  now,
  shown,
  onMenu,
  folded,
  hiddenNeedsYou,
  onFold,
  startedFrom,
}: RowProps) {
  const s = row.session;
  // the server it runs on, named at the end of the row
  const host = useHosts(Boolean(s.host))?.get(s.host ?? "");
  const hostName = host?.name;
  // the chosen details, each a part of the line; the repository and the
  // branch with their icons, and the repository only when the groups do
  // not name it
  const details: { key: string; part: ReactNode }[] = choices.show_details
    ? DETAILS.filter((d) => choices.details.includes(d)).flatMap((d) => {
        const part =
          d === "activity" ? (
            `${age(s.last_at, now)} ago`
          ) : d === "status" ? (
            s.status?.kind === "step" ? (
              <span className="sidebar-session-text-part">{s.status.text}</span>
            ) : null
          ) : d === "repo" ? (
            choices.grouping !== "repository" &&
            !mixed &&
            s.repo && (
              <span className="sidebar-session-repo">
                <FolderGit2 size={10} aria-hidden />
                <span className="sidebar-session-repo-name">{s.repo}</span>
              </span>
            )
          ) : d === "branch" ? (
            s.ref && (
              <span className="sidebar-session-branch">
                <GitBranch size={10} aria-hidden />
                <span className="sidebar-session-branch-name">{s.ref}</span>
              </span>
            )
          ) : (
            s.agent
          );
        return part ? [{ key: d, part }] : [];
      })
    : [];
  // the tooltip: the full title, the state with what it is doing or waits
  // for, and the agent, the branch and what waits on the person
  const wait = s.presence?.state === "needs_input" ? s.presence.wait : null;
  const doing = wait
    ? wait.kind === "permission"
      ? [`${wait.tool ?? "A"} permission`, wait.summary]
      : [wait.kind === "auth" ? "Sign-in" : "A question", wait.summary]
    : [s.status?.text && s.status.text !== s.title ? s.status.text : null, null];
  const asks = waitingOn(s);
  const tip = (
    <span className="sidebar-session-tip">
      <span className="sidebar-session-tip-title">{sessionLabel(s)}</span>
      <span className="sidebar-session-tip-state">
        <span className={`sidebar-session-tip-dot is-${row.state}`} aria-hidden />
        <span className={`sidebar-session-tip-name is-${row.state}`}>{STATE_LABEL[row.state]}</span>
        {` · ${age(s.status?.at ?? s.last_at, now)} ago`}
        {doing[0] ? ` · ${doing[0]}` : null}
        {doing[1] ? (
          <>
            : <code>{doing[1]}</code>
          </>
        ) : null}
      </span>
      <span className="sidebar-session-tip-meta">
        {[s.agent, s.ref, asks ? `${asks} waiting on you` : null].filter(Boolean).join(" · ")}
      </span>
    </span>
  );
  return (
    <div
      key={`${s.agent}/${s.id}`}
      className={`sidebar-session-item ${grouped ? "" : "is-flat"} ${row.depth ? "is-child" : ""} ${
        row.children ? "has-children" : ""
      }`}
      style={row.depth ? ({ "--depth": row.depth } as React.CSSProperties) : undefined}
    >
      <Tooltip label={tip} side="top">
        <NavLink
          to={sessionPath(s)}
          className={`sidebar-session is-${row.state} ${grouped ? "" : "is-flat"}`}
          data-testid="sidebar-session"
          data-state={row.state}
          onContextMenu={(event) => {
            // a right-click opens the session's menu, at its button
            const button = event.currentTarget.parentElement?.querySelector<HTMLElement>(".sidebar-session-menu");
            if (!button) return;
            event.preventDefault();
            onMenu({ session: s, anchor: button });
          }}
        >
          <span className={`agent-mark is-${row.state}`} role="img" aria-label={STATE_LABEL[row.state]}>
            <AgentIcon requestedBy={s.agent} size={14} />
          </span>
          <span className="sidebar-session-text">
            <span className="sidebar-session-name">
              <span className="sidebar-review-title truncate">{sessionLabel(s)}</span>
              {startedFrom !== null ? (
                <span
                  className="sidebar-session-started"
                  role="img"
                  aria-label={`Started from ${startedFrom}`}
                  title={`Started from ${startedFrom}`}
                  data-testid="sidebar-session-started"
                >
                  <CornerDownRight size={12} aria-hidden />
                </span>
              ) : null}
              {s.pinned_at && !s.archived_at ? (
                <span className="sidebar-session-pin" role="img" aria-label="Pinned" data-testid="sidebar-session-pin">
                  <Pin size={12} aria-hidden />
                </span>
              ) : null}
            </span>
            {details.length > 0 ? (
              <span className="sidebar-session-details" title={stamp(s.last_at)}>
                {details.map(({ key, part }, i) => (
                  <Fragment key={key}>
                    {i > 0 ? <span aria-hidden>·</span> : null}
                    {part}
                  </Fragment>
                ))}
              </span>
            ) : null}
          </span>
          {s.host && hostName ? (
            <span className="sidebar-session-host-label" title={`Runs on the host ${hostName}`}>
              <HostIcon host={host} size={10} />
              <span className="truncate">{hostName}</span>
            </span>
          ) : null}
          {mixed && s.repo ? (
            <span className="sidebar-session-repo-label truncate" title={s.repo}>
              {s.repo.split("/").pop()}
            </span>
          ) : null}
          {row.children ? (
            <span
              className={`sidebar-children-count ${hiddenNeedsYou ? "is-needs_you" : ""}`}
              title={`Started ${row.children === 1 ? "1 session" : `${row.children} sessions`}`}
              data-testid="sidebar-children-count"
            >
              {row.children}
            </span>
          ) : null}
          {row.waiting > 0 ? (
            <span className="sidebar-badge" data-testid="sidebar-session-waiting">
              {row.waiting}
            </span>
          ) : null}
        </NavLink>
      </Tooltip>
      {row.children ? (
        <button
          type="button"
          className="sidebar-children-toggle"
          aria-expanded={!folded}
          aria-label={`${folded ? "Show" : "Hide"} the ${row.children === 1 ? "session" : `${row.children} sessions`} ${sessionLabel(s)} started`}
          data-testid="sidebar-children-toggle"
          onClick={() => onFold(row)}
        >
          {folded ? <ChevronRight size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
        </button>
      ) : null}
      <button
        type="button"
        className="bar-button sidebar-session-menu"
        aria-label={`${sessionLabel(s)} actions`}
        aria-haspopup="menu"
        data-testid="sidebar-session-menu"
        onClick={(event) => onMenu({ session: s, anchor: event.currentTarget })}
      >
        <MoreHorizontal size={14} />
      </button>
      {choices.show_reviews ? row.reviews.map((r) => reviewLink(r, shown, s)) : null}
    </div>
  );
}, sameRow);

/** Whether a row would show the same: the same session and state, the same
 *  reviews waiting, and the same ages at the new time. */
function sameRow(a: RowProps, b: RowProps): boolean {
  const s = b.row.session;
  return (
    a.row.session === s &&
    a.row.state === b.row.state &&
    a.row.waiting === b.row.waiting &&
    sameItems(a.row.reviews, b.row.reviews) &&
    a.mixed === b.mixed &&
    a.grouped === b.grouped &&
    a.choices === b.choices &&
    a.shown === b.shown &&
    a.onMenu === b.onMenu &&
    a.row.depth === b.row.depth &&
    a.row.children === b.row.children &&
    a.folded === b.folded &&
    a.hiddenNeedsYou === b.hiddenNeedsYou &&
    a.onFold === b.onFold &&
    a.startedFrom === b.startedFrom &&
    age(s.last_at, a.now) === age(s.last_at, b.now) &&
    age(s.status?.at ?? s.last_at, a.now) === age(s.status?.at ?? s.last_at, b.now)
  );
}

/** No sessions, the same array each time, while none have loaded. */
const NO_SESSIONS: Session[] = [];

/** A part of the list with a heading: the pinned sessions, the chats, or
 *  the groups. */
type Section = {
  key: string;
  label: string;
  groups: Group[];
  /** whether each group has a heading of its own */
  headed: boolean;
  chats: boolean;
};

/** The sessions in the sidebar, drawn again only when what they show
 *  changes, not when a count beside another link does. */
export const SidebarSessions = memo(function SidebarSessions({ shown }: { shown: string | null }) {
  const { pending } = usePending();
  const { namedProjects } = useProjects();
  const { settings, update } = useSettings();
  const choices = settings.sidebar.sessions;
  const [now, setNow] = useState(() => Date.now());
  // the options menu, by the button it opened from
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  // a session's own menu, by the button on its row
  const [sessionMenu, setSessionMenu] = useState<{ session: Session; anchor: HTMLElement } | null>(null);

  // each list keeps its sessions, and announces a rare discovery
  const seen = useSessionsSeen();
  // a session's waiting count and attention change when one of its reviews
  // starts or stops waiting, not when one is viewed or changed
  const waitingKey = useMemo(() => waitingOf(pending), [pending]);
  const sessions =
    useSessionList(FETCHED, choices.archived, waitingKey, (read) => {
      // the clock moves on with each list, which ages its sessions
      setNow(Date.now());
      seen(read);
    }) ?? NO_SESSIONS;
  // a session stops working once its last status is old enough
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const [hovering, setHovering] = useState(false);
  const arranged = useMemo(() => arrange(sessions, pending, choices, now), [sessions, pending, choices, now]);
  const groups = useSteadyGroups(arranged, hovering && choices.ordering === "status");
  const agents = useMemo(() => [...new Set(sessions.map((s) => s.agent))].sort(), [sessions]);
  // the projects first, with their avatars, then the repositories, then
  // sessions with none, as the inbox's filter lists them
  const repos = useMemo(() => {
    const projects = new Map<string, ScopeChoice>();
    for (const s of sessions) {
      if (!s.project) continue;
      const project = namedProjects.find((p) => p.id === s.project!.id) ?? s.project;
      projects.set(`project:${s.project.id}`, {
        value: `project:${s.project.id}`,
        label: s.project.name,
        icon: <ProjectAvatar project={project} size={16} />,
      });
    }
    const named = [...projects.values()].sort((a, b) => a.label.localeCompare(b.label));
    const plain = [...new Set(sessions.map((s) => s.repo ?? NO_PROJECT))].sort((a, b) =>
      a === NO_PROJECT ? 1 : b === NO_PROJECT ? -1 : a.localeCompare(b),
    );
    return [
      ...named,
      ...plain.map((r): ScopeChoice => ({
        value: r,
        label: r === NO_PROJECT ? "No repository" : r,
        icon: <FolderGit2 size={14} />,
      })),
    ];
  }, [sessions, namedProjects]);

  const change = (patch: Partial<Choices & { collapsed: string[] }>) => update({ sidebar: { sessions: patch } });
  // the pinned sessions and the chats stay folded or open whatever the grouping
  const keyOf = (group: Group) => (isSection(group) ? group.key : `${choices.grouping}:${group.key}`);
  const collapsed = new Set(choices.collapsed);
  const collapsedAll = groups.length > 0 && groups.every((g) => collapsed.has(keyOf(g)));
  const toggleKey = (key: string) =>
    change({
      collapsed: collapsed.has(key) ? choices.collapsed.filter((k) => k !== key) : [...choices.collapsed, key],
    });
  const toggleGroup = (group: Group) => toggleKey(keyOf(group));
  // the sessions an agent started, hidden under it
  const foldKey = (row: Row) => `children:${row.session.agent}/${row.session.id}`;
  const latestCollapsed = useLatest(choices.collapsed);
  const onFold = useCallback(
    (row: Row) => {
      const key = foldKey(row);
      const now = latestCollapsed.current;
      update({
        sidebar: { sessions: { collapsed: now.includes(key) ? now.filter((k) => k !== key) : [...now, key] } },
      });
    },
    [update, latestCollapsed],
  );
  // the names of the sessions, for the badge of a session not nested under
  // the one that started it
  const labels = useMemo(() => new Map(sessions.map((s) => [`${s.agent}/${s.id}`, sessionLabel(s)])), [sessions]);
  const startedFrom = (row: Row) => {
    const parent = row.session.parent;
    if (!parent || row.childOf) return null;
    return labels.get(`${parent.agent}/${parent.id}`) ?? "another session";
  };
  /** The rows shown: none under a session whose started sessions are
   *  hidden; and for each hidden one, whether it needs the person. */
  const visible = (rows: Row[]) => {
    const shownRows: { row: Row; folded: boolean; hiddenNeedsYou: boolean }[] = [];
    let hiddenBelow: number | null = null;
    let foldedEntry: { hiddenNeedsYou: boolean } | null = null;
    for (const row of rows) {
      if (hiddenBelow !== null && row.depth > hiddenBelow) {
        if (foldedEntry && row.state === "needs_you") foldedEntry.hiddenNeedsYou = true;
        continue;
      }
      hiddenBelow = null;
      foldedEntry = null;
      const folded = row.children > 0 && collapsed.has(foldKey(row));
      const entry = { row, folded, hiddenNeedsYou: false };
      shownRows.push(entry);
      if (folded) {
        hiddenBelow = row.depth;
        foldedEntry = entry;
      }
    }
    return shownRows;
  };

  const groupHead = (group: Group) => {
    const open = !collapsed.has(keyOf(group));
    const Chevron = open ? ChevronDown : ChevronRight;
    return (
      <div className="sidebar-group-head" data-testid="sidebar-group">
        <button
          type="button"
          className="sidebar-group-toggle"
          aria-expanded={open}
          aria-label={`${open ? "Collapse" : "Expand"} ${group.label}`}
          onClick={() => toggleGroup(group)}
        >
          <Chevron size={13} />
        </button>
        {group.kind === "project" ? (
          <NavLink
            to={`/?project=${encodeURIComponent(group.key.slice("project:".length))}`}
            className="sidebar-group-name"
          >
            {group.project ? <ProjectAvatar project={group.project} size={16} /> : null}
            <span className="sidebar-review-title truncate" data-testid="sidebar-group-name">
              {group.label}
            </span>
          </NavLink>
        ) : group.kind === "repository" ? (
          <NavLink to={`/?repo=${encodeURIComponent(group.key || NO_PROJECT)}`} className="sidebar-group-name">
            <FolderGit2 size={14} strokeWidth={1.75} className={group.key ? "" : "is-faint"} />
            <span className="sidebar-review-title truncate" data-testid="sidebar-group-name">
              {group.label}
            </span>
          </NavLink>
        ) : (
          <button type="button" className="sidebar-group-name" onClick={() => toggleGroup(group)}>
            <span className="sidebar-review-title truncate" data-testid="sidebar-group-name">
              {group.label}
            </span>
          </button>
        )}
        {group.waiting > 0 ? <CountBadge count={group.waiting} /> : null}
      </div>
    );
  };

  // the pinned sessions and the chats are sections of their own, and the
  // other groups share the one named after the grouping
  const rest = groups.filter((g) => !isSection(g));
  const sections: Section[] = groups
    .filter(isSection)
    .map((g) => ({ key: keyOf(g), label: g.label, groups: [g], headed: false, chats: g.kind === "chats" }));
  if (rest.length || !sections.length) {
    const ungrouped = choices.grouping === "none";
    sections.push({
      key: ungrouped ? "none:" : "section:groups",
      label: ungrouped && rest.length ? rest[0].label : HEADINGS[choices.grouping],
      groups: rest,
      headed: !ungrouped,
      chats: false,
    });
  }
  // the only section has nothing to make room for, and does not fold
  const folds = sections.length > 1 || !sections[0].groups.some((g) => !isSection(g));
  const sectionOpen = (section: Section) => !folds || !collapsed.has(section.key);

  const sectionHead = (section: Section, buttons?: ReactNode) => {
    const open = sectionOpen(section);
    const Chevron = open ? ChevronDown : ChevronRight;
    const waiting = section.headed && open ? 0 : section.groups.reduce((n, g) => n + g.waiting, 0);
    return (
      <h2>
        {folds && section.groups.length ? (
          <button
            type="button"
            className="sidebar-section-name"
            aria-expanded={open}
            onClick={() => toggleKey(section.key)}
          >
            {section.label}
            <Chevron size={12} aria-hidden="true" />
          </button>
        ) : (
          section.label
        )}
        <span className="sidebar-sessions-actions">
          {waiting > 0 && folds ? <CountBadge count={waiting} /> : null}
          {section.chats ? (
            <Tooltip label="New chat" side="bottom">
              <button
                type="button"
                className="bar-button sidebar-sessions-button"
                aria-label="New chat"
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent<NewSessionInitial>("pinrail:start-agent", {
                      detail: { chat: true, host: "local" },
                    }),
                  )
                }
              >
                <Plus size={13} />
              </button>
            </Tooltip>
          ) : null}
          {buttons}
        </span>
      </h2>
    );
  };

  /** A group's rows, below its own heading when its section has several. */
  const groupRows = (group: Group, headed: boolean) => {
    const open = !headed || !collapsed.has(keyOf(group));
    return (
      <div
        key={group.key || "none"}
        className={`sidebar-group ${choices.nest && group.rows.some((r) => r.children) ? "has-tree" : ""}`}
      >
        {headed ? groupHead(group) : null}
        {open ? (
          <>
            {group.loose.map((r) => reviewLink(r, shown))}
            {visible(group.rows).map(({ row, folded, hiddenNeedsYou }) => (
              <SessionRow
                key={`${row.session.agent}/${row.session.id}`}
                row={row}
                mixed={group.mixed}
                grouped={headed}
                choices={choices}
                now={now}
                shown={shown}
                onMenu={setSessionMenu}
                folded={folded}
                hiddenNeedsYou={hiddenNeedsYou}
                onFold={onFold}
                startedFrom={startedFrom(row)}
              />
            ))}
          </>
        ) : null}
      </div>
    );
  };

  const options = (
    <>
      {/* while a filter hides sessions, a way to show them all again */}
      {filtersSet(choices) ? (
        <Tooltip label="Clear filters" side="bottom">
          <button
            type="button"
            className="bar-button sidebar-sessions-button sidebar-sessions-clear"
            aria-label="Clear the sidebar's filters"
            onClick={() => change(NO_FILTERS)}
          >
            <FilterX size={13} />
          </button>
        </Tooltip>
      ) : null}
      <Tooltip label="Grouping, ordering and filters" side="bottom">
        <button
          type="button"
          className={`bar-button sidebar-sessions-button ${menu ? "is-on" : ""}`}
          aria-label="Sessions options"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(e) => {
            const anchor = e.currentTarget;
            setMenu((m) => (m ? null : anchor));
          }}
        >
          <SlidersHorizontal size={13} />
        </button>
      </Tooltip>
    </>
  );

  return (
    <section
      className="sidebar-sessions"
      aria-label={HEADINGS[choices.grouping]}
      onPointerEnter={() => setHovering(true)}
      onPointerLeave={() => setHovering(false)}
    >
      <div className="sidebar-scroll" data-testid="sidebar-scroll">
        {sections.map((section, i) => (
          <div key={section.key} className="sidebar-section">
            {sectionHead(section, i ? undefined : options)}
            {sectionOpen(section) ? section.groups.map((group) => groupRows(group, section.headed)) : null}
          </div>
        ))}
        {groups.length === 0 ? <p className="sidebar-empty">No sessions yet</p> : null}
      </div>
      {sessionMenu ? (
        <SessionMenu
          key={`${sessionMenu.session.agent}/${sessionMenu.session.id}`}
          session={sessionMenu.session}
          anchor={sessionMenu.anchor}
          onClose={() => setSessionMenu(null)}
        />
      ) : null}
      {menu ? (
        <SidebarSessionsMenu
          anchor={menu}
          choices={choices}
          agents={agents}
          repos={repos}
          collapsedAll={collapsedAll}
          onChange={change}
          onCollapseAll={(collapse) => change({ collapsed: collapse ? groups.map(keyOf) : [] })}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </section>
  );
});
