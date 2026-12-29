// The icon of a host: the one the person chose, or else its system's.

import { Cloud, Cpu, Database, FlaskConical, Gpu, Hammer, House, Laptop, Monitor, Server } from "lucide-react";
import { createElement, type ComponentType } from "react";
import { AppleMark, LinuxMark, WindowsMark, type SystemIconProps } from "./systemIcons";

type Choice = { icon: string; label: string; Icon: ComponentType<SystemIconProps> };

/** The icons to choose from, in the groups the menu shows. The core keeps
 *  the name alone, so an icon is added here only. */
export const HOST_ICONS: Choice[][] = [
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

export const HOST_ICON_BY_NAME = new Map(HOST_ICONS.flat().map((c) => [c.icon, c.Icon]));
const BY_SYSTEM: Record<string, string> = { linux: "linux", macos: "apple", windows: "windows" };

/** What of a host its icon depends on. */
export type HostIconOf = { kind: string; icon?: string | null; system?: string | null };

/** The name of the icon a host has when the person chose none: a laptop
 *  for this computer, and the system's for a server once it is known. */
const automatic = (host: HostIconOf) => (host.kind === "local" ? "laptop" : (BY_SYSTEM[host.system ?? ""] ?? "server"));

/** The icon of `host`, or a server's for one that was removed. */
export function HostIcon({ host, size = 16 }: { host: HostIconOf | undefined; size?: number }) {
  const name = host ? (host.icon && HOST_ICON_BY_NAME.has(host.icon) ? host.icon : automatic(host)) : "server";
  return (
    <span className="host-icon" data-icon={name} aria-hidden="true">
      {createElement(HOST_ICON_BY_NAME.get(name) ?? Server, { size })}
    </span>
  );
}
