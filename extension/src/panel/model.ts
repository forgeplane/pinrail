// What the side panel shows of sessions: their groups by the attention they
// ask, and their names. A session's thread comes from @pinrail/client.

import type { Attention, Session } from "@pinrail/client";

export type Group = { key: string; label: string; sessions: Session[] };

const GROUPS: { key: string; label: string; holds: Attention[] }[] = [
  { key: "needs_you", label: "Needs you", holds: ["needs_you"] },
  { key: "working", label: "Working", holds: ["working"] },
  { key: "finished", label: "Finished", holds: ["finished"] },
  { key: "idle", label: "Idle", holds: ["idle", "unknown"] },
  { key: "stopped", label: "Stopped", holds: ["stopped"] },
];

/** The sessions in their groups, each newest first, without empty groups. */
export function groupSessions(sessions: Session[]): Group[] {
  return GROUPS.map(({ key, label, holds }) => ({
    key,
    label,
    sessions: sessions
      .filter((s) => holds.includes(s.attention ?? "unknown"))
      .sort((a, b) => b.last_at.localeCompare(a.last_at)),
  })).filter((g) => g.sessions.length > 0);
}

/** The name the app shows for a session. */
export function sessionName(session: Session): string {
  return session.name || session.generated_name || session.title || session.id;
}

/** What the session list names a session by: its title, or else its name. */
export function sessionTitle(session: Session): string {
  return session.title || sessionName(session);
}

/** Where a session works, as the app names it: its repository, such as
 *  `forgeplane/pinrail`, or else its folder, and its branch. */
export function sessionWhere(session: Session): { place: string | null; branch: string | null } {
  const place = session.repo ?? session.folder?.split("/").filter(Boolean).pop() ?? null;
  return { place, branch: session.ref };
}

/** How long ago a session last did something, as the list says it: now, 5 min, 2 h, 3 d. */
export function sessionAge(session: Session, now: number): string {
  const minutes = Math.floor((now - Date.parse(session.last_at)) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} d`;
}

/** How many questions and reviews of a session wait for the person. */
export function waitingOn(session: Session): number {
  return session.waiting.questions + session.waiting.reviews;
}

/** The number of sessions that need the person, for the icon's badge. */
export function needingYou(sessions: Session[]): number {
  return sessions.filter((s) => s.attention === "needs_you").length;
}
