// Starting an agent from the side panel: the host it runs on, when there are
// remote ones, the agent and the folder it works in, each chosen from a
// menu, and its first task in the message box, where picks show as pills. The new session opens once it starts. A task with
// picks or recordings goes to the agent as its first message, with them,
// since they are saved with the session.

import { AgentIcon, HostIcon } from "@pinrail/agent-icons";
import {
  defaultAgent,
  errorMessage,
  LOCAL,
  mustConnect,
  onServer,
  runtime,
  type HostAgent,
  type RecentFolder,
  type StartableAgent,
  type StartableHost,
} from "@pinrail/client";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Folder,
  FolderGit2,
  GitBranch,
  MessageSquareText,
  Search,
  Share2,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { PICK_NUMBER_FROM } from "../shared/messages";
import type { SessionRef } from "../shared/originMemory";
import { browserAlone } from "../shared/pairing";
import {
  DEFAULT_SHARE_LEVEL,
  rememberSiteLevel,
  shareLevels,
  sendShare,
  siteLevel,
  type ShareLevel,
} from "../shared/share";
import { allowSharing } from "./allowSharing";
import { batchStore, useBatch } from "./batch";
import { Composer, type ComposerHandle } from "./Composer";
import { ProductionWarning } from "./ProductionWarning";
import { dropDrafts, useDrafts } from "./Record";
import { sendComposed } from "./sendComposed";
import { useActiveTab } from "./useTab";

/** The last part of a folder's path, which names it. */
const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;

/** Whether `typed` is a path rather than words to filter by, on any system. */
const isPath = (typed: string) => /^(?:~|[A-Za-z]:[\\/]|[\\/])/.test(typed);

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

/** How the new session shares the tab's site, or not at all. */
type ShareChoice = ShareLevel | "none";

/** The share menu's words beside the site, for each choice. */
const SHARE_WORDS: Record<ShareChoice, string> = {
  none: "Not shared",
  read: "Read only",
  actions: "With actions",
  full: "Full debugging",
};

/**
 * The menu under the task that chooses how the new session shares the
 * tab's site: not at all, read only, with actions or for full debugging.
 */
function SharePicker({
  site,
  choice,
  onChoose,
}: {
  site: string;
  choice: ShareChoice;
  onChoose: (choice: ShareChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const around = useRef<HTMLDivElement>(null);
  useDismiss(open, around, () => setOpen(false));
  const options: { choice: ShareChoice; label: string; detail: string }[] = [
    ...shareLevels().map((option) => ({ choice: option.level as ShareChoice, ...option })),
    { choice: "none", label: "Don't share", detail: `Start the session without sharing ${site}.` },
  ];
  return (
    <div className="new-session-share-wrap" ref={around}>
      <button
        type="button"
        className="new-session-share"
        aria-label={`How to share ${site}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-shared={choice !== "none"}
        onClick={() => setOpen(!open)}
      >
        <Share2 size={12} aria-hidden />
        <span className="new-session-share-site">{site}</span>
        <span className="new-session-share-how">{SHARE_WORDS[choice]}</span>
        <ChevronDown size={12} aria-hidden />
      </button>
      {open ? (
        <ul className="picker-menu new-session-share-menu" role="listbox" aria-label={`How to share ${site}`}>
          {options.map((option) => (
            <li key={option.choice}>
              <button
                type="button"
                role="option"
                aria-selected={option.choice === choice}
                className="picker-item new-session-share-item"
                onClick={() => {
                  onChoose(option.choice);
                  setOpen(false);
                }}
              >
                <span className="new-session-share-text">
                  <span className="picker-item-name">{option.label}</span>
                  <span className="new-session-share-detail">{option.detail}</span>
                </span>
                <span className="picker-tick">{option.choice === choice ? <Check size={13} aria-hidden /> : null}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function NewSession({ onStarted, onCancel }: { onStarted: (s: SessionRef) => void; onCancel: () => void }) {
  const [localAgents, setAgents] = useState<StartableAgent[]>([]);
  const [hosts, setHosts] = useState<StartableHost[]>([]);
  const [host, setHost] = useState(LOCAL);
  // the agents the chosen remote host has, once it has answered
  const [hostAgents, setHostAgents] = useState<HostAgent[] | null>(null);
  // what is being read from the chosen remote host
  const [reading, setReading] = useState(false);
  const [folders, setFolders] = useState<RecentFolder[]>([]);
  const [agent, setAgent] = useState("");
  const [folder, setFolder] = useState("");
  // no folder: a chat
  const [chat, setChat] = useState(false);
  const [task, setTask] = useState("");
  const [menu, setMenu] = useState<"host" | "agent" | "folder" | null>(null);
  const [query, setQuery] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; action?: { label: string; run: () => void } } | null>(null);
  const composer = useRef<ComposerHandle>(null);
  const batch = useBatch();
  const drafts = useDrafts();
  const tab = useActiveTab();
  const [share, setShare] = useState<ShareChoice>(DEFAULT_SHARE_LEVEL);
  const site = tab?.origin ? tab.origin.replace(/^https?:\/\//, "") : null;

  // the site shares as it did last time, or with actions
  const origin = tab?.origin;
  useEffect(() => {
    if (!origin) return;
    let gone = false;
    void siteLevel(origin).then((level) => !gone && setShare(level ?? DEFAULT_SHARE_LEVEL));
    return () => {
      gone = true;
    };
  }, [origin]);

  // a new session's picks number from 1
  useEffect(() => {
    void chrome.storage.session.set({ [PICK_NUMBER_FROM]: 1 });
  }, []);

  const loadHosts = () =>
    void runtime.startableHosts().then(setHosts, () => {
      // without the list, sessions start on this computer
    });

  useEffect(() => {
    void runtime.startable().then((list) => {
      setAgents(list);
      setAgent((chosen) => chosen || (defaultAgent(list)?.id ?? ""));
    });
    loadHosts();
  }, []);

  const server = host === LOCAL ? undefined : hosts.find((h) => h.id === host);

  // the folders of the chosen host, and the agents of a remote one
  useEffect(() => {
    let current = true;
    const remote = host !== LOCAL;
    const failed = (e: unknown) => {
      if (current) setError(errorMessage(e, "The recent folders could not be loaded."));
      return [] as RecentFolder[];
    };
    const read = async () => {
      const [list, there] = await Promise.all([
        runtime.recentFolders(remote ? host : undefined).catch(failed),
        remote ? runtime.hostAgents(host).catch(() => null) : null,
      ]);
      if (!current) return;
      const existing = list.filter((f) => f.exists);
      setFolders(existing);
      setHostAgents(there);
      // the folder used last, or else a remote host's home folder
      const first =
        existing[0]?.folder ??
        (remote
          ? await runtime.hostFolders(host, "~").then(
              (home) => home.path,
              () => "",
            )
          : "");
      if (!current) return;
      setFolder((typed) => typed || first);
      setReading(false);
    };
    void read();
    return () => {
      current = false;
    };
  }, [host]);

  const chooseHost = (id: string) => {
    setMenu(null);
    if (id === host) return;
    setHost(id);
    // a folder of one host is no folder of another
    setFolder("");
    setFolders([]);
    setHostAgents(null);
    setQuery("");
    setError(null);
    setReading(id !== LOCAL);
  };

  const agents = server
    ? onServer(
        localAgents,
        server.agents.map((id) => ({ id })),
        hostAgents,
      )
    : localAgents;
  // the agent chosen, while the host has it installed, or the host's first
  const picked = agents.find((a) => a.id === agent && a.installed) ?? defaultAgent(agents);
  const chosen = picked ?? (server ? undefined : agents.find((a) => a.id === agent));
  // on a remote host, an agent that Pinrail would never hear from
  const unconnected = Boolean(server && !reading && chosen && mustConnect(chosen));
  const recent = chat ? undefined : folders.find((f) => f.folder === folder);
  // named by its first letters, so that a filter for a folder does not
  // choose it on Enter
  const filter = query.trim().toLowerCase();
  const offersChat = !filter || (filter.length > 1 && "no folder".startsWith(filter));
  const matching = folders.filter((f) => `${f.folder} ${f.repo ?? ""}`.toLowerCase().includes(filter));
  const ready =
    Boolean(chosen?.installed && (chat || folder.trim())) &&
    !starting &&
    (host === LOCAL || Boolean(server?.ready && !reading && !unconnected));

  const start = async () => {
    if (!ready || !chosen) return;
    const sharing = share !== "none" && tab?.origin ? tab : null;
    setError(null);
    if (sharing?.origin) {
      // asked first, while the click still counts
      const refused = await allowSharing(sharing.origin);
      if (refused) return setError(refused);
    }
    setStarting(true);
    const title = sharing ? ((await chrome.tabs.get(sharing.id).catch(() => undefined))?.title ?? "") : "";
    // the text with the picks in it, as their tags
    const message = composer.current?.message() ?? task.trim();
    const attached = batch.length > 0 || message.includes("<pinrail-recording");
    try {
      const { session } = await runtime.start({
        agent: chosen.id,
        ...(chat ? { chat } : { folder: folder.trim() }),
        host: server?.id,
        task: attached ? undefined : message || undefined,
        browser_tab: sharing ? { tab: sharing.id, url: sharing.url, title, browser: browserAlone() } : undefined,
        cols: 100,
        rows: 30,
        local_id: crypto.randomUUID(),
      });
      if (sharing) {
        const name = task.trim().split("\n")[0].slice(0, 60) || (chat ? "Chat" : folderName(folder));
        await sendShare({
          type: "share-tab",
          tabId: sharing.id,
          with: { agent: session.agent, id: session.id, name },
          reload: false,
          actions: share !== "read",
          full: share === "full",
        });
        if (share !== "none") void rememberSiteLevel(sharing.origin!, share);
      }
      const ref = { agent: session.agent, id: session.id };
      // the picks left unsent show in the session's message box, to send again
      if (attached) await sendComposed(ref, message, batch, tab?.origin ? tab.id : undefined).catch(() => {});
      onStarted(ref);
    } catch (e: unknown) {
      setStarting(false);
      setError(errorMessage(e, "The agent could not be started."));
    }
  };

  // a path typed from the home folder of a remote host, as that host has it
  const chooseTyped = async (typed: string) => {
    if (!server || !typed.startsWith("~")) return chooseFolder(typed);
    setError(null);
    try {
      chooseFolder((await runtime.hostFolders(server.id, typed)).path);
    } catch (e: unknown) {
      setMenu(null);
      setError(errorMessage(e, `${typed} could not be opened on ${server.name}.`));
    }
  };

  const chooseChat = () => {
    setChat(true);
    setQuery("");
    setMenu(null);
  };

  const chooseFolder = (path: string) => {
    setChat(false);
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
          {folder && !chat ? (
            <>
              {" "}
              in <em>{folderName(folder)}</em>
            </>
          ) : null}
          ?
        </h3>
        <div className="new-session-pickers">
          {hosts.some((h) => h.kind !== "local") ? (
            <Picker
              label="Host"
              open={menu === "host"}
              setOpen={(open) => {
                setMenu(open ? "host" : null);
                // a host may have connected since
                if (open) loadHosts();
              }}
              button={
                <>
                  <HostIcon host={server ?? hosts.find((h) => h.kind === "local")} size={14} />
                  <span className="picker-text">{server?.name ?? "This computer"}</span>
                </>
              }
            >
              <ul className="picker-menu" role="listbox" aria-label="Hosts">
                {hosts.map((h) => (
                  <li key={h.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={h.id === host}
                      className="picker-item"
                      disabled={!h.ready}
                      onClick={() => chooseHost(h.id)}
                    >
                      <HostIcon host={h} size={14} />
                      <span className="picker-item-name is-host">{h.kind === "local" ? "This computer" : h.name}</span>
                      <span className="picker-hint">{h.ready ? "" : "Not connected"}</span>
                      <span className="picker-tick">{h.id === host ? <Check size={13} aria-hidden /> : null}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Picker>
          ) : null}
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
                    aria-selected={a.id === chosen?.id}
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
                    <span className="picker-tick">{a.id === chosen?.id ? <Check size={13} aria-hidden /> : null}</span>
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
                {chat ? (
                  <MessageSquareText size={14} aria-hidden />
                ) : recent?.repo ? (
                  <FolderGit2 size={14} aria-hidden />
                ) : (
                  <Folder size={14} aria-hidden />
                )}
                <span className="picker-text">
                  {chat ? "No folder" : folder ? folderName(folder) : "Choose a folder"}
                </span>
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
                    if (isPath(typed)) void chooseTyped(typed);
                    else if (offersChat) chooseChat();
                    else if (matching[0]) chooseFolder(matching[0].folder);
                  }}
                />
              </label>
              <ul role="listbox" aria-label="Recent folders">
                {offersChat ? (
                  <li>
                    <button
                      type="button"
                      role="option"
                      aria-selected={chat}
                      className="picker-item is-folder"
                      onClick={chooseChat}
                    >
                      <MessageSquareText size={14} aria-hidden />
                      <span className="picker-folder">
                        <span className="picker-folder-first">
                          <span className="picker-item-name">No folder</span>
                        </span>
                        <span className="picker-path">Start a chat, for a question or a throwaway task</span>
                      </span>
                      <span className="picker-tick">{chat ? <Check size={13} aria-hidden /> : null}</span>
                    </button>
                  </li>
                ) : null}
                {matching.map((f) => (
                  <li key={f.folder}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={!chat && f.folder === folder}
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
                        {!chat && f.folder === folder ? <Check size={13} aria-hidden /> : null}
                      </span>
                    </button>
                  </li>
                ))}
                {matching.length === 0 && !offersChat ? (
                  <li className="picker-none">
                    {reading
                      ? "Reading the folders…"
                      : query.trim()
                        ? "Press Enter to use this path."
                        : "No folder was used lately."}
                  </li>
                ) : null}
              </ul>
            </div>
          </Picker>
        </div>
        <div className="new-session-box">
          <Composer
            ref={composer}
            label="Task"
            placeholder="Describe the task, or leave it empty to start without one"
            picks={batch}
            onRemovePick={(number) => void batchStore.remove(number)}
            recordings={drafts}
            onRemoveRecording={(id) => void dropDrafts([id])}
            onChange={setTask}
            onSubmit={() => void start()}
            canSend={ready}
            onNotice={setNotice}
            sendLabel="Start"
            keys="Enter to start"
            foot={site ? <SharePicker site={site} choice={share} onChoose={setShare} /> : null}
          />
        </div>
        {origin && share !== "none" && share !== "read" ? (
          <ProductionWarning origin={origin} className="notice notice-warning new-session-note" />
        ) : null}
        {notice ? (
          <p className="notice notice-warning new-session-note" role="status">
            <TriangleAlert size={14} />
            <span>{notice.text}</span>
            {notice.action ? (
              <button type="button" className="button" onClick={notice.action.run}>
                {notice.action.label}
              </button>
            ) : null}
          </p>
        ) : null}
        {server && !server.ready ? (
          <p className="notice notice-warning new-session-note" role="status">
            <TriangleAlert size={14} />
            <span>{server.name} is not connected.</span>
          </p>
        ) : null}
        {unconnected ? (
          <p className="notice notice-warning new-session-note" role="status">
            <TriangleAlert size={14} />
            <span>
              Connect {chosen?.name} on {server?.name} first, in Settings › Hosts in the Pinrail app.
            </span>
          </p>
        ) : null}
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
