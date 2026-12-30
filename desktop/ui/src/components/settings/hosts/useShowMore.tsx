import { useState } from "react";

/** How many rows show before Show more. */
const SHOWN = 5;

/** The first of `rows`, or all of them on request, and the button that
 *  shows the others; no button when they are few. */
export function useShowMore<T>(rows: T[]) {
  const [all, setAll] = useState(false);
  // a button for one more row would take the place of that row
  const long = rows.length > SHOWN + 1;
  return {
    shown: long && !all ? rows.slice(0, SHOWN) : rows,
    more: long ? (
      <button type="button" className="host-link host-run-more" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? "Show fewer" : `Show ${rows.length - SHOWN} more`}
      </button>
    ) : null,
  };
}
