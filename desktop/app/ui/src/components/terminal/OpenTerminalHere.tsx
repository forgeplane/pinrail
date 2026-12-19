// Opens a terminal in a session's folder, on its server when it ran on one,
// from the Terminal view of a session whose agent has ended.

import type { Session } from "../../api/types";
import { useTerminalHere } from "./useTerminalHere";

export function OpenTerminalHere({ session }: { session: Pick<Session, "folder" | "host" | "repo"> | null }) {
  const here = useTerminalHere(session);
  if (!here) return null;
  return (
    <button
      type="button"
      className="chrome-button"
      disabled={!!here.disabled}
      title={here.disabled}
      onClick={here.open}
    >
      Open terminal here
    </button>
  );
}
