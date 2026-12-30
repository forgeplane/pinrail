// The workspace switcher at the top of the sidebar: the selected workspace's
// avatar and name, and a menu that selects another, All workspaces, or opens
// Settings › Projects. A dot says that something waits in another workspace.

import { ChevronsUpDown, Layers, Settings2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Workspace } from "../api/types";
import { readStored, writeStored } from "../lib/storage";
import { isMac } from "../lib/keys";
import { useSettings } from "../state/settings";
import { useWorkspace } from "../state/workspace";
import { PopoverMenu, type MenuEntry } from "./PopoverMenu";
import { ProjectAvatar } from "./ProjectAvatar";
import { avatarOf } from "./settings/Workspaces";

/** The workspace the switcher last showed, null for All workspaces, kept
 *  so that the first paint shows it before the projects load. */
const SHOWN = "pinrail.workspace.shown";
type Shown = Pick<Workspace, "id" | "name" | "color" | "emoji"> | null;
const readShown = (): Shown => {
  try {
    return JSON.parse(readStored(SHOWN) ?? "null") as Shown;
  } catch {
    return null;
  }
};

/** How many reviews and questions wait in a workspace, if any do. */
const badgeOf = (count: number) => (count ? { count, label: `${count} waiting` } : undefined);

/** The key that selects the workspace at `n`, as the menu shows it. */
const keyHint = (n: number) => (isMac ? `⌃${n}` : `Alt+${n}`);

export function WorkspaceSwitcher({ onManage }: { onManage: () => void }) {
  const { workspaces, selected, waiting, elsewhere, select } = useWorkspace();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // the projects and the settings both read, which the selection needs
  const settingsLoaded = useSettings().loaded;
  const loaded = workspaces.length > 0 && settingsLoaded;
  const [cached] = useState(readShown);
  useEffect(() => {
    if (!loaded) return;
    const { id, name, color, emoji } = selected ?? {};
    writeStored(SHOWN, id ? JSON.stringify({ id, name, color, emoji }) : "null");
  }, [loaded, selected]);
  // before the projects load, the workspace shown last time
  const shown = loaded ? selected : cached;

  const entries: MenuEntry[] = [
    ...workspaces.map<MenuEntry>((w, i) => ({
      label: w.name,
      mark: <ProjectAvatar project={avatarOf(w)} size={16} />,
      checked: selected?.id === w.id,
      badge: badgeOf(waiting.get(w.id) ?? 0),
      // the first nine have a key, and the others the room of one
      keys: i < 9 ? keyHint(i + 1) : " ",
      onPick: () => select(w.id),
    })),
    { kind: "separator" },
    { label: "All workspaces", icon: Layers, checked: !selected, keys: keyHint(0), onPick: () => select(null) },
    { kind: "separator" },
    { label: "Manage workspaces…", icon: Settings2, onPick: onManage },
  ];

  const name = shown?.name ?? "All workspaces";
  return (
    <>
      <button
        type="button"
        className="workspace-switcher"
        aria-haspopup="menu"
        aria-label={`Workspace: ${name}${elsewhere ? `, ${elsewhere} waiting in other workspaces` : ""}`}
        onClick={(event) => loaded && setAnchor(anchor ? null : event.currentTarget)}
      >
        {shown ? (
          <ProjectAvatar project={{ ...shown, image: null }} size={20} />
        ) : (
          <span className="workspace-switcher-all" aria-hidden>
            <Layers size={13} />
          </span>
        )}
        <span className="workspace-switcher-name truncate">{name}</span>
        {elsewhere ? <span className="workspace-switcher-dot" aria-hidden /> : null}
        <ChevronsUpDown size={13} className="workspace-switcher-chevron" aria-hidden />
      </button>
      {anchor ? (
        <PopoverMenu anchor={anchor} label="Workspaces" fill entries={entries} onClose={() => setAnchor(null)} />
      ) : null}
    </>
  );
}
