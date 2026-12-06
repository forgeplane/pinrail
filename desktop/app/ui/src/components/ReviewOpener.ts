// Opens a review named in what an agent or a person wrote: where the page
// shows one, such as beside a session's thread, or where the inbox opens
// reviews.

import { createContext, useCallback, useContext } from "react";
import { useNavigate } from "react-router";
import { reviewPath } from "../lib/url";
import { useSettings } from "../state/settings";

/** Opens a review where the page shows one, such as beside a session's thread. */
export const ReviewOpener = createContext<((id: string) => void) | null>(null);

/** Opens a review: where the page provides, or as the inbox opens one. */
export function useOpenReview() {
  const opener = useContext(ReviewOpener);
  const navigate = useNavigate();
  const { settings } = useSettings();
  const openIn = settings.inbox.open_in;
  return useCallback(
    (id: string) => (opener ? opener(id) : navigate(reviewPath(id, openIn))),
    [opener, navigate, openIn],
  );
}
