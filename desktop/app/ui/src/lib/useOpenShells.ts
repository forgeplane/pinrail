// The terminals open on every connected host, for Settings › Hosts.

import { useCallback, useEffect, useState } from "react";
import { runtime, type Shell } from "../api/runtime";

/** How often the list is read again while it shows: the core reports a
 *  terminal that opens or closes, but not what runs in one. */
const REFRESH_MS = 3_000;

/** The open terminals while `open`, null until they are first read, and
 *  what reads them again. */
export function useOpenShells(open: boolean) {
  const [shells, setShells] = useState<Shell[] | null>(null);
  const load = useCallback(async () => {
    const list = await runtime.shells();
    setShells(list);
    return list;
  }, []);
  useEffect(() => {
    if (!open) return;
    // a read that fails leaves the list as it was, until the next
    const read = () => void load().catch(() => {});
    read();
    const timer = setInterval(read, REFRESH_MS);
    return () => clearInterval(timer);
  }, [open, load]);
  return { shells, reload: load };
}
