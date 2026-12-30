// Marks a finished session seen once the person has had it in view: shown
// for a second while the window is focused. After Mark as unread, from the
// thread's menu or the sidebar's, the session stays unread until it is
// shown again.

import { useEffect, useState } from "react";
import { api } from "../../api/client";
import type { Session } from "../../api/types";

/** How long a finished session is in view before it counts as seen. */
const SEEN_AFTER_MS = 1_000;

// the sessions marked unread, held so until they are shown again
const heldUnread = new Set<string>();

/** Marks a session unread. A thread that shows it leaves it unread until
 *  it is shown again. */
export function markUnread(session: { agent: string; id: string }) {
  heldUnread.add(`${session.agent}/${session.id}`);
  void api.setSeen(session.agent, session.id, false).catch(() => {});
}

/** Whether the window is focused and shown, kept up to date. */
function useWindowInView(): boolean {
  const inView = () => document.hasFocus() && document.visibilityState === "visible";
  const [shown, setShown] = useState(inView);
  useEffect(() => {
    const update = () => setShown(inView());
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return shown;
}

/** Marks `session` seen while it is finished and in view, unless it was
 *  marked unread since it was shown. */
export function useMarkSeen(session: Session | null) {
  const inView = useWindowInView();
  const key = session ? `${session.agent}/${session.id}` : null;
  // showing a session ends its hold
  useEffect(() => {
    if (key) heldUnread.delete(key);
  }, [key]);
  const finished = session?.attention === "finished";
  useEffect(() => {
    if (!session || !finished || !inView || heldUnread.has(`${session.agent}/${session.id}`)) return;
    const timer = window.setTimeout(() => {
      void api.setSeen(session.agent, session.id, true).catch(() => {});
    }, SEEN_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [session, finished, inView]);
}
