// The dialog that moves a chat to a repository, from the session's menu. It
// starts with the repository the agent works in, when Pinrail knows it.

import { ChevronDown, FolderGit2 } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { api, errorMessage, inTauri } from "../api/client";
import { runtime, type RecentFolder } from "../api/runtime";
import type { Session } from "../api/types";
import { agentOf } from "@pinrail/agent-icons";
import { useToast } from "../state/toasts";
import { Dialog } from "./Dialog";
import { FolderField } from "./FolderField";
import { baseName } from "./NewSession";

export function MoveChatDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const toast = useToast();
  const titleId = useId();
  const name = agentOf(session.agent)?.label ?? session.agent;
  const suggested = session.chat_repo ?? null;
  const { host } = session;
  const [folder, setFolder] = useState(suggested?.folder ?? "");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folders, setFolders] = useState<RecentFolder[]>([]);
  useEffect(() => {
    let current = true;
    runtime.recentFolders(host ?? undefined).then(
      (found) => current && setFolders(found.filter((f) => f.repo)),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [host]);
  // the host's home folder and system, which a typed path needs
  const [server, setServer] = useState({ home: "", windows: false });
  useEffect(() => {
    if (!host) return;
    let current = true;
    runtime.hostFolders(host, "~").then(
      ({ path }) => current && setServer({ home: path, windows: /^[A-Za-z]:|^\\\\/.test(path) }),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [host]);
  const browse = useCallback((path: string) => runtime.hostFolders(host!, path), [host]);

  const isSuggested = !!suggested && folder === suggested.folder;
  const known = isSuggested
    ? { repo: suggested.repo, branch: suggested.ref }
    : folders.find((f) => f.folder === folder);
  const choose = (picked: string) => {
    setFolder(picked);
    setError(null);
    setOpen(false);
  };
  const chooseInDialog = async () => {
    const { open: pick } = await import("@tauri-apps/plugin-dialog");
    const picked = await pick({ directory: true, multiple: false, title: "Choose a repository" });
    if (typeof picked === "string") choose(picked);
  };
  const move = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.moveChat(session.agent, session.id, folder);
      toast(`Moved to ${known?.repo ?? baseName(folder)}`);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Dialog labelledBy={titleId} className="project-dialog move-chat-dialog" onClose={onClose}>
      <div className="dialog-head">
        <h2 id={titleId}>Move to a repository</h2>
      </div>
      <p className="dim">
        The session leaves <b>Chats</b> and belongs to the repository from now on. If {name} is running, it keeps
        running. It starts in this folder the next time you resume it.
      </p>
      <div className="new-session-folder">
        <button
          type="button"
          className="move-chat-pick"
          aria-label={`Repository: ${known?.repo ?? (folder || "none")}`}
          aria-expanded={open}
          aria-controls="move-chat-folders"
          onClick={() => setOpen(!open)}
        >
          <FolderGit2 size={15} aria-hidden />
          <span>
            {known?.repo ?? (folder ? baseName(folder) : "Choose a repository")}
            {folder ? (
              <small>
                {[folder, known?.branch, isSuggested ? `${name} works here` : null].filter(Boolean).join(" · ")}
              </small>
            ) : null}
          </span>
          <ChevronDown size={14} aria-hidden />
        </button>
        {open ? (
          <FolderField
            id="move-chat-folders"
            folder={folder}
            folders={folders}
            browse={host ? browse : undefined}
            home={server.home}
            windows={server.windows}
            onClose={() => setOpen(false)}
            onChoose={choose}
            onDialog={inTauri() && !host ? () => void chooseInDialog() : undefined}
          />
        ) : null}
      </div>
      {error ? (
        <p className="notice notice-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="dialog-actions">
        <button type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="chrome-button button-primary"
          disabled={!folder || busy}
          onClick={() => void move()}
        >
          Move
        </button>
      </div>
    </Dialog>
  );
}
