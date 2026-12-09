// A session's names and its thread, which @pinrail/client gives the app
// and the browser extension's side panel alike, and how the app leads
// from a review back to its session.

export {
  delegations,
  generatedBeside,
  sessionLabel,
  stageBeside,
  entryKey,
  newestRounds,
  stageReviews,
  stages,
  timeline,
  waitsOnAgent,
  type Delegation,
  type Round,
  type ThreadEntry as Entry,
  type ThreadStage as Stage,
} from "@pinrail/client";

/** The router state of a review opened from a session: its breadcrumb
 *  names the session, and its decision leads back to the session. */
export type FromSession = { from: "session"; session: { agent: string; id: string; title: string | null } };

export const fromSession = (s: {
  agent: string;
  id: string;
  title?: string | null;
  name?: string | null;
  generated_name?: string | null;
}): FromSession => ({
  from: "session",
  session: { agent: s.agent, id: s.id, title: s.title ?? s.name ?? s.generated_name ?? null },
});
