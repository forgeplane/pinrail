// Starting an agent on a work item at once: the agent used most, in the
// folder of the item's repository used last, with the item's description,
// comments and files as its task. The new session claims the item. The
// item page's Start button and the quick add both use it, with a menu that
// changes the agent and the folder.

import { Folder, FolderOpen } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { inTauri } from "../api/client";
import { defaultAgent, runtime, type RecentFolder, type StartableAgent } from "../api/runtime";
import { itemTask, type TaskItem } from "../lib/itemTask";
import { useToast } from "../state/toasts";
import { AgentIcon } from "@pinrail/agent-icons";
import { baseName, refusal } from "./NewSession";
import type { MenuEntry } from "./PopoverMenu";
import { sessionGrid } from "./session/startRun";

/** Asks for a folder in the system's dialog, in the app. */
export const chooseFolder = async (): Promise<string | null> => {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: false, title: "Choose a folder" });
  return typeof picked === "string" ? picked : null;
};

/** The agent and the folder to start on an item of `repo`, while `enabled`. */
export function useAgentStart(repo: string, enabled = true) {
  const toast = useToast();
  const [agents, setAgents] = useState<StartableAgent[]>([]);
  const [folders, setFolders] = useState<RecentFolder[]>([]);
  const [agent, setAgent] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ repo: string; folder: string } | null>(null);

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
    return () => {
      current = false;
    };
  }, [enabled, show]);

  /** Looks for the agents again, for a menu that lists them as it opens:
   *  it shows the ones last found, then any installed since. */
  const lookAgain = useCallback(() => {
    if (enabled) runtime.startable(true).then(show, () => {});
  }, [enabled, show]);

  const installed = agents.filter((a) => a.installed);
  const chosen = enabled ? installed.find((a) => a.id === agent) : undefined;
  // the folders of the item's repository, the one used last first
  const ours = folders.filter((f) => f.exists && f.repo === repo);
  // a folder chosen for another repository does not carry over
  const where = (picked?.repo === repo ? picked.folder : null) ?? ours[0]?.folder ?? null;
  const setFolder = (folder: string) => setPicked({ repo, folder });

  /** The folder to start in: the one known, else one asked for in the
   *  app. Null when none is chosen, or none can be asked for here. */
  const folderToUse = async (): Promise<string | null> => {
    if (where) return where;
    if (!inTauri()) return null;
    const folder = await chooseFolder();
    if (folder) setFolder(folder);
    return folder;
  };

  /** Starts the agent on `item` in `folder`, says how it went, and
   *  answers whether it started. */
  const start = async (item: TaskItem, folder: string): Promise<boolean> => {
    if (!chosen) return false;
    try {
      const answer = await runtime.start({
        agent: chosen.id,
        folder,
        task: itemTask(item),
        item: item.key,
        local_id: crypto.randomUUID(),
        ...(await sessionGrid()),
      });
      if (answer.claim_refused)
        toast(`${chosen.name} started, but it could not claim ${item.key}: ${answer.claim_refused}`, "danger");
      else toast(`Started ${chosen.name} on ${item.key}`);
      return true;
    } catch (e) {
      toast(refusal(e, chosen), "danger");
      return false;
    }
  };

  const entries: MenuEntry[] = chosen
    ? [
        { kind: "heading", label: "Agent" },
        ...installed.map((a): MenuEntry => ({
          label: a.name,
          mark: <AgentIcon requestedBy={a.id} size={14} />,
          hint: a.version ?? undefined,
          checked: a.id === chosen.id,
          onPick: () => setAgent(a.id),
        })),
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
        ...(inTauri()
          ? [
              {
                label: "Choose a folder…",
                icon: FolderOpen,
                onPick: () => {
                  void chooseFolder().then((folder) => folder && setFolder(folder));
                },
              } as MenuEntry,
            ]
          : []),
      ]
    : [];

  return { chosen, where, entries, folderToUse, start, lookAgain };
}
