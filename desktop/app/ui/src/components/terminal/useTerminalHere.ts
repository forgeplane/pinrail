// Open terminal here: a terminal in a session's folder, or why its server
// cannot open one now. Null for a session whose folder is not known.

import type { Session } from "../../api/types";
import { connectionLine, useHosts } from "../../lib/hosts";
import { openTerminal } from "../../lib/shells";

export function useTerminalHere(session: Pick<Session, "folder" | "host" | "repo"> | null) {
  const host = session?.host ?? null;
  const hosts = useHosts(!!host);
  if (!session?.folder) return null;
  const { folder, repo } = session;
  const disabled = !host ? null : hosts ? connectionLine(hosts.get(host)) : "Checking the connection to the server…";
  return { disabled: disabled ?? undefined, open: () => openTerminal({ folder, host, repo }) };
}
