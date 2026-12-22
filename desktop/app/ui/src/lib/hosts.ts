// The servers sessions run on, for the screens that name a session's host:
// one list for the whole window, loaded while a screen uses it, and
// refreshed every few seconds so that a header shows the connection as it
// changes.

import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { runtime, type Host } from "../api/runtime";
import { stateLine } from "../components/settings/hosts/format";

/** How often the list is refreshed while a screen uses it. */
const REFRESH_MS = 3000;

/** null until the list first loads */
let hosts: ReadonlyMap<string, Host> | null = null;
const listeners = new Set<() => void>();
let users = 0;
let timer: ReturnType<typeof setInterval> | null = null;

function load() {
  runtime.hosts().then(
    (list) => {
      hosts = new Map(list.map((h) => [h.id, h]));
      listeners.forEach((l) => l());
    },
    () => {},
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The hosts by id, loaded and kept current while `used` holds, as while
 *  a session on a server is shown; null until they first load. */
export function useHosts(used = true): ReadonlyMap<string, Host> | null {
  useEffect(() => {
    if (!used) return;
    users += 1;
    if (users === 1) {
      load();
      timer = setInterval(load, REFRESH_MS);
    }
    return () => {
      users -= 1;
      if (users === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, [used]);
  return useSyncExternalStore(subscribe, () => hosts);
}

/** The server a session runs on, whose paths are not this computer's; null
 *  for a session on this computer. */
export const PathHost = createContext<string | null>(null);

/** Whether the paths shown here are on a server rather than this computer. */
export const usePathsElsewhere = () => useContext(PathHost) !== null;

/** The state of the connection to a session's server, in words, while it
 *  is not connected; null once it is. */
export function connectionLine(host: Host | undefined): string | null {
  if (!host) return "The server of this session was removed from Settings › Hosts.";
  return stateLine(host);
}

/** The server whose page Settings › Hosts opens with, once. */
let requested: string | null = null;

/** Opens Settings › Hosts at the page of the server `id`. */
export function openHostPage(id: string) {
  requested = id;
  window.dispatchEvent(new CustomEvent("pinrail:settings", { detail: "hosts" }));
}

/** The server whose page was asked for, if one was, which Settings ›
 *  Hosts opens with. */
export function takeRequestedHost(): string | null {
  const id = requested;
  requested = null;
  return id;
}
