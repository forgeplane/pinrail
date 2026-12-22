import { useLayoutEffect, type RefObject } from "react";
import { useSettings } from "../../state/settings";
import { usePlugins, useProjects } from "../../state/live";
import { isMac, TRAY } from "../../lib/keys";
import { SHORTCUTS } from "../../lib/shortcuts";
import { NOTIFICATION_KINDS } from "./NotificationsSection";
import { useAgents, hasAgentSettings } from "./AgentsSection";
import type { SettingsSection } from "./SettingsDialog";

export type SettingMatch = {
  section: SettingsSection;
  label: string;
  target: string;
  plugin?: string;
  agent?: string;
  workspace?: string;
  detail?: string;
};

// Rows use their visible label as the target unless they belong to a
// particular plugin or agent. Index inactive pages without mounting them.
export function SettingsResults({
  query,
  selected,
  pages,
  native,
  onPick,
}: {
  query: string;
  selected: SettingMatch | null;
  pages: readonly { key: SettingsSection; label: string }[];
  native: boolean;
  onPick: (match: SettingMatch) => void;
}) {
  const { plugins } = usePlugins();
  const { agents } = useAgents(native);
  const { projectsListing } = useProjects();
  const { settings } = useSettings();
  const term = query.toLowerCase().trim();
  const words = term.split(/\s+/);
  const groups = pages.map((page) => ({ ...page, results: [] as SettingMatch[] }));
  const bySection = new Map(groups.map((group) => [group.key, group]));
  const add = (section: SettingsSection, label: string, keywords = "", extra: Partial<SettingMatch> = {}) => {
    const page = bySection.get(section)!;
    const text = [page.label, label, keywords, extra.detail].join(" ").toLowerCase();
    if (words.every((word) => text.includes(word))) page.results.push({ section, label, target: label, ...extra });
  };
  add("general", "Opening a review", "inbox panel beside the list as a page history");
  add("general", "Mark read updates as done", "inbox on return after a day week filter");
  add("general", "Launch at login", "startup autostart sign in");
  add("general", `Show in ${TRAY}`, "startup menu bar tray icon waiting reviews");
  add("general", "Closing the window", "quit hide menu bar tray");
  add("general", "Quitting with agents or terminals running", "closing quit ask keep running stop");
  add("appearance", "Colour scheme", "color system dark light theme");
  add("appearance", "Dark theme");
  add("appearance", "Light theme");
  add("appearance", "Custom themes", "json folder new");
  add("appearance", "Text size", "font small default large");
  add("appearance", "Tables", "bordered lines striped");
  add("appearance", "Table width", "fit full width");
  add("appearance", "Element tiles", "chemical session names");
  add("notifications", "System notifications", "alerts enable");
  add("notifications", "Pause", "snooze silence");
  add("notifications", "Quiet hours", "schedule from until");
  add("notifications", "Sound", "play");
  add("notifications", "System", "permission settings authorization");
  for (const { kinds } of NOTIFICATION_KINDS) {
    for (const kind of kinds)
      add(
        "notifications",
        kind.label,
        [kind.description, kind.inbox && "inbox", kind.system && "system"].filter(Boolean).join(" "),
      );
  }
  add("notifications", "Muted projects and repositories", "mute unmute");
  for (const id of settings.inbox.muted_repos) {
    const name =
      projectsListing?.projects.find((p) => "project:" + p.id === id)?.name ?? (id === "-" ? "No repository" : id);
    add("notifications", name, "muted projects and repositories unmute", { target: "muted:" + id });
  }
  add("shortcuts", "Open Pinrail", "global keyboard hotkey");
  add("shortcuts", "It opens", "global shortcut oldest review inbox");
  for (const s of SHORTCUTS) add("shortcuts", s.what, s.keys.map((k) => k.join("")).join(" "), { detail: s.section });
  add("projects", "Workspaces", "default new workspace");
  const workspaces = projectsListing?.workspaces ?? [];
  for (const workspace of workspaces) {
    add("projects", workspace.name, "workspace default rename", {
      workspace: workspace.id,
      target: "workspace:" + workspace.id,
    });
    if (workspaces.length > 1)
      add("projects", "Notify when another workspace is selected", "notifications", {
        detail: workspace.name,
        workspace: workspace.id,
        target: "workspace-notify:" + workspace.id,
      });
  }
  add("projects", "Projects and repositories", "new project prefix move group");
  add("items", "Close a parent with its last sub-item", "done cancelled");
  add("items", "Fold done parents", "collapse sub-items");
  add("items", "Count sub-items at every level", "progress nested");
  add("terminal", "Renderer", "automatic libghostty xterm.js");
  if (isMac) add("terminal", "Option as Meta", "left right both esc");
  add("terminal", "Screen reader", "voiceover orca accessibility");
  add("terminal", "Let programs copy to the clipboard");
  add("terminal", "Open a session in", "sessions summary split view last used");
  add("terminal", "Open an agent you start in", "sessions summary split view new");
  add("browser", "Let agents open tabs", "testing");
  add("browser", "Connected browsers", "extension disconnect approve permissions remove pairing access");
  add("agents", "Connect your agents", "skill hooks disconnect");
  if (native) add("agents", "Connect agents automatically", "set up update skill hooks servers");
  for (const a of agents ?? []) {
    if (!a.found) continue;
    add("agents", a.name, "connect disconnect skill hooks", { target: `agent:${a.id}` });
    if (hasAgentSettings(a))
      add("agents", "Arguments", "start resume flags", { agent: a.id, detail: a.name, target: `args:${a.id}` });
  }
  add("running", "Running agents", "stop all terminal host", { target: "page:Running agents" });
  add("hosts", "Hosts", "add a host ssh servers remote machines", { target: "page:Hosts" });
  add("plugins", "Install", "catalog source");
  add("plugins", "Installed", "remove update");
  for (const p of plugins.values()) {
    const detail = p.title || p.name;
    add("plugins", detail, p.name, { target: `plugin:${p.name}` });
    add("plugins", `Notify for ${p.name}`, "notifications mute", { detail, target: `notify:${p.name}` });
    if (p.skill) add("plugins", `Skill of ${p.name}`, "agents", { detail, plugin: p.name, target: `skill:${p.name}` });
    if (!p.usable || !p.settings_schema) continue;
    for (const [key, prop] of Object.entries(p.settings_schema.properties)) {
      add(
        "plugins",
        prop.title ?? key,
        [p.name, key, prop.description, ...(prop.enum ?? []), ...(prop.oneOf ?? []).map((o) => o.title)].join(" "),
        { detail, plugin: p.name, target: `property:${p.name}:${key}` },
      );
    }
  }
  add("privacy", "Send usage data", "analytics telemetry");
  add("privacy", "Send crash reports", "telemetry errors");
  add("privacy", "What is sent", "telemetry data");
  add("privacy", "Feedback from agents", "report ask send automatically off");
  add("data", "Data directory", "folder storage location");
  add("data", "Server", "url localhost address");
  add("data", "Port", "server");
  add("data", "Keep reviews for", "history retention forever 30 90 days year");
  add("data", "Files sent with reviews", "history attachments storage");
  add("data", "Install the CLI", "command line pinrail");
  add("about", "Pinrail", "version what's new release notes");
  add("about", "Updates", "check download restart");
  add("about", "Check automatically", "updates download");
  add("about", "Plugins", "documentation writing");
  add("about", "License", "apache third-party notices");
  // Keep the sidebar order for ties, but put a direct label match
  // ahead of a match in a description (e.g. Port before crash reports).
  const rank = ({ label }: SettingMatch) => {
    const text = label.toLowerCase();
    return text === term ? 0 : text.startsWith(term) ? 1 : text.includes(term) ? 2 : 3;
  };
  const visible = groups.filter((g) => g.results.length);
  let count = 0;
  for (const group of visible) {
    count += group.results.length;
    group.results.sort((a, b) => rank(a) - rank(b));
  }
  visible.sort((a, b) => rank(a.results[0]) - rank(b.results[0]));
  return (
    <>
      <div role="status" className="settings-count">
        {count ? `${count} ${count === 1 ? "match" : "matches"}` : "No matching settings"}
      </div>
      {visible.map(({ key, label, results }) => (
        <div key={key} role="group" aria-label={label}>
          <h3>{label}</h3>
          {results.map((m) => (
            <button
              type="button"
              key={m.target}
              aria-current={selected?.section === key && selected.target === m.target ? "true" : undefined}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                onPick(m);
              }}
            >
              {m.detail && <small>{m.detail}</small>}
              {m.label}
            </button>
          ))}
        </div>
      ))}
    </>
  );
}

// Plugin details and agent cards can arrive after the page opens.
export function useSettingHighlight(body: RefObject<HTMLDivElement | null>, match: SettingMatch | null) {
  useLayoutEffect(() => {
    const root = body.current;
    if (!root || !match) return;
    let row: HTMLElement | null = null;
    const reveal = () => {
      row = root.querySelector<HTMLElement>(`[data-setting="${CSS.escape(match.target)}"]`);
      if (!row) return;
      observer.disconnect();
      const rect = row.getBoundingClientRect();
      const bounds = root.getBoundingClientRect();
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) row.scrollIntoView({ block: "center" });
      row.classList.add("setting-found");
    };
    const observer = new MutationObserver(reveal);
    observer.observe(root, { childList: true, subtree: true });
    reveal();
    // A disconnected agent or removed plugin may never produce a row.
    const timeout = window.setTimeout(() => observer.disconnect(), 10000);
    return () => {
      window.clearTimeout(timeout);
      observer.disconnect();
      row?.classList.remove("setting-found");
    };
  }, [body, match]);
}
