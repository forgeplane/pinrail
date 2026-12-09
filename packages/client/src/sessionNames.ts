// How a session is named and described where it is listed, the same in
// the app and the browser extension's side panel.

type Named = { agent: string; name?: string | null; generated_name?: string | null; title?: string | null };

/** What names a session where it is listed: the name the person gave it,
 *  else the stage it is on, else the name Pinrail gave it, else its agent. */
export const sessionLabel = (s: Named) => s.name ?? s.title ?? s.generated_name ?? s.agent;

/** The name Pinrail gave a session, when its label is something else, so
 *  that the name still shows beside it. */
export const generatedBeside = (s: Named) =>
  s.generated_name && s.generated_name !== sessionLabel(s) ? s.generated_name : null;

/** The stage a session is on, when its label is another name, so that the
 *  stage still shows beside it. */
export const stageBeside = (s: { name?: string | null; title?: string | null }) => (s.name && s.title ? s.title : null);

/** How many questions and reviews of a session wait for the person. */
export const waitingOn = (s: { waiting: { questions: number; reviews: number } }) =>
  s.waiting.questions + s.waiting.reviews;

/** "3m", "2h", "5d": how long ago, in one unit. */
export function age(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const seconds = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
