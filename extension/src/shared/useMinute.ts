// The time now, for a page that says how long ago something happened.

import { useEffect, useState } from "react";

/** The time now, a minute at a time, so that "2 min ago" keeps up. */
export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
