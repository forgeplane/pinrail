// The icon of a host: the one the person chose, or else its system's.

import { Cloud, Cpu, Database, FlaskConical, Gpu, Hammer, House, Laptop, Monitor, Server } from "lucide-react";
import { createElement, type ComponentType } from "react";
import type { Host } from "../api/runtime";
import type { MenuEntry } from "./PopoverMenu";
import { AppleMark, LinuxMark, WindowsMark, type SystemIconProps } from "./systemIcons";

type Choice = { icon: string; label: string; Icon: ComponentType<SystemIconProps> };

/** The icons to choose from, in the groups the menu shows. The core keeps
 *  the name alone, so an icon is added here only. */
const CHOICES: Choice[][] = [
  [
    { icon: "linux", label: "Linux", Icon: LinuxMark },
    { icon: "apple", label: "Apple", Icon: AppleMark },
    { icon: "windows", label: "Windows", Icon: WindowsMark },
  ],
  [
    { icon: "server", label: "Server", Icon: Server },
    { icon: "desktop", label: "Desktop", Icon: Monitor },
    { icon: "laptop", label: "Laptop", Icon: Laptop },
    { icon: "mini_pc", label: "Mini PC", Icon: Cpu },
  ],
  [
    { icon: "cloud", label: "Cloud", Icon: Cloud },
    { icon: "gpu", label: "GPU", Icon: Gpu },
    { icon: "database", label: "Database", Icon: Database },
    { icon: "build", label: "Build", Icon: Hammer },
    { icon: "test", label: "Test", Icon: FlaskConical },
    { icon: "home", label: "Home", Icon: House },
  ],
];

const BY_NAME = new Map(CHOICES.flat().map((c) => [c.icon, c.Icon]));
const BY_SYSTEM: Record<string, string> = { linux: "linux", macos: "apple", windows: "windows" };

type Shown = Pick<Host, "kind" | "icon" | "system">;

/** The name of the icon a host has when the person chose none: a laptop
 *  for this computer, and the system's for a server once it is known. */
const automatic = (host: Shown) => (host.kind === "local" ? "laptop" : (BY_SYSTEM[host.system ?? ""] ?? "server"));

/** The icon of `host`, or a server's for one that was removed. */
export function HostIcon({ host, size = 16 }: { host: Shown | undefined; size?: number }) {
  const name = host ? (host.icon && BY_NAME.has(host.icon) ? host.icon : automatic(host)) : "server";
  return (
    <span className="host-icon" data-icon={name} aria-hidden="true">
      {createElement(BY_NAME.get(name) ?? Server, { size })}
    </span>
  );
}

/** Change icon, in the menu of a host: a submenu of the icons. */
export function hostIconEntry(host: Shown, onPick: (icon: string | null) => void): MenuEntry {
  const chosen = host.icon && BY_NAME.has(host.icon) ? host.icon : null;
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
      ...CHOICES.flatMap((group): MenuEntry[] => [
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
