import { createContext, useContext, useEffect } from "react";

/** Asks Settings › Hosts to read the hosts every `ms`, until the function
 *  it gives back is called. The section reads them as often as the most
 *  pressing request asks. */
export const HostsPolling = createContext<(ms: number) => () => void>(() => () => {});

/** Has Settings › Hosts read the hosts every `ms` while `ms` is set. */
export function useHostsEvery(ms: number | null) {
  const hurry = useContext(HostsPolling);
  useEffect(() => (ms === null ? undefined : hurry(ms)), [hurry, ms]);
}
