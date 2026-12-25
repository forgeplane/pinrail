// The menu beside the New terminal button: the folder a new terminal starts
// in, from the one the button takes, the recent ones, the home folder, a
// server's, or one chosen in the system's dialog.

import { Folder, FolderOpen, House } from "lucide-react";
import { HostIcon } from "../HostIcon";
import { inTauri } from "../../api/client";
import { runtime, type Host, type RecentFolder, type Shell } from "../../api/runtime";
import { connectionLine } from "../../lib/hosts";
import { MOD, SHIFT, combo, isMac } from "../../lib/keys";
import { foldersToOpen, type FolderToOpen, type TerminalPlace } from "../../lib/shells";
import { baseName } from "../NewSession";
import { PopoverMenu, type MenuEntry } from "../PopoverMenu";
import { chooseFolder } from "../useAgentStart";
import { shortPath } from "../welcome/names";

/** How many recent folders it lists. */
const RECENT = 6;
const NEW_KEYS = isMac ? combo(MOD, "T") : combo(MOD, SHIFT, "N");

/** What the menu lists, read before it opens, so that it opens whole. */
export type Places = { first: FolderToOpen | null; recent: RecentFolder[]; servers: Host[] };

export async function loadPlaces(active: Shell | null): Promise<Places> {
  const [folders, recent, hosts] = await Promise.all([
    foldersToOpen(active),
    runtime.recentFolders().catch(() => []),
    runtime.hosts().catch(() => []),
  ]);
  return { first: folders[0] ?? null, recent, servers: hosts.filter((h) => h.kind !== "local") };
}

export function NewTerminalMenu({
  places: { first, recent, servers },
  shows,
  anchor,
  onOpen,
  onClose,
}: {
  places: Places;
  /** whether a repository is in the selected workspace */
  shows: (repo: string | null) => boolean;
  anchor: HTMLElement;
  onOpen: (place: TerminalPlace) => void;
  onClose: () => void;
}) {
  const others = recent
    .filter((f) => f.exists && shows(f.repo) && (first?.host || f.folder !== first?.folder))
    .slice(0, RECENT);
  const server = first?.host ? (servers.find((h) => h.id === first.host)?.name ?? first.host) : null;
  const entries: MenuEntry[] = [];
  if (first)
    entries.push({
      label: baseName(first.folder),
      icon: Folder,
      hint: [first.of, server, NEW_KEYS].filter(Boolean).join(" · "),
      tooltip: first.folder,
      onPick: () => onOpen(first),
    });
  if (others.length) entries.push({ kind: "heading", label: "Recent folders" });
  for (const f of others)
    entries.push({
      label: baseName(f.folder),
      icon: Folder,
      hint: shortPath(f.folder, 32),
      tooltip: f.folder,
      onPick: () => onOpen({ folder: f.folder, repo: f.repo }),
    });
  entries.push({ label: "Home", icon: House, hint: first ? "~" : `~ · ${NEW_KEYS}`, onPick: () => onOpen({}) });
  if (servers.length) entries.push({ kind: "heading", label: "Remote hosts" });
  for (const host of servers)
    entries.push({
      label: host.name,
      mark: <HostIcon host={host} size={14} />,
      hint: connectionLine(host) ? "not connected" : "~",
      disabled: connectionLine(host) ?? undefined,
      onPick: () => onOpen({ host: host.id }),
    });
  // the system's dialog is the app's, not a browser's
  if (inTauri())
    entries.push(
      { kind: "separator" },
      {
        label: "Choose a folder…",
        icon: FolderOpen,
        onPick: () =>
          void chooseFolder().then((folder) => {
            if (folder) onOpen({ folder, repo: recent.find((f) => f.folder === folder)?.repo });
          }),
      },
    );
  return <PopoverMenu anchor={anchor} label="New terminal in" entries={entries} onClose={onClose} />;
}
