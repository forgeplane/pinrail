// Starting an agent from the side panel: the agent and the folder it works
// in, each chosen from a menu, and its first task in a box like the message
// box. The new session opens once it starts.

import { AgentIcon } from "@pinrail/agent-icons";
import { errorMessage, runtime, type RecentFolder, type StartableAgent } from "@pinrail/client";
import { ArrowLeft, ArrowUp, Check, ChevronDown, Folder, FolderGit2, GitBranch, Search, Share2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { SessionRef } from "../shared/originMemory";
import { sendShare } from "../shared/share";
import { allowSharing } from "./allowSharing";
import { useActiveTab } from "./useTab";

/** The last part of a folder's path, which names it. */
const folderName = (folder: string) => folder.split("/").filter(Boolean).pop() ?? folder;

/** Closes a menu on Escape and on a click outside `around`. */
function useDismiss(open: boolean, around: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!around.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, around, close]);
}

/** A button that opens a menu under it. */
function Picker({
  label,
  open,
  setOpen,
  button,
  children,
}: {
  label: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  button: ReactNode;
  children: ReactNode;
}) {
  const around = useRef<HTMLDivElement>(null);
  useDismiss(open, around, () => setOpen(false));
  return (
    <div className="picker-wrap" ref={around}>
      <button
        type="button"
        className="picker"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {button}
        <ChevronDown size={13} aria-hidden />
      </button>
      {open ? children : null}
    </div>
  );
}

export function NewSession({ onStarted, onCancel }: { onStarted: (s: SessionRef) => void; onCancel: () => void }) {
  const [agents, setAgents] = useState<StartableAgent[]>([]);
  const [folders, setFolders] = useState<RecentFolder[]>([]);
  const [agent, setAgent] = useState("");
  const [folder, setFolder] = useState("");
  const [task, setTask] = useState("");
  const [menu, setMenu] = useState<"agent" | "folder" | null>(null);
  const [query, setQuery] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tab = useActiveTab();
  const [shareTab, setShareTab] = useState(true);
  const site = tab?.origin ? tab.origin.replace(/^https?:\/\//, "") : null;

  useEffect(() => {
    void runtime.startable().then((list) => {
      setAgents(list);
      const installed = list.filter((a) => a.installed);
      setAgent((installed.find((a) => a.preferred) ?? installed[0])?.id ?? "");
    });
    void runtime.recentFolders().then((list) => {
      const existing = list.filter((f) => f.exists);
      setFolders(existing);
      setFolder((f) => f || existing[0]?.folder || "");
    });
  }, []);

  const chosen = agents.find((a) => a.id === agent);
  const recent = folders.find((f) => f.folder === folder);
  const matching = folders.filter((f) =>
    `${f.folder} ${f.repo ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const ready = Boolean(agent && folder.trim()) && !starting;

  const start = async () => {
    if (!ready) return;
    const sharing = shareTab && tab?.origin ? tab : null;
    setError(null);
    if (sharing?.origin) {
      // asked first, while the click still counts
      const refused = await allowSharing(sharing.origin);
      if (refused) return setError(refused);
    }
    setStarting(true);
    const title = sharing ? ((await chrome.tabs.get(sharing.id).catch(() => undefined))?.title ?? "") : "";
    try {
      const { session } = await runtime.start({
        agent,
        folder: folder.trim(),
        task: task.trim() || undefined,
        browser_tab: sharing ? { tab: sharing.id, url: sharing.url, title } : undefined,
        cols: 100,
        rows: 30,
        local_id: crypto.randomUUID(),
      });
      if (sharing) {
        const name = task.trim().split("\n")[0].slice(0, 60) || folderName(folder);
        await sendShare({
          type: "share-tab",
          tabId: sharing.id,
          with: { agent: session.agent, id: session.id, name },
          reload: false,
        });
      }
      onStarted({ agent: session.agent, id: session.id });
    } catch (e: unknown) {
      setStarting(false);
      setError(errorMessage(e, "The agent could not be started."));
    }
  };

  const chooseFolder = (path: string) => {
    setFolder(path);
    setQuery("");
    setMenu(null);
  };

  return (
    <div className="new-session">
      <div className="session-head">
        <button type="button" className="icon-button" onClick={onCancel} aria-label="All sessions" title="All sessions">
          <ArrowLeft size={15} />
        </button>
        <h2 className="new-session-title">New session</h2>
      </div>
      <form
        className="new-session-form"
        aria-label="New session"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <h3 className="new-session-question">
          What should <em>{chosen?.name ?? "the agent"}</em> work on
          {folder ? (
            <>
              {" "}
              in <em>{folderName(folder)}</em>
            </>
          ) : null}
          ?
        </h3>
        <div className="new-session-pickers">
          <Picker
            label="Agent"
            open={menu === "agent"}
            setOpen={(open) => setMenu(open ? "agent" : null)}
            button={
              <>
                {chosen ? <AgentIcon requestedBy={chosen.id} size={15} /> : null}
                <span className="picker-text">{chosen?.name ?? "Choose an agent"}</span>
              </>
            }
          >
            <ul className="picker-menu" role="listbox" aria-label="Agents">
              {agents.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={a.id === agent}
                    className="picker-item"
                    disabled={!a.installed}
                    onClick={() => {
                      setAgent(a.id);
                      setMenu(null);
                    }}
                  >
                    <AgentIcon requestedBy={a.id} size={15} />
                    <span className="picker-item-name">{a.name}</span>
                    <span className="picker-hint">{a.installed ? (a.version ?? "") : "Not installed"}</span>
                    <span className="picker-tick">{a.id === agent ? <Check size={13} aria-hidden /> : null}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Picker>
          <Picker
            label="Folder"
            open={menu === "folder"}
            setOpen={(open) => setMenu(open ? "folder" : null)}
            button={
              <>
                {recent?.repo ? <FolderGit2 size={14} aria-hidden /> : <Folder size={14} aria-hidden />}
                <span className="picker-text">{folder ? folderName(folder) : "Choose a folder"}</span>
                {recent?.repo ? <span className="picker-detail">{recent.repo}</span> : null}
              </>
            }
          >
            <div className="picker-menu is-folders">
              <label className="picker-filter">
                <Search size={13} aria-hidden />
                <input
                  autoFocus
                  aria-label="Filter the folders, or type a path"
                  placeholder="Filter, or type a path"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    const typed = query.trim();
                    if (typed.startsWith("/") || typed.startsWith("~")) chooseFolder(typed);
                    else if (matching[0]) chooseFolder(matching[0].folder);
                  }}
                />
              </label>
              <ul role="listbox" aria-label="Recent folders">
                {matching.map((f) => (
                  <li key={f.folder}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={f.folder === folder}
                      className="picker-item is-folder"
                      onClick={() => chooseFolder(f.folder)}
                    >
                      {f.repo ? <FolderGit2 size={14} aria-hidden /> : <Folder size={14} aria-hidden />}
                      <span className="picker-folder">
                        <span className="picker-folder-first">
                          <span className="picker-item-name">{folderName(f.folder)}</span>
                          {f.repo ? <span className="picker-detail">{f.repo}</span> : null}
                        </span>
                        <span className="picker-path">{f.folder}</span>
                      </span>
                      {f.branch && f.branch !== "main" && f.branch !== "master" ? (
                        <span className="picker-hint">
                          <GitBranch size={10} aria-hidden />
                          {f.branch}
                        </span>
                      ) : null}
                      <span className="picker-tick">
                        {f.folder === folder ? <Check size={13} aria-hidden /> : null}
                      </span>
                    </button>
                  </li>
                ))}
                {matching.length === 0 ? (
                  <li className="picker-none">
                    {query.trim() ? "Press Enter to use this path." : "No folder was used lately."}
                  </li>
                ) : null}
              </ul>
            </div>
          </Picker>
        </div>
        <div className="new-session-box">
          <textarea
            aria-label="Task"
            rows={3}
            placeholder="Describe the task, or leave it empty to start without one"
            value={task}
            onChange={(event) => setTask(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void start();
              }
            }}
          />
          <div className="new-session-foot">
            {site ? (
              <button
                type="button"
                className="new-session-share"
                aria-pressed={shareTab}
                title={
                  shareTab
                    ? `The agent can read ${site} in this tab. Click to start without sharing it.`
                    : `Click to share ${site} in this tab with the agent.`
                }
                onClick={() => setShareTab(!shareTab)}
              >
                <Share2 size={12} aria-hidden />
                <span>Share {site}</span>
              </button>
            ) : null}
            <span className="new-session-keys">Enter to start</span>
            <button
              type="submit"
              className="compose-icon compose-send"
              aria-label="Start"
              title="Start"
              disabled={!ready}
            >
              <ArrowUp size={15} strokeWidth={2.5} aria-hidden />
            </button>
          </div>
        </div>
        {starting ? <p className="muted new-session-note">Starting {chosen?.name ?? "the agent"}…</p> : null}
        {error ? (
          <p className="error new-session-note" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}
