// How the app names a session, and its thread, which @pinrail/client
// builds for the app and the browser extension's side panel alike.

export {
  delegations,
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

/** What names a session where it is listed: the name the person gave it,
 *  else the stage it is on, else the name Pinrail gave it, else its agent. */
export const sessionLabel = (s: {
  agent: string;
  name?: string | null;
  generated_name?: string | null;
  title?: string | null;
}) => s.name ?? s.title ?? s.generated_name ?? s.agent;

/** The name Pinrail gave a session, when its label is something else, so
 *  that the name still shows beside it. */
export const generatedBeside = (s: {
  agent: string;
  name?: string | null;
  generated_name?: string | null;
  title?: string | null;
}) => (s.generated_name && s.generated_name !== sessionLabel(s) ? s.generated_name : null);

/** The stage a session is on, when its label is another name, so that the
 *  stage still shows beside it. */
export const stageBeside = (s: { name?: string | null; title?: string | null }) => (s.name && s.title ? s.title : null);
