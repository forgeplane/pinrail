// The sessions a session started, at any depth, as the list in its header
// groups them.

import { sessionLabel, waitingOn } from "@pinrail/client";
import type { Session } from "../api/types";
import { stateOf, type State } from "./sidebarSessions";

/** A session with those it started. */
export type Branch = { session: Session; under: Branch[] };

export type StartedGroup = "needs_you" | "working" | "quiet" | "stopped";

/** The groups in the order the list shows them. */
const GROUPS: StartedGroup[] = ["needs_you", "working", "quiet", "stopped"];

export const GROUP_LABEL: Record<StartedGroup, string> = {
  needs_you: "Needs you",
  working: "Working",
  quiet: "Finished and idle",
  stopped: "Stopped",
};

const GROUP_OF: Record<State, StartedGroup> = {
  needs_you: "needs_you",
  working: "working",
  finished: "quiet",
  idle: "quiet",
  unknown: "quiet",
  stopped: "stopped",
};

const keyOf = (s: { agent: string; id: string }) => `${s.agent}/${s.id}`;

/** Every session of the branches, each before those it started. */
export const flat = (branches: Branch[]): Session[] => branches.flatMap((b) => [b.session, ...flat(b.under)]);

/** The sessions as branches, in the order listed: one whose parent is not
 *  among them is a branch of its own. */
export function branchesOf(sessions: Session[]): Branch[] {
  const all = new Map(sessions.map((session) => [keyOf(session), { session, under: [] } as Branch]));
  const top: Branch[] = [];
  for (const branch of all.values()) {
    const parent = branch.session.parent && all.get(keyOf(branch.session.parent));
    (parent && parent !== branch ? parent.under : top).push(branch);
  }
  return top;
}

/** The branches by the most urgent state in each, without the empty groups. */
export function groupsOf(branches: Branch[]): { group: StartedGroup; branches: Branch[] }[] {
  const urgent = (branch: Branch) =>
    Math.min(...flat([branch]).map((session) => GROUPS.indexOf(GROUP_OF[stateOf(session)])));
  return GROUPS.map((group, i) => ({ group, branches: branches.filter((b) => urgent(b) === i) })).filter(
    (g) => g.branches.length > 0,
  );
}

/** What the session is doing, or what it needs from the person, or null
 *  when it stopped or said nothing that its name does not say. */
export function doing(session: Session): string | null {
  const state = stateOf(session);
  if (state === "stopped") return null;
  if (state === "needs_you") {
    const wait = session.presence?.state === "needs_input" ? session.presence.wait : null;
    if (wait?.summary) return wait.summary;
    if (wait?.kind === "permission")
      return wait.tool ? `Waits for the ${wait.tool} permission` : "Waits for a permission";
    if (wait?.kind === "auth") return "Waits for you to sign in";
    const { questions, reviews } = session.waiting;
    if (waitingOn(session) > 0) {
      const count = (n: number, one: string) => (n ? [`${n} ${one}${n === 1 ? "" : "s"}`] : []);
      return `${[...count(questions, "question"), ...count(reviews, "review")].join(" and ")} for you`;
    }
  }
  const text = session.status?.text;
  return text && text !== sessionLabel(session) ? text : null;
}
