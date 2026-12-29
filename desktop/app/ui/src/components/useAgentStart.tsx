// Starting an agent on a work item at once: the agent used most, in the
// folder of the item's repository used last, with the item's description,
// comments and files as its task. The new session claims the item. The
// item page's Start button and the quick add both use it, with a menu that
// changes the host, once there is a server, the agent and the folder.

import { Folder, FolderOpen } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { inTauri } from "../api/client";
import {
  defaultAgent,
  LOCAL,
  mustConnect,
  onServer,
  runtime,
  type Host,
  type HostAgent,
  type RecentFolder,
  type StartableAgent,
} from "../api/runtime";
import { itemTask, type TaskItem } from "../lib/itemTask";
import { useToast } from "../state/toasts";
import { AgentIcon } from "@pinrail/agent-icons";
import { HostIcon } from "./HostIcon";
import { baseName, refusal } from "./NewSession";
import type { MenuEntry } from "./PopoverMenu";
import { sessionGrid } from "./session/startRun";
import { onWindows, stateLine } from "./settings/hosts/format";

/** Asks for a folder in the system's dialog, in the app. */
export const chooseFolder = async (): Promise<string | null> => {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: false, title: "Choose a folder" });
  return typeof picked === "string" ? picked : null;
};

/** What a server has, once it was read: its folders, its agents'
 *  connections and its home folder. */
type There = { host: string; folders: RecentFolder[]; agents: HostAgent[]; home: string };

/** A question for a folder on a server, which HostFolderField shows. */
export type FolderAsk = {
  host: string;
  windows: boolean;
  home: string;
  /** the folder chosen, or null when the person closed the field */
  answer: (folder: string | null) => void;
};

/** The host, the agent and the folder to start on an item of `repo`, while
 *  `enabled`. It starts on this computer until another host is chosen. */
export function useAgentStart(repo: string, enabled = true) {
  const toast = useToast();
  const [agents, setAgents] = useState<StartableAgent[]>([]);
  const [folders, setFolders] = useState<RecentFolder[]>([]);
  const [agent, setAgent] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ host: string; repo: string; folder: string } | null>(null);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [host, setHost] = useState(LOCAL);
  const [there, setThere] = useState<There | null>(null);
  const [asking, setAsking] = useState<FolderAsk | null>(null);

  // whether the component still shows, for an answer that comes after
  const shown = useRef(true);
  const show = useCallback((found: StartableAgent[]) => {
    if (!shown.current) return;
    setAgents(found);
    setAgent((chosen) => chosen ?? defaultAgent(found)?.id ?? null);
  }, []);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  // the agents as the core last found them, which it checks again on its
  // own now and then: a button drawn for each item walked through does not
  // make it check every agent's program
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    runtime.startable().then(
      (found) => current && show(found),
      () => {},
    );
    runtime.recentFolders().then(
      (found) => current && setFolders(found),
      () => {},
    );
    runtime.hosts().then(
      (found) => current && setHosts(found),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [enabled, show]);

  /** Looks for the agents and the hosts again, for a menu that lists them
   *  as it opens: it shows the ones last found, then what changed since. */
  const lookAgain = useCallback(() => {
    if (!enabled) return;
    runtime.startable(true).then(show, () => {});
    runtime.hosts().then(
      (found) => shown.current && setHosts(found),
      () => {},
    );
  }, [enabled, show]);

  const servers = hosts.filter((h) => h.kind !== "local");
  // the server chosen; one removed since leaves this computer
  const server = servers.find((h) => h.id === host) ?? null;
  const serverId = server?.id;
  const probedHome = server?.link.probe?.home;
  useEffect(() => {
    if (!serverId) return;
    let current = true;
    void Promise.all([
      runtime.recentFolders(serverId).catch((): RecentFolder[] => []),
      runtime.hostAgents(serverId).catch((): HostAgent[] => []),
      probedHome ??
        runtime.hostFolders(serverId, "~").then(
          (found) => found.path,
          () => "",
        ),
    ]).then(([found, its, home]) => current && setThere({ host: serverId, folders: found, agents: its, home }));
    return () => {
      current = false;
    };
  }, [serverId, probedHome]);
  // what the server has, or null until it was read
  const read = server && there?.host === server.id ? there : null;
  /** Whether what the chosen host has is known. */
  const known = !server || !!read;

  const installed = (server ? onServer(agents, server.link.probe?.agents ?? [], read?.agents ?? null) : agents).filter(
    (a) => a.installed,
  );
  // on a server, an agent that must be connected first cannot start yet
  const startable = server ? installed.filter((a) => !mustConnect(a)) : installed;
  // the agent chosen, or the default where the server does not have it
  const chosen = enabled
    ? (startable.find((a) => a.id === agent) ?? (server ? defaultAgent(startable) : undefined))
    : undefined;
  // the folders of the item's repository, the one used last first
  const ours = (server ? (read?.folders ?? []) : folders).filter((f) => f.exists && f.repo === repo);
  // a folder chosen for another repository or host does not carry over
  const on = server?.id ?? LOCAL;
  const where = (picked?.repo === repo && picked.host === on ? picked.folder : null) ?? ours[0]?.folder ?? null;
  const setFolder = (folder: string) => setPicked({ host: on, repo, folder });

  /** Asks for a folder: on this computer in the system's dialog, and on a
   *  server in the field that `asking` shows. */
  const askFolder = async (): Promise<string | null> => {
    const folder = server
      ? await new Promise<string | null>((resolve) =>
          setAsking({
            host: server.id,
            windows: onWindows(server),
            home: read?.home ?? "",
            answer: (chosen) => {
              setAsking(null);
              resolve(chosen);
            },
          }),
        )
      : await chooseFolder();
    if (folder) setFolder(folder);
    return folder;
  };

  // a folder of a server is typed, also in a browser
  const canAsk = !!server || inTauri();
  /** The folder to start in: the one known, else one asked for. Null when
   *  none is chosen, or none can be asked for here. */
  const folderToUse = async (): Promise<string | null> => where ?? (canAsk ? askFolder() : null);

  /** Starts the agent on `item` in `folder`, says how it went, and
   *  answers whether it started. */
  const start = async (item: TaskItem, folder: string): Promise<boolean> => {
    if (!chosen) return false;
    try {
      const answer = await runtime.start({
        agent: chosen.id,
        folder,
        ...(server ? { host: server.id } : {}),
        task: itemTask(item),
        item: item.key,
        local_id: crypto.randomUUID(),
        ...(await sessionGrid()),
      });
      const place = server ? ` on ${server.name}` : "";
      if (answer.claim_refused)
        toast(`${chosen.name} started${place}, but it could not claim ${item.key}: ${answer.claim_refused}`, "danger");
      else toast(server ? `Started ${chosen.name}${place} for ${item.key}` : `Started ${chosen.name} on ${item.key}`);
      // the next item starts on this computer again
      setHost(LOCAL);
      return true;
    } catch (e) {
      toast(refusal(e, chosen, server?.name), "danger");
      return false;
    }
  };

  const thisComputer = hosts.find((h) => h.kind === "local") ?? { kind: "local" as const };
  const hostEntries: MenuEntry[] = servers.length
    ? [
        { kind: "heading", label: "Host" },
        {
          label: "This computer",
          mark: <HostIcon host={thisComputer} size={14} />,
          checked: !server,
          stays: true,
          onPick: () => setHost(LOCAL),
        },
        ...servers.map((h): MenuEntry => {
          const ready = h.link.connection?.state === "ready";
          return {
            label: h.name,
            mark: <HostIcon host={h} size={14} />,
            hint: ready ? undefined : "not connected",
            checked: h.id === server?.id,
            disabled: ready ? undefined : (stateLine(h) ?? `${h.name} is not connected`),
            stays: true,
            onPick: () => setHost(h.id),
          };
        }),
        { kind: "separator" },
      ]
    : [];
  const agentEntries: MenuEntry[] = [
    { kind: "heading", label: "Agent" },
    ...installed.map((a): MenuEntry => {
      const connects = !!server && mustConnect(a);
      return {
        label: a.name,
        mark: <AgentIcon requestedBy={a.id} size={14} />,
        hint: connects ? "not connected" : (a.version ?? undefined),
        checked: a.id === chosen?.id,
        disabled: connects ? `Connect ${a.name} on the page of ${server.name}, in Settings › Hosts` : undefined,
        onPick: () => setAgent(a.id),
      };
    }),
    ...(installed.length
      ? []
      : [{ label: "No agents found", disabled: "No agent that Pinrail starts is installed here", onPick: () => {} }]),
  ];
  const folderEntries: MenuEntry[] = [
    { kind: "separator" },
    { kind: "heading", label: "Folder" },
    ...ours.map((f): MenuEntry => ({
      label: baseName(f.folder),
      icon: Folder,
      hint: f.branch ?? undefined,
      checked: f.folder === where,
      onPick: () => setFolder(f.folder),
    })),
    // a folder chosen outside the list stays offered
    ...(where && !ours.some((f) => f.folder === where)
      ? [{ label: baseName(where), icon: Folder, checked: true, onPick: () => {} } as MenuEntry]
      : []),
    ...(canAsk ? [{ label: "Choose a folder…", icon: FolderOpen, onPick: () => void askFolder() } as MenuEntry] : []),
  ];
  // with no agent on this computer, a server may still have one
  const offered = enabled && (!!chosen || servers.length > 0);
  const entries: MenuEntry[] = !offered
    ? []
    : known
      ? [...hostEntries, ...agentEntries, ...folderEntries]
      : [...hostEntries, { label: `Reading ${server?.name}…`, disabled: "Its agents and folders", onPick: () => {} }];

  return {
    /** the agent to start, if there is one */
    chosen,
    /** the server to start on, or null for this computer */
    server,
    /** whether to show the button at all */
    offered,
    /** whether it can start now */
    ready: !!chosen && known,
    where,
    canAsk,
    entries,
    menuLabel: servers.length ? "Choose the host, the agent and the folder" : "Choose the agent and the folder",
    asking,
    folderToUse,
    start,
    lookAgain,
  };
}
