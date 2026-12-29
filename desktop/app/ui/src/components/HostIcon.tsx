// Changing the icon of a host, from its menu. The icons are drawn by
// @pinrail/agent-icons, which the browser extension uses too.

import { HOST_ICON_BY_NAME, HOST_ICONS, HostIcon, type HostIconOf } from "@pinrail/agent-icons";
import type { MenuEntry } from "./PopoverMenu";

export { HostIcon };

/** Change icon, in the menu of a host: a submenu of the icons. */
export function hostIconEntry(host: HostIconOf, onPick: (icon: string | null) => void): MenuEntry {
  const chosen = host.icon && HOST_ICON_BY_NAME.has(host.icon) ? host.icon : null;
  return {
    kind: "submenu",
    label: "Change icon",
    mark: <HostIcon host={host} size={14} />,
    entries: [
      {
        label: "Automatic",
        mark: <HostIcon host={{ ...host, icon: null }} size={14} />,
        checked: chosen === null,
        onPick: () => onPick(null),
      },
      ...HOST_ICONS.flatMap((group): MenuEntry[] => [
        { kind: "separator" },
        ...group.map(({ icon, label, Icon }) => ({
          label,
          mark: <Icon size={14} />,
          checked: chosen === icon,
          onPick: () => onPick(icon),
        })),
      ]),
    ],
  };
}
