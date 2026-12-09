// What the side panel shows of sessions: their groups by the attention they
// ask, and where they work. Their names, ages and threads come from
// @pinrail/client, as the app's do.

import { generatedBeside, sessionLabel, stageBeside, type Attention, type Session } from "@pinrail/client";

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

/** Where a session works, as the app names it: its repository, such as
 *  `forgeplane/pinrail`, or else its folder, and its branch. */
export function sessionWhere(session: Session): { place: string | null; branch: string | null } {
  const place = session.repo ?? session.folder?.split("/").filter(Boolean).pop() ?? null;
  return { place, branch: session.ref };
}

/** The number of sessions that need the person, for the icon's badge. */
export function needingYou(sessions: Session[]): number {
  return sessions.filter((s) => s.attention === "needs_you").length;
}

/** A session's tooltip: its label in full, and beside it the stage and the
 *  name Pinrail gave it, when the label is another name. */
export function sessionTip(session: Session): string {
  return [sessionLabel(session), stageBeside(session), generatedBeside(session)].filter(Boolean).join(" · ");
}
