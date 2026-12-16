// The server a session runs on, in its header: its name with where it
// works, and the state of the connection to it while it is not connected.

import { Server } from "lucide-react";
import { connectionLine, useHosts } from "../../lib/hosts";

/** The server's name, as the header's meta line shows it. */
export function SessionHostName({ host }: { host: string }) {
  const hosts = useHosts();
  const name = hosts?.get(host)?.name;
  if (!hosts) return null;
  return (
    <span className="thread-meta-host" title={name ? `Runs on the server ${name}` : undefined}>
      <Server size={11} aria-hidden /> {name ?? "a removed server"}
    </span>
  );
}

/** The state of the connection to the server, while it is not connected. */
export function SessionHostState({ host }: { host: string }) {
  const hosts = useHosts();
  if (!hosts) return null;
  const line = connectionLine(hosts.get(host));
  return line ? (
    <span className="host-state-chip" role="status" data-testid="host-state">
      {line}
    </span>
  ) : null;
}
