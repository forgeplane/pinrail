// The sessions a person can name in a message to an agent: typed `@` lists
// them above the reviews, and the text after it narrows them. Choosing one
// puts its id in the message, and the pinrail skill tells the agent how to
// read the session and send it a message.

import { sessionLabel } from "@pinrail/client";
import type { Session } from "../api/types";
import { matchWords } from "./fuzzy";
import { agentName } from "./reviewPicker";
import { stateOf } from "./sidebarSessions";

/** A session offered, with where its name matched. */
export type SessionOffer = { session: Session; nameHits: number[] };

/** The most sessions listed before anything is typed, and after. */
export const OFFERED_IDLE = 5;
export const OFFERED_FOUND = 8;

/** Whether the session's agent may still run it: every state but stopped,
 *  since a state that is not known may still be a running agent. */
export const isActive = (session: Session) => stateOf(session) !== "stopped";

const newest = (a: Session, b: Session) => b.last_at.localeCompare(a.last_at);

/** The sessions to offer for `query`, without archived ones and the session
 *  `self` the message goes to. With nothing typed, the active sessions, those
 *  that need the person first, then by their latest activity. With a query,
 *  the sessions whose name, stage, agent or repository matches: the active
 *  ones first, each group by how well it matches, then the newest first. */
export function sessionOffers(
  sessions: Session[],
  query: string,
  self: { agent: string; id: string } | null,
): SessionOffer[] {
  const listed = sessions.filter((s) => !s.archived_at && !(self && s.agent === self.agent && s.id === self.id));
  if (!query.trim()) {
    const needs = (s: Session) => (stateOf(s) === "needs_you" ? 0 : 1);
    return listed
      .filter(isActive)
      .sort((a, b) => needs(a) - needs(b) || newest(a, b))
      .slice(0, OFFERED_IDLE)
      .map((session) => ({ session, nameHits: [] }));
  }
  const found: (SessionOffer & { score: number })[] = [];
  for (const session of listed) {
    const name = matchWords(query, sessionLabel(session));
    // the stage, the agent's or the repository's name narrows the list,
    // without marks
    const other = name
      ? null
      : matchWords(query, [session.title, agentName(session.agent), session.repo].filter(Boolean).join(" "));
    if (!name && !other) continue;
    found.push({ session, nameHits: name?.indices ?? [], score: name ? name.score : other!.score - 20 });
  }
  const active = (o: SessionOffer) => (isActive(o.session) ? 0 : 1);
  found.sort((a, b) => active(a) - active(b) || b.score - a.score || newest(a.session, b.session));
  return found.slice(0, OFFERED_FOUND).map(({ session, nameHits }) => ({ session, nameHits }));
}
