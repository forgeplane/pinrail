// The New session page: the agent and the folder above a message box, as a
// chat starts. The first message is optional; without one, the agent starts
// with nothing to do. The new session opens in the view a new run opens in.
// An agent that names its session only once it starts, such as Codex, is
// waited for until it does.

import { ArrowUp, ChevronDown, ChevronLeft, ChevronRight, FolderOpen, Lightbulb } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { api, ApiError, inTauri } from "../api/client";
import {
  defaultAgent,
  runtime,
  type Host,
  type HostAgent,
  type HostFolders,
  type RecentFolder,
  type StartableAgent,
} from "../api/runtime";
import { readStored, writeStored } from "../lib/storage";
import { openHostPage } from "../lib/hosts";
import { onWindows, stateLine } from "./settings/hosts/format";
import { useSettings } from "../state/settings";
import { useWorkspace } from "../state/workspace";
import { useLatest } from "../lib/useLatest";
import { composing, hasMod, modalOpen } from "../lib/keys";
import { TIPS, tipParts } from "../lib/tips";
import { useWindowKey } from "../lib/useWindowKey";
import { AgentIcon } from "@pinrail/agent-icons";
import { Tooltip } from "./Tooltip";
import { useItemPicker } from "./ItemPicker";
import { PillField, type TextBox } from "./PillField";
import { useMentionPicker } from "./MentionPicker";
import { withReviewHint } from "../lib/reviewPicker";
import { HostIcon } from "./HostIcon";
import { PopoverMenu, type MenuEntry } from "./PopoverMenu";
import { startRun } from "./session/startRun";
import { sessionPath } from "./Thread";
import { AttachButton } from "./AttachButton";
import { MessageFileChips, useMessageFiles, type FileStore } from "./thread/messageFiles";

/** Where the page is. */
export const NEW_SESSION_PATH = "/sessions/new";

/** What the page opens with, such as a run to start again after an edit. */
export type NewSessionInitial = { folder?: string; agent?: string; task?: string; host?: string };

/** What the person typed and chose on the page, kept while the window is
 *  open until the session starts. */
type Draft = { task?: string; agent?: string; folder?: string; files?: string; host?: string };
const DRAFT_KEY = "pinrail:draft:new-session";

function readDraft(): Draft {
  try {
    return JSON.parse(readStored(DRAFT_KEY, { session: true }) ?? "{}") as Draft;
  } catch {
    return {};
  }
}

function keepDraft(change: Draft) {
  writeStored(DRAFT_KEY, JSON.stringify({ ...readDraft(), ...change }), { session: true });
}

// the last answers, shown at once the next time the page opens
let knownAgents: StartableAgent[] = [];
let knownFolders: RecentFolder[] = [];
let knownHosts: Host[] = [];

/** The id of this computer among the hosts. */
const LOCAL = "local";

/** The agents as a server has them: installed when it or its probe over
 *  SSH found them, and reporting when they are connected there. A server
 *  paired with a code has no probe. */
function onServer(agents: StartableAgent[], server: Host, there: HostAgent[] | null): StartableAgent[] {
  const found = server.link.probe?.agents ?? [];
  return agents.map((agent) => {
    const its = there?.find((a) => a.id === agent.id);
    const state = its?.state;
    return {
      ...agent,
      installed: !!its?.found || found.some((a) => a.id === agent.id),
      version: null,
      preferred: false,
      // an agent Pinrail installs nothing for keeps its null
      reports:
        agent.reports === null || state === undefined
          ? (agent.reports ?? null)
          : state === "theirs"
            ? null
            : state !== "absent",
    };
  });
}

/** Where the files attached in the box are kept until the session starts. */
const FILES_KEY = "pinrail:draft:files:new-session";

/** The id of the draft the attached files are saved under, kept with the
 *  draft so that the files kept through a visit to another page are still
 *  its own. */
function draftFiles(): string {
  const kept = readDraft().files;
  if (kept) return kept;
  const id = crypto.randomUUID();
  keepDraft({ files: id });
  return id;
}

/** What the person reads when a start is refused. */
export function refusal(error: unknown, agent: StartableAgent | undefined): string {
  if (!(error instanceof ApiError)) return "Pinrail could not be reached.";
  const name = agent?.name ?? "The agent";
  switch (error.kind) {
    case "agent_not_found":
      return `${name} is not installed on this computer.`;
    case "folder_missing":
      return "The folder no longer exists.";
    case "host_offline":
      return "The terminal host is not running. Pinrail is starting it again.";
    default:
      return error.violations[0]?.message ?? error.message;
  }
}

/** A folder's last part, which names it on its picker. */
export const baseName = (folder: string) =>
  folder
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || folder;

export function NewSession() {
  const navigate = useNavigate();
  const initial = ((useLocation().state as { start?: NewSessionInitial } | null)?.start ?? {}) as NewSessionInitial;
  const [localAgents, setAgents] = useState(knownAgents);
  // the selected workspace's folders, and those of no repository it does not hold
  const { shows } = useWorkspace();
  const [allFolders, setFolders] = useState(knownFolders);
  // the host the session starts on: this computer or a server
  const [hosts, setHosts] = useState(knownHosts);
  const [host, setHost] = useState(() => initial.host ?? readDraft().host ?? LOCAL);
  const servers = hosts.filter((h) => h.kind !== "local");
  const thisComputer = hosts.find((h) => h.kind === "local") ?? { kind: "local" as const };
  const server = useMemo(
    () => (host === LOCAL ? null : (hosts.find((h) => h.id === host && h.kind !== "local") ?? null)),
    [host, hosts],
  );
  const remote = host !== LOCAL;
  const serverReady = server?.link.connection?.state === "ready";
  // what the chosen server has: its recent folders, its agents' connections
  // and its home folder
  const [serverFolders, setServerFolders] = useState<RecentFolder[] | null>(null);
  const [serverAgents, setServerAgents] = useState<HostAgent[] | null>(null);
  const [serverHome, setServerHome] = useState("");
  const agents = useMemo(
    () => (server ? onServer(localAgents, server, serverAgents) : localAgents),
    [localAgents, server, serverAgents],
  );
  const folders = useMemo(
    () => (remote ? (serverFolders ?? []) : allFolders).filter((f) => shows(f.repo)),
    [remote, serverFolders, allFolders, shows],
  );
  const showsNow = useLatest(shows);
  const remoteNow = useLatest(host !== LOCAL);
  // what was typed and chosen here stays, through a visit to another page,
  // until the session starts
  const [draft] = useState(readDraft);
  const [folder, setFolder] = useState(
    () => initial.folder ?? draft.folder ?? knownFolders.find((f) => f.exists && shows(f.repo))?.folder ?? "",
  );
  const [agent, setAgent] = useState<string | null>(
    () => initial.agent ?? draft.agent ?? defaultAgent(knownAgents)?.id ?? null,
  );
  const [task, setTypedTask] = useState(initial.task ?? draft.task ?? "");
  const setTask = (next: string) => {
    setTypedTask(next);
    keepDraft({ task: next });
  };
  // the arguments the person gave each agent for every start
  const { settings } = useSettings();
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [agentMenu, setAgentMenu] = useState<HTMLElement | null>(null);
  const [hostMenu, setHostMenu] = useState<HTMLElement | null>(null);
  // a tip picked when the page opens, and the next one on request
  const [tip, setTip] = useState(() => Math.floor(Math.random() * TIPS.length));
  const [folderOpen, setFolderOpen] = useState(false);
  const message = useRef<TextBox>(null);
  const localId = useRef(crypto.randomUUID());
  // the files attached to the first message, saved before the session exists
  const [filesDraft, setFilesDraft] = useState(draftFiles);
  const store: FileStore = { key: FILES_KEY, save: (file) => api.stageFile(filesDraft, file) };
  const attached = useMessageFiles(store, setError);

  // the last known lists show at once; fresh ones replace them
  useEffect(() => {
    let current = true;
    const show = (found: StartableAgent[]) => {
      knownAgents = found;
      if (!current) return;
      setAgents(found);
      setAgent((chosen) => {
        if (chosen && found.some((a) => a.id === chosen && a.installed)) return chosen;
        return defaultAgent(found)?.id ?? null;
      });
    };
    // the kept list at once, then one looked for afresh: an agent
    // installed since shows without leaving the page
    runtime.startable().then(
      (found) => {
        show(found);
        runtime.startable(true).then(show, () => {});
      },
      (e: unknown) => current && setError(refusal(e, undefined)),
    );
    runtime.recentFolders().then(
      (found) => {
        knownFolders = found;
        if (!current) return;
        setFolders(found);
        if (!remoteNow.current) {
          setFolder((typed) => typed || found.find((f) => f.exists && showsNow.current(f.repo))?.folder || "");
        }
      },
      () => {},
    );
    runtime.hosts().then(
      (found) => {
        knownHosts = found;
        if (!current) return;
        setHosts(found);
        // a server removed since it was chosen
        setHost((chosen) => (chosen === LOCAL || found.some((h) => h.id === chosen) ? chosen : LOCAL));
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [showsNow, remoteNow]);

  // a server's folders and agents, read from it when it is chosen
  const probedHome = server?.link.probe?.home;
  useEffect(() => {
    if (!remote || !serverReady) return;
    let current = true;
    const homeFolder = probedHome
      ? Promise.resolve(probedHome)
      : runtime.hostFolders(host, "~").then(
          (found) => found.path,
          () => "",
        );
    const recentFolders = runtime.recentFolders(host).catch((): RecentFolder[] => []);
    void recentFolders.then((found) => current && setServerFolders(found));
    // the folder of the latest session there, or else the home folder
    void Promise.all([recentFolders, homeFolder]).then(([found, home]) => {
      if (!current) return;
      setServerHome(home);
      setFolder((typed) => typed || found.find((f) => f.exists && showsNow.current(f.repo))?.folder || home);
    });
    runtime.hostAgents(host).then(
      (found) => current && setServerAgents(found),
      () => current && setServerAgents([]),
    );
    return () => {
      current = false;
    };
  }, [host, remote, serverReady, probedHome, showsNow]);

  // installed agents first, then up to two that are not
  const shown = [...agents.filter((a) => a.installed), ...agents.filter((a) => !a.installed).slice(0, 2)];
  // the agent chosen, while the host has it installed, or the host's default
  const effective = agents.some((a) => a.id === agent && a.installed) ? agent : (defaultAgent(agents)?.id ?? agent);
  const chosen = agents.find((a) => a.id === effective);
  const chosenArgs = chosen ? settings.agents.args[chosen.id] : undefined;
  const known = folders.find((f) => f.folder === folder);
  const folderGone = !!known && !known.exists;
  // # lists the work items, the folder's repository's first
  const picker = useItemPicker({ box: message, value: task, onChange: setTask, repo: known?.repo ?? null });
  // @ lists the sessions and the reviews
  const mentionPicker = useMentionPicker({ box: message, value: task, onChange: setTask, repo: known?.repo ?? null });
  // an agent that chooses its own session's id tells Pinrail only through
  // its hooks: without them, its session would never show
  const needsReports = !!chosen?.installed && chosen.names_session === false && chosen.reports === false;
  // one whose session Pinrail names starts without them, and shows its
  // terminal, but its session shows no turns, prompts or replies
  const offersReports = !!chosen?.installed && !needsReports && chosen.reports === false;
  // what connecting it installs for its status, which the notice names
  const installs = chosen?.installs ?? "hooks";
  const ready =
    !!folder.trim() &&
    !!chosen?.installed &&
    !folderGone &&
    !starting &&
    !needsReports &&
    !attached.saving &&
    // a session on a server starts once the server is connected
    (!remote || serverReady);
  // connecting an agent on a server goes through the core, also in a browser
  const canConnect = remote || inTauri();
  const [turningOn, setTurningOn] = useState(false);
  const turnOnReports = async () => {
    if (!chosen) return;
    setTurningOn(true);
    setError(null);
    if (remote) {
      try {
        setServerAgents(await runtime.connectHostAgent(host, chosen.id));
      } catch (e) {
        setError(e instanceof ApiError ? e.message : `Pinrail could not connect ${chosen.name}.`);
      } finally {
        setTurningOn(false);
      }
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("connect_agent", { id: chosen.id });
      const found = await runtime.startable();
      knownAgents = found;
      setAgents(found);
    } catch (e) {
      setError(typeof e === "string" ? e : `Pinrail could not connect ${chosen.name}.`);
    } finally {
      setTurningOn(false);
    }
  };

  const start = async () => {
    if (!ready || !chosen) return;
    setError(null);
    setStarting(`Starting ${chosen.name}…`);
    try {
      const session = await startRun({
        agent: chosen.id,
        folder: folder.trim(),
        host: remote ? host : undefined,
        task: task.trim() ? withReviewHint(task.trim()) : undefined,
        files: attached.files.length
          ? { draft: filesDraft, names: attached.files.flatMap((f) => (f.path ? [f.name] : [])) }
          : undefined,
        local_id: localId.current,
      });
      // the next press of Start is a new start
      localId.current = crypto.randomUUID();
      writeStored(DRAFT_KEY, null, { session: true });
      // the session has the files now; the next one starts with none
      attached.clear();
      setFilesDraft(draftFiles());
      navigate(sessionPath(session), { replace: true, state: { newRun: true } });
    } catch (e) {
      setStarting(null);
      // a new attempt is a new start
      localId.current = crypto.randomUUID();
      setError(refusal(e, chosen));
    }
  };

  useWindowKey((event) => {
    // a dialog over the page, such as the quick add, handles its own ⌘Enter
    if (event.defaultPrevented || modalOpen()) return;
    if (hasMod(event) && event.key === "Enter" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      void start();
    }
  });

  const chooseHost = (id: string) => {
    if (id === host) return;
    setHost(id);
    setServerFolders(null);
    setServerAgents(null);
    setServerHome("");
    // a folder of one host is no folder of another
    const first = id === LOCAL ? allFolders.find((f) => f.exists && shows(f.repo))?.folder : undefined;
    setFolder(first ?? "");
    keepDraft({ host: id, folder: first ?? "" });
    message.current?.focus();
  };
  const hostEntries: MenuEntry[] = [
    {
      label: "This computer",
      mark: <HostIcon host={thisComputer} size={14} />,
      checked: !remote,
      onPick: () => chooseHost(LOCAL),
    },
    ...servers.map((h) => ({
      label: h.name,
      mark: <HostIcon host={h} size={14} />,
      checked: h.id === host,
      disabled: h.link.connection?.state === "ready" ? undefined : (stateLine(h) ?? undefined),
      onPick: () => chooseHost(h.id),
    })),
  ];

  const agentEntries: MenuEntry[] = shown.map((a) => ({
    label: a.name,
    mark: <AgentIcon requestedBy={a.id} size={14} />,
    hint: a.installed ? (a.version ?? undefined) : undefined,
    checked: a.id === effective,
    disabled: a.installed ? undefined : "Not installed",
    onPick: () => {
      setAgent(a.id);
      keepDraft({ agent: a.id });
      message.current?.focus();
    },
  }));

  return (
    <div className="new-session">
      <div className="new-session-column">
        <h1 className="new-session-title">
          What should <em>{chosen?.name ?? "the agent"}</em> work on
          {folder ? (
            <>
              {" "}
              in <em>{baseName(folder)}</em>
            </>
          ) : null}
          {server ? (
            <>
              {" "}
              on <em>{server.name}</em>
            </>
          ) : null}
          ?
        </h1>
        <div className="new-session-pickers">
          {servers.length ? (
            <button
              type="button"
              className="new-session-picker"
              aria-label={`Host: ${server?.name ?? "This computer"}`}
              aria-haspopup="menu"
              onClick={(event) => {
                const button = event.currentTarget;
                setHostMenu((open) => (open ? null : button));
              }}
            >
              <HostIcon host={server ?? thisComputer} size={14} />
              <span>{server?.name ?? "This computer"}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>
          ) : null}
          {/* the arguments the agent starts with, from its settings */}
          <WithArgs args={chosenArgs}>
            <button
              type="button"
              className="new-session-picker"
              aria-label={`Agent: ${chosen?.name ?? "none"}`}
              aria-haspopup="menu"
              onClick={(event) => {
                const button = event.currentTarget;
                setAgentMenu((open) => (open ? null : button));
              }}
            >
              {chosen ? <AgentIcon requestedBy={chosen.id} size={14} /> : null}
              <span>{chosen?.name ?? (agents.length ? "Choose an agent" : "Looking for agents…")}</span>
              {chosen?.version ? <span className="faint">{chosen.version}</span> : null}
              <ChevronDown size={13} aria-hidden="true" />
            </button>
          </WithArgs>
          <FolderPicker
            folder={folder}
            folders={folders}
            browse={remote ? (path) => runtime.hostFolders(host, path) : undefined}
            home={probedHome ?? serverHome}
            windows={!!server && onWindows(server)}
            open={folderOpen}
            onOpen={setFolderOpen}
            onChoose={(picked) => {
              setFolder(picked);
              keepDraft({ folder: picked });
              setFolderOpen(false);
              message.current?.focus();
            }}
          />
        </div>
        {hostMenu ? (
          <PopoverMenu anchor={hostMenu} label="Hosts" entries={hostEntries} onClose={() => setHostMenu(null)} />
        ) : null}
        {agentMenu ? (
          <PopoverMenu anchor={agentMenu} label="Agents" entries={agentEntries} onClose={() => setAgentMenu(null)} />
        ) : null}

        <div className="new-session-box" {...attached.handlers}>
          {attached.files.length ? (
            <div className="new-session-files">
              <MessageFileChips files={attached.files} onRemove={attached.remove} />
            </div>
          ) : null}
          <PillField
            boxRef={message}
            // the page is there to start a session
            autoFocus
            label="First message"
            className="new-session-message"
            placeholder="Describe the task, # for a work item, @ for a review, or leave it empty to start without one"
            value={task}
            onChange={setTask}
            onKeyDown={(e) => {
              // Enter starts the session, and Shift+Enter starts a new line
              if (e.key !== "Enter" || e.shiftKey || e.altKey || hasMod(e.nativeEvent) || composing(e)) return;
              e.preventDefault();
              void start();
            }}
          />
          {picker}
          {mentionPicker}
          <div className="new-session-box-foot">
            <AttachButton
              label="Attach files"
              onFiles={attached.attach}
              disabled={!!starting}
              className="compose-icon new-session-attach"
            />
            <button
              type="button"
              className="new-session-start"
              disabled={!ready}
              onClick={() => void start()}
              aria-label="Start"
              title="Start (Enter)"
            >
              <ArrowUp size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        {folderGone ? <p className="notice notice-danger">This folder no longer exists.</p> : null}
        {server && !serverReady ? (
          <p className="notice notice-danger">
            {stateLine(server) ?? `${server.name} is not connected`}.{" "}
            <button type="button" className="host-more-button" onClick={() => openHostPage(server.id)}>
              Open {server.name} in Settings
            </button>
          </p>
        ) : null}
        {needsReports ? (
          <div className="notice new-session-reports" role="status">
            <p>
              Connect {chosen.name} to start it from Pinrail: it tells Pinrail its session only through Pinrail&apos;s{" "}
              {installs}.{canConnect ? null : " Connect it in Settings › Agents."}
            </p>
            {canConnect ? (
              <button
                type="button"
                className="chrome-button button-primary"
                disabled={turningOn}
                onClick={() => void turnOnReports()}
              >
                Connect {chosen.name}
              </button>
            ) : null}
          </div>
        ) : null}
        {offersReports ? (
          <div className="notice new-session-reports" data-testid="new-session-reports-offer">
            <p>
              Connect {chosen.name} to see its turns, prompts and replies in its session.
              {canConnect ? null : " Connect it in Settings › Agents."}
            </p>
            {canConnect ? (
              <button type="button" className="chrome-button" disabled={turningOn} onClick={() => void turnOnReports()}>
                Connect {chosen.name}
              </button>
            ) : null}
          </div>
        ) : null}
        {error ? (
          <p className="notice notice-danger" role="alert">
            {error}
          </p>
        ) : null}
        {starting ? (
          <p className="dim" role="status">
            {starting}
          </p>
        ) : null}
        {error || starting ? null : (
          <aside className="new-session-tip" aria-label="Tip" data-testid="new-session-tip">
            <Lightbulb size={13} className="new-session-tip-icon" aria-hidden="true" />
            <p className="new-session-tip-text">
              <span className="new-session-tip-category">{TIPS[tip].category}</span>
              {tipParts(TIPS[tip].text).map((part, i) =>
                typeof part === "string" ? (
                  part
                ) : (
                  <span key={i} className="new-session-tip-keys">
                    {part.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </span>
                ),
              )}
            </p>
            <span className="new-session-tip-nav">
              <button
                type="button"
                className="bar-button"
                aria-label="Previous tip"
                title="Previous tip"
                onClick={() => setTip((t) => (t + TIPS.length - 1) % TIPS.length)}
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                className="bar-button"
                aria-label="Next tip"
                title="Next tip"
                onClick={() => setTip((t) => (t + 1) % TIPS.length)}
              >
                <ChevronRight size={14} />
              </button>
            </span>
          </aside>
        )}
      </div>
    </div>
  );
}

/** The folder a typed path on a server is in, as the server's host lists
 *  it: `~` for the home folder itself, and otherwise up to the last `/`,
 *  or on a Windows server the last `/` or `\`. */
export function folderOfTyped(typed: string, windows = false): string {
  if (typed === "~") return "~";
  const last = windows ? Math.max(typed.lastIndexOf("/"), typed.lastIndexOf("\\")) : typed.lastIndexOf("/");
  return typed.slice(0, last + 1);
}

/** How paths are written on a server: with `/`, or with `\` on Windows,
 *  where `\` alone lists the drives and a drive's root, such as `C:\`,
 *  keeps its backslash. */
function serverPaths(windows: boolean) {
  if (!windows) {
    return {
      absolute: /^(?:\/|~)/,
      home: /^~(?:\/|$)/,
      trimmed: (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path),
      join: (folder: string, name: string) => `${folder.replace(/\/+$/, "")}/${name}`,
    };
  }
  return {
    absolute: /^(?:~(?:[\\/]|$)|[A-Za-z]:[\\/]|[\\/])/,
    home: /^~(?:[\\/]|$)/,
    trimmed: (path: string) => {
      const backslashed = path.replace(/\//g, "\\");
      return /^(?:[A-Za-z]:)?\\$/.test(backslashed) ? backslashed : backslashed.replace(/\\+$/, "");
    },
    join: (folder: string, name: string) => (folder ? `${folder.replace(/\\+$/, "")}\\${name}` : name),
  };
}

/** The folder's picker: its name, with the project and branch, and under it
 *  the recent folders, filtered as a path is typed, and the system's folder
 *  dialog in the app. For a server, `browse` lists a folder there instead:
 *  a typed path offers the folders it may continue with. */
function FolderPicker({
  folder,
  folders,
  browse,
  home,
  windows = false,
  open,
  onOpen,
  onChoose,
}: {
  folder: string;
  folders: RecentFolder[];
  browse?: (path: string) => Promise<HostFolders>;
  /** the server's home folder, which a leading `~` stands for */
  home?: string;
  /** whether the server runs Windows, whose paths have backslashes */
  windows?: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChoose: (folder: string) => void;
}) {
  const [typed, setTyped] = useState("");
  const [active, setActive] = useState(0);
  const [listing, setListing] = useState<{ of: string; found: HostFolders } | null>(null);
  const known = folders.find((f) => f.folder === folder);
  const trimmed = typed.trim();
  const query = trimmed.toLowerCase();
  const listed = folders.filter((f) => !query || f.folder.toLowerCase().includes(query));
  // a typed path that is no recent folder can be chosen as it is
  // a path from the root: /…, or on Windows C:\… or \\server\…; on a server, also ~/…
  const paths = serverPaths(windows);
  const absolute = browse ? paths.absolute.test(trimmed) : /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(trimmed);
  const withHome = browse && home && paths.home.test(trimmed) ? home + trimmed.slice(1) : trimmed;
  // a typed folder names the same folder with or without its last slash
  const expanded = browse ? paths.trimmed(withHome) : withHome.length > 1 ? withHome.replace(/\/+$/, "") : withHome;
  // the list of a Windows server's drives is no folder to start in
  const asTyped = absolute && !(windows && expanded === "\\") && !folders.some((f) => f.folder === expanded);
  // the server's folders the typed path may continue with
  const under = browse && absolute ? folderOfTyped(trimmed, windows) : null;
  useEffect(() => {
    if (!browse || !under || listing?.of === under) return;
    let current = true;
    const timer = setTimeout(() => {
      browse(under).then(
        (found) => current && setListing({ of: under, found }),
        () => current && setListing(null),
      );
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [browse, under, listing?.of]);
  const leaf = under ? trimmed.slice(under.length).toLowerCase() : "";
  const continued =
    under && listing?.of === under
      ? listing.found.folders
          .filter((name) => name.toLowerCase().startsWith(leaf) && name.toLowerCase() !== leaf)
          .slice(0, 30)
          .map((name) => paths.join(listing.found.path, name))
          .filter((path) => path !== expanded && !listed.some((f) => f.folder === path))
      : [];
  const choices = [
    ...(asTyped ? [expanded] : []),
    ...continued,
    ...listed.filter((f) => f.exists).map((f) => f.folder),
  ];

  const chooseFolder = async () => {
    const { open: pick } = await import("@tauri-apps/plugin-dialog");
    const picked = await pick({ directory: true, multiple: false, title: "Choose a folder" });
    if (typeof picked === "string") onChoose(picked);
  };

  return (
    <div className="new-session-folder">
      <button
        type="button"
        className="new-session-picker"
        aria-label={`Folder: ${folder || "none"}`}
        aria-expanded={open}
        aria-controls="new-session-folders"
        title={folder}
        onClick={() => {
          // each opening starts from the whole list
          setTyped("");
          setActive(0);
          onOpen(!open);
        }}
      >
        <FolderOpen size={14} aria-hidden="true" />
        <span>{folder ? baseName(folder) : "Choose a folder"}</span>
        {known?.repo || known?.branch ? (
          <span className="faint">{[known.repo, known.branch].filter(Boolean).join(" · ")}</span>
        ) : null}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open ? (
        <div
          className="new-session-folders"
          id="new-session-folders"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onOpen(false);
          }}
        >
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="new-session-folder-list"
            aria-label="Folder"
            autoComplete="off"
            spellCheck={false}
            placeholder={
              browse ? `Filter, or type a path such as ${windows ? "~\\code" : "~/code"}` : "Filter, or type a path"
            }
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onOpen(false);
              } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                setActive((i) => Math.max(0, Math.min(choices.length - 1, i + step)));
              } else if (e.key === "Enter" && choices[active]) {
                e.preventDefault();
                onChoose(choices[active]);
              }
            }}
          />
          <ul id="new-session-folder-list" role="listbox" aria-label="Recent folders">
            {asTyped ? (
              <li
                role="option"
                aria-selected={active === 0}
                className={active === 0 ? "is-active" : undefined}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChoose(expanded);
                }}
              >
                <span className="truncate">{expanded}</span>
                <span className="dim">Use this folder</span>
              </li>
            ) : null}
            {continued.map((path) => {
              const at = choices.indexOf(path);
              return (
                <li
                  key={`in:${path}`}
                  role="option"
                  aria-selected={false}
                  className={at === active ? "is-active" : undefined}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onChoose(path);
                  }}
                >
                  <span className="truncate">{path}</span>
                </li>
              );
            })}
            {listed.map((f) => {
              const at = choices.indexOf(f.folder);
              return (
                <li
                  key={f.folder}
                  role="option"
                  aria-selected={f.folder === folder}
                  aria-disabled={!f.exists}
                  className={
                    [f.exists ? "" : "is-gone", at === active ? "is-active" : ""].join(" ").trim() || undefined
                  }
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (f.exists) onChoose(f.folder);
                  }}
                >
                  <span className="truncate">{f.folder}</span>
                  <span className="dim">
                    {f.exists ? [f.repo, f.branch].filter(Boolean).join(" · ") : "This folder no longer exists."}
                  </span>
                </li>
              );
            })}
          </ul>
          {inTauri() && !browse ? (
            <button
              type="button"
              className="new-session-choose"
              // WebKit does not focus a clicked button, so the list would
              // close on its blur before the click reached the button
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void chooseFolder()}
            >
              <FolderOpen size={14} aria-hidden="true" /> Choose a folder…
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The agent picker, with a tooltip of the arguments the agent starts with
 *  when the person gave it some in Settings › Agents. */
function WithArgs({ args, children }: { args?: string; children: React.ReactElement<Record<string, unknown>> }) {
  return args ? <Tooltip label={`Starts with ${args}, from Settings › Agents`}>{children}</Tooltip> : children;
}
