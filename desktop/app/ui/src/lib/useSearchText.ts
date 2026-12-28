// The text in a list page's search field, which the page also keeps in the
// address as ?q=.

import { useEffect, useState } from "react";
import { useLocation, useNavigationType } from "react-router";

/** The search field's text and its setter. Typing replaces the address and
 *  leaves the field alone. A link or the back button, which can change the
 *  query while the page stays open, sets the field to the new query. */
export function useSearchText(query: string) {
  const [text, setText] = useState(query);
  const { key } = useLocation();
  const type = useNavigationType();
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address changed under the field
    if (type !== "REPLACE") setText(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the person goes to another address
  }, [key]);
  return [text, setText] as const;
}
