// Over a chat's thread, once its agent works in a repository: offers to move
// the chat there. It asks once; the session's menu moves it later.

import { FolderGit2 } from "lucide-react";
import { api, errorMessage } from "../api/client";
import type { Session } from "../api/types";
import { agentOf } from "@pinrail/agent-icons";
import { useBusy } from "../lib/useBusy";
import { useToast } from "../state/toasts";

export function ChatRepoNotice({ session }: { session: Session }) {
  const toast = useToast();
  const { isBusy, run } = useBusy();
  const found = session.chat ? session.chat_repo : null;
  if (!found || found.kept) return null;
  const answer = (folder: string | null) =>
    run("move", async () => {
      try {
        await api.moveChat(session.agent, session.id, folder);
        if (folder) toast(`Moved to ${found.repo}`);
      } catch (e) {
        toast(errorMessage(e), "danger");
      }
    });
  return (
    <div className="chat-repo-notice" role="region" aria-label="Move this chat to a repository">
      <FolderGit2 size={15} aria-hidden />
      <p>
        {agentOf(session.agent)?.label ?? session.agent} now works in <b title={found.folder}>{found.repo}</b>. Move
        this chat there?
      </p>
      <button type="button" className="chrome-button" disabled={isBusy("move")} onClick={() => void answer(null)}>
        Keep as a chat
      </button>
      <button
        type="button"
        className="chrome-button button-primary"
        disabled={isBusy("move")}
        onClick={() => void answer(found.folder)}
      >
        Move
      </button>
    </div>
  );
}
