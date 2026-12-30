// The sidebar's list of sessions: which state each one is in, and how the
// heading's menu groups, orders and filters them. Pure functions of the
// sessions, the waiting reviews, the choices and the time, so the component
// only draws what they return.

import { waitingOn } from "@pinrail/client";
import type {
  Attention,
  ListedState,
  Review,
  Session,
  SidebarDetail,
  SidebarGrouping,
  SidebarOrdering,
  SidebarSessionChoices,
} from "../api/types";
import { age } from "./format";
import { CHATS } from "./grouping";

export type Grouping = SidebarGrouping;
export type Ordering = SidebarOrdering;
/** What a session's mark shows: the attention it asks of the person. */
export type State = Attention;
/** The states the Status grouping and filter list; an unknown session is
 *  listed as idle. */
export const LISTED_STATES = [
  "needs_you",
  "finished",
  "working",
  "idle",
  "stopped",
] as const satisfies readonly ListedState[];
export type { ListedState };
/** The name of each state, as the marks, groups and filters show it. */
export const STATE_LABEL: Record<State, string> = {
  needs_you: "Needs you",
  finished: "Finished",
  working: "Working",
  idle: "Idle",
  stopped: "Stopped",
  unknown: "Status unknown",
};
/** The state a session is listed under. */
export const listedAs = (state: State): ListedState => (state === "unknown" ? "idle" : state);
/** The details a session's second line can show. */
export type Detail = SidebarDetail;
/** The details in the order the line shows them, whatever order they were chosen in. */
export const DETAILS: Detail[] = ["activity", "status", "repo", "branch", "agent"];

export type Choices = SidebarSessionChoices;

export const DEFAULT_CHOICES: Choices = {
  grouping: "repository",
  ordering: "status",
  show_details: false,
  details: ["activity", "status"],
  show_reviews: true,
  nest: true,
  agents: [],
  repos: [],
  states: [],
  archived: false,
};

/** How many filters are set, for the menu's Reset. */
/** The choices that clear every filter, and keep the grouping and details. */
export const NO_FILTERS = {
  agents: DEFAULT_CHOICES.agents,
  repos: DEFAULT_CHOICES.repos,
  states: DEFAULT_CHOICES.states,
  archived: DEFAULT_CHOICES.archived,
} satisfies Partial<Choices>;

export const filtersSet = (c: Choices) =>
  (c.agents.length ? 1 : 0) + (c.repos.length ? 1 : 0) + (c.states.length ? 1 : 0) + (c.archived ? 1 : 0);

/**
 * What a session asks of the person: the server's attention when its
 * agent's hooks or terminal report on it, and otherwise idle. Statuses
 * name the work, and say nothing of the state.
 */
export function stateOf(session: Session): State {
  if (waitingOn(session) > 0) return "needs_you";
  if (session.presence && session.attention) return session.attention;
  return "idle";
}

/** How long a working agent may go without a report before it is no
 *  longer known to work, as the core counts it. */
const STALE_MS = 30 * 60_000;

/** Whether the session's agent works, as its last report says: also while
 *  a question or a review waits on the person, which its state shows
 *  first. */
export function agentWorks(session: Session, now = Date.now()): boolean {
  const p = session.presence;
  return p?.state === "working" && now - Date.parse(p.updated_at) <= STALE_MS;
}

/** Why a session stopped, as its header says it. */
const STOPPED: Record<string, string> = {
  ended: "session ended",
  exited: "process exited",
  cleared: "cleared",
  restart: "computer restarted",
};

/**
 * The chip beside a session's title: its state, and what explains it. A
 * session whose agent reports no state shows one only while something
 * waits on the person.
 */
export function chipOf(
  session: Session,
  now: number,
): { state: State; label: string; detail: string | null; text: string } | null {
  const state = stateOf(session);
  const p = session.presence;
  const chip = (label: string, detail: string | null = null) => ({
    state,
    label,
    detail,
    text: detail ? `${label} · ${detail}` : label,
  });
  switch (state) {
    case "needs_you": {
      const waiting = waitingOn(session);
      if (waiting) return chip("Needs you", `${waiting} waiting`);
      if (p?.wait?.kind === "permission")
        return chip("Needs you", p.wait.tool ? `${p.wait.tool} permission` : "a permission");
      return chip("Needs you", "a question");
    }
    case "finished":
      return chip("Finished");
    case "working":
      return chip("Working", p ? age(p.turn_started ?? p.since, now) : null);
    case "idle":
      return p ? chip("Idle") : null;
    case "stopped": {
      const why = p?.stop_reason ? STOPPED[p.stop_reason] : null;
      return chip("Stopped", why);
    }
    case "unknown":
      return p ? chip("Status unknown") : null;
  }
}

/**
 * The order to show while the pointer is over the list: the rows shown
 * keep their places, a row that left goes, and a new row takes the place
 * `next` gives it.
 */
export function steadyOrder(shown: string[], next: string[]): string[] {
  const kept = new Set(next);
  const order = shown.filter((key) => kept.has(key));
  const known = new Set(order);
  next.forEach((key, i) => {
    if (!known.has(key)) order.splice(Math.min(i, order.length), 0, key);
  });
  return order;
}

export type Row = {
  session: Session;
  state: State;
  /** what waits in it, from the live list */
  reviews: Review[];
  waiting: number;
  /** how deep it is nested under the sessions that started it */
  depth: number;
  /** how many sessions it started that are nested under it */
  children: number;
  /** the key of the session it is nested under */
  childOf: string | null;
};

export type Group = {
  key: string;
  label: string;
  /** the pinned sessions, a project, a repository, the chats, or a status or a time */
  kind: "pinned" | "project" | "repository" | "chats" | "other";
  /** a project whose sessions and reviews come from more than one repository */
  mixed: boolean;
  /** the project, for a project's group */
  project?: { id: string; name: string; color?: string | null; emoji?: string | null };
  rows: Row[];
  /** waiting reviews that came from no session */
  loose: Review[];
  /** what waits in the group */
  waiting: number;
};

/** The heading, named after the grouping. */
export const HEADINGS: Record<Grouping, string> = {
  project: "Projects",
  repository: "Repositories",
  status: "Status",
  updated: "Updated",
  none: "Sessions",
};

const STATUS_GROUPS = LISTED_STATES.map((key) => ({ key, label: STATE_LABEL[key] }));
const UPDATED_GROUPS = [
  { key: "hour", label: "Last hour" },
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "earlier", label: "Earlier" },
];

const sessionKey = (agent: string, id: string) => `${agent}/${id}`;

/** The Pinned group's key, which no project, repository, status or time has. */
export const PINNED_KEY = ":pinned";

/** Whether a group is a section of the sidebar with a heading of its own,
 *  beside the one that holds the other groups. */
export const isSection = (group: Group) => group.kind === "pinned" || group.kind === "chats";
const pinned = (row: Row) => !!row.session.pinned_at && !row.session.archived_at;

function updatedKey(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (now - at < 60 * 60_000) return "hour";
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  if (at >= midnight.getTime()) return "today";
  const yesterday = new Date(midnight);
  yesterday.setDate(yesterday.getDate() - 1);
  return at >= yesterday.getTime() ? "yesterday" : "earlier";
}

/** The Priority order: what needs the person, then finished turns, work, idle and stopped sessions. */
const statusRank = (row: Row) => LISTED_STATES.indexOf(listedAs(row.state));

/**
 * The groups the sidebar lists, in order, each with its sessions in order.
 * A group with nothing in it is left out.
 */
export function arrange(sessions: Session[], pending: Review[], choices: Choices, now: number): Group[] {
  // what waits, by the session that sent it
  const bySession = new Map<string, Review[]>();
  const loose: Review[] = [];
  for (const review of pending) {
    if (review.requested_by && review.session) {
      const key = sessionKey(review.requested_by, review.session);
      bySession.set(key, [...(bySession.get(key) ?? []), review]);
    } else loose.push(review);
  }

  // states saved before they were renamed are ignored
  const states = choices.states.filter((s) => (LISTED_STATES as readonly string[]).includes(s));
  const listed = (repo: string | null | undefined, project?: { id: string } | null) =>
    !choices.repos.length ||
    choices.repos.includes(repo ?? "-") ||
    (!!project && choices.repos.includes(`project:${project.id}`));
  const rows: Row[] = sessions
    .filter((s) => choices.archived || !s.archived_at)
    .filter((s) => !choices.agents.length || choices.agents.includes(s.agent))
    .filter((s) => listed(s.repo, s.project))
    .map((session) => ({
      session,
      state: stateOf(session),
      reviews: bySession.get(sessionKey(session.agent, session.id)) ?? [],
      waiting: waitingOn(session),
      depth: 0,
      children: 0,
      childOf: null as string | null,
    }))
    .filter((row) => !states.length || states.includes(listedAs(row.state)));

  const recent = (a: Row, b: Row) => b.session.last_at.localeCompare(a.session.last_at);
  const ordered =
    choices.ordering === "status" ? (a: Row, b: Row) => statusRank(a) - statusRank(b) || recent(a, b) : recent;
  // the pinned sessions first, in the order they were pinned
  rows.sort((a, b) =>
    pinned(a) && pinned(b)
      ? a.session.pinned_at!.localeCompare(b.session.pinned_at!)
      : Number(pinned(b)) - Number(pinned(a)) || ordered(a, b),
  );

  // a review from no session follows the agent filter only when it has an agent
  const looseShown = loose
    .filter((r) => listed(r.origin.repo, r.project))
    .filter((r) => !choices.agents.length || (!!r.requested_by && choices.agents.includes(r.requested_by)))
    .filter(() => !states.length || states.includes("needs_you"));

  const groups = new Map<string, Group>();
  /** the repositories seen in each group, to tell a mixed project */
  const seen = new Map<string, Set<string>>();
  const groupFor = (key: string, label: string, repo: string | null | undefined, project?: Group["project"] | null) => {
    let group = groups.get(key);
    if (!group) {
      const kind =
        key === PINNED_KEY
          ? "pinned"
          : key.startsWith("project:")
            ? "project"
            : key === CHATS
              ? "chats"
              : choices.grouping === "repository" || choices.grouping === "project"
                ? "repository"
                : "other";
      group = { key, label, kind, mixed: false, rows: [], loose: [], waiting: 0 };
      if (kind === "project" && project) group.project = project;
      groups.set(key, group);
      seen.set(key, new Set());
    }
    const repos = seen.get(key)!;
    repos.add(repo ?? "");
    group.mixed = group.kind === "project" && repos.size > 1;
    return group;
  };
  /** a project's group, or the repository's when it is in none */
  const projectKey = (
    project: { id: string; name: string } | null | undefined,
    repo: string | null | undefined,
  ): [string, string] => (project ? [`project:${project.id}`, project.name] : [repo ?? "", repo ?? "No repository"]);
  const keyOf = (row: Row): [string, string] => {
    if (row.session.kind === "chat" && (choices.grouping === "project" || choices.grouping === "repository")) {
      return [CHATS, "Chats"];
    }
    switch (choices.grouping) {
      case "project":
        return projectKey(row.session.project, row.session.repo);
      case "repository":
        return [row.session.repo ?? "", row.session.repo ?? "No repository"];
      case "status": {
        const key = listedAs(row.state);
        return [key, STATE_LABEL[key]];
      }
      case "updated": {
        const key = updatedKey(row.session.last_at, now);
        return [key, UPDATED_GROUPS.find((g) => g.key === key)!.label];
      }
      case "none":
        return ["", anyPinned ? "Other sessions" : HEADINGS.none];
    }
  };
  const anyPinned = rows.some(pinned);
  const looseKeyOf = (review: Review): [string, string] => {
    switch (choices.grouping) {
      case "project":
        return projectKey(review.project, review.origin.repo);
      case "repository":
        return [review.origin.repo ?? "", review.origin.repo ?? "No repository"];
      case "status":
        return ["needs_you", STATE_LABEL.needs_you];
      case "updated": {
        const key = updatedKey(review.created_at, now);
        return [key, UPDATED_GROUPS.find((g) => g.key === key)!.label];
      }
      case "none":
        return ["", anyPinned ? "Other sessions" : HEADINGS.none];
    }
  };
  // projects and repositories come in the order of their first session,
  // which the ordering put first; status and updated groups in their fixed
  // order
  for (const [row, top] of nested(rows, choices.nest, pinned)) {
    const group = pinned(top)
      ? groupFor(PINNED_KEY, "Pinned", top.session.repo)
      : groupFor(...keyOf(top), top.session.repo, top.session.project);
    group.rows.push(row);
    group.waiting += row.waiting;
  }
  for (const review of looseShown) {
    const group = groupFor(...looseKeyOf(review), review.origin.repo, review.project);
    group.loose.push(review);
    group.waiting += 1;
  }
  const fixed = choices.grouping === "status" ? STATUS_GROUPS : choices.grouping === "updated" ? UPDATED_GROUPS : null;
  const all = [...groups.values()];
  if (fixed) all.sort((a, b) => fixed.findIndex((g) => g.key === a.key) - fixed.findIndex((g) => g.key === b.key));
  // the pinned sessions above the others, whatever the grouping, then the chats
  const first = (kind: Group["kind"]) => all.filter((g) => g.kind === kind);
  return [...first("pinned"), ...first("chats"), ...all.filter((g) => !isSection(g))];
}

/**
 * The rows in the order listed, each with the row whose group it goes in:
 * with `nest`, a session an agent started follows that agent's session, at
 * any depth, and goes in its group; a session whose parent is not listed
 * stays where it is, and so does a pinned one.
 */
function nested(rows: Row[], nest: boolean, pinned: (row: Row) => boolean): [Row, Row][] {
  if (!nest) return rows.map((row) => [row, row]);
  const byKey = new Map(rows.map((row) => [sessionKey(row.session.agent, row.session.id), row]));
  const parentOf = (row: Row) => {
    const parent = row.session.parent;
    const key = parent ? sessionKey(parent.agent, parent.id) : null;
    return key && !pinned(row) && key !== sessionKey(row.session.agent, row.session.id) && byKey.has(key) ? key : null;
  };
  const children = new Map<string, Row[]>();
  for (const row of rows) {
    const parent = parentOf(row);
    if (parent) children.set(parent, [...(children.get(parent) ?? []), row]);
  }
  const out: [Row, Row][] = [];
  const placed = new Set<string>();
  const place = (row: Row, top: Row, depth: number, childOf: string | null) => {
    const key = sessionKey(row.session.agent, row.session.id);
    if (placed.has(key)) return;
    placed.add(key);
    const under = children.get(key) ?? [];
    out.push([{ ...row, depth, childOf, children: under.length }, top]);
    for (const child of under) place(child, top, depth + 1, key);
  };
  for (const row of rows) if (!parentOf(row)) place(row, row, 0, null);
  // sessions that started each other in a loop, which no top row reaches
  for (const row of rows) place(row, row, 0, null);
  return out;
}

/** Which reviews wait in which sessions, as one string. */
export const waitingOf = (pending: Review[]) =>
  pending
    .filter((r) => r.requested_by && r.session)
    .map((r) => `${r.requested_by}/${r.session}/${r.id}`)
    .sort()
    .join("\n");
