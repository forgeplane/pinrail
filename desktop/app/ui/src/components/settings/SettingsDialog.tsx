// The settings dialog: a rail of sections, each a page of groups. Every
// control applies as it changes; nothing to save. Esc closes.

import { ErrorBoundary } from "../ErrorBoundary";
import {
  ArrowLeft,
  Bell,
  Blocks,
  Bot,
  Database,
  FolderOpen,
  Globe,
  Inbox,
  Info,
  PanelTopClose,
  Power,
  Keyboard,
  LayoutGrid,
  ListChecks,
  Palette,
  Search,
  Settings2,
  Server,
  ShieldCheck,
  Activity,
  SquareTerminal,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Select } from "../Select";
import { api, inTauri } from "../../api/client";
import { size } from "../../lib/format";
import type { Info as ServerInfo } from "../../api/types";
import { GLOBAL_MODIFIERS, MOD, REVEAL, SHIFT, TRAY, combo, composing, isMac } from "../../lib/keys";
import { reviewPath } from "../../lib/url";
import { DEFAULT_GLOBAL_SHORTCUT, SHORTCUTS, SHORTCUT_SECTIONS } from "../../lib/shortcuts";
import { useSettings } from "../../state/settings";
import { Tooltip } from "../Tooltip";
import { Segmented, ShortcutRecorder, Toggle } from "./controls";
import { SettingsGroup, SettingsPage, SettingsRow } from "./layout";
import { AgentsSection } from "./AgentsSection";
import { BrowserSection } from "./BrowserSection";
import { NotificationsSection } from "./NotificationsSection";
import { ThemeRows } from "./ThemeRows";
import { CliRow } from "./CliRow";
import { UpdatesRows } from "./UpdatesRow";
import { PluginsSection } from "./PluginsSection";
import { PrivacySection } from "./PrivacySection";
import { TerminalSection } from "./TerminalSection";
import { RunningAgentsSection } from "./RunningAgentsSection";
import { ProjectsSection } from "./ProjectsSection";
import { HostsSection } from "./hosts/HostsSection";
import { useCopy } from "../../lib/useCopy";
import { SettingsResults, useSettingHighlight, type SettingMatch } from "./SettingsSearch";
import { useSlashSearch } from "../../lib/useSlashSearch";
import { SearchInput } from "../SearchInput";
import { Dialog } from "../Dialog";
import { overlayTitleBar } from "../../lib/native";

const SECTION_GROUPS = [
  {
    title: "Preferences",
    sections: [
      { key: "general", label: "General", icon: <Settings2 size={15} /> },
      { key: "appearance", label: "Appearance", icon: <Palette size={15} /> },
      { key: "notifications", label: "Notifications", icon: <Bell size={15} /> },
      { key: "shortcuts", label: "Shortcuts", icon: <Keyboard size={15} /> },
    ],
  },
  {
    title: "Workspace",
    sections: [
      { key: "projects", label: "Projects", icon: <LayoutGrid size={15} /> },
      { key: "items", label: "Work items", icon: <ListChecks size={15} /> },
      { key: "terminal", label: "Terminal", icon: <SquareTerminal size={15} /> },
      { key: "browser", label: "Browser", icon: <Globe size={15} /> },
    ],
  },
  {
    title: "Agents & tools",
    sections: [
      { key: "agents", label: "Agents", icon: <Bot size={15} /> },
      { key: "running", label: "Running agents", icon: <Activity size={15} /> },
      { key: "hosts", label: "Hosts", icon: <Server size={15} /> },
      { key: "plugins", label: "Plugins", icon: <Blocks size={15} /> },
    ],
  },
  {
    title: "System",
    sections: [
      { key: "privacy", label: "Privacy", icon: <ShieldCheck size={15} /> },
      { key: "data", label: "Data", icon: <Database size={15} /> },
      { key: "about", label: "About", icon: <Info size={15} /> },
    ],
  },
] as const;

const PAGES = SECTION_GROUPS.flatMap((group) => [...group.sections]);
export type SettingsSection = (typeof SECTION_GROUPS)[number]["sections"][number]["key"];

/** What each choice for quitting with agents running does. */
const QUIT_CHOICES = {
  ask: "Pinrail asks whether to stop agents and terminal programs or keep them running.",
  keep: "The agents and the terminals keep running after Pinrail quits. You can open them again when you reopen Pinrail.",
  stop: "Pinrail stops the agents and closes every terminal, then quits.",
} as const;

/** The port, committed on Enter or blur when it is a port and it changed. */
function PortField({ value, onChange }: { value: number; onChange: (port: number) => void }) {
  const [text, setText] = useState(String(value));
  // a port changed elsewhere replaces what the field shows
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setText(String(value));
  }
  const commit = () => {
    const port = parseInt(text, 10);
    if (Number.isNaN(port) || port < 1024 || port > 65535) {
      setText(String(value));
      return;
    }
    if (port !== value) onChange(port);
  };
  return (
    <input
      className="settings-input"
      type="number"
      aria-label="Port"
      min={1024}
      max={65535}
      step={1}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && !composing(e) && commit()}
    />
  );
}

/** The shortcut as the app registered it; null in a browser. */
type ShortcutState = { shortcut: string; error: string | null };

function useShortcutState(open: boolean): ShortcutState | null {
  const [state, setState] = useState<ShortcutState | null>(null);
  useEffect(() => {
    if (!open || !inTauri()) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    (async () => {
      const [{ invoke }, { listen }] = await Promise.all([
        import("@tauri-apps/api/core"),
        import("@tauri-apps/api/event"),
      ]);
      invoke<ShortcutState>("shortcut_state")
        .then((s) => !cancelled && setState(s))
        .catch(() => {});
      const unlisten = await listen<ShortcutState>("pinrail:shortcut", (e) => setState(e.payload));
      if (cancelled) unlisten();
      else stop = unlisten;
    })();
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [open]);
  return state;
}

const describeShortcut = (state: ShortcutState | null, wanted: string) => {
  if (!inTauri()) return "Registered by the app";
  if (!state || state.shortcut !== wanted) return undefined;
  return state.error ? `Not registered: ${state.error}` : undefined;
};

const Keys = ({ keys }: { keys: string[][] }) => (
  <span className="settings-keys">
    {keys.map((combo, i) => (
      <span key={i} className="settings-combo">
        {combo.map((k, j) => (
          <kbd key={j}>{k}</kbd>
        ))}
      </span>
    ))}
  </span>
);

export function SettingsDialog({
  open,
  section,
  plugin,
  newProject = false,
  onNewProjectStarted,
  onSection,
  onClose,
  onWhatsNew,
}: {
  open: boolean;
  section: SettingsSection;
  plugin?: string | null;
  /** the Projects section opens with the form for a new project */
  newProject?: boolean;
  onNewProjectStarted?: () => void;
  onSection: (s: SettingsSection) => void;
  onClose: () => void;
  /** opens the newest release's notes, when there are some */
  onWhatsNew?: () => void;
}) {
  const navigate = useNavigate();
  const { settings, update, native } = useSettings();
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const { state: copied, copy } = useCopy(1200);
  const [noticesError, setNoticesError] = useState<string | null>(null);
  const openNotices = () => {
    setNoticesError(null);
    import("@tauri-apps/api/core")
      .then(({ invoke }) => invoke("open_notices"))
      .catch((e) => setNoticesError(String(e)));
  };
  const shortcut = useShortcutState(open);
  // the section it opens on has the focus, as when it opens on Plugins
  const current = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  useSlashSearch(search, { inDialog: true });
  const results = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [match, setMatch] = useState<SettingMatch | null>(null);
  const searching = !!query.trim();
  useSettingHighlight(body, open && section === match?.section ? match : null);
  if (!open && (query || match)) {
    setQuery("");
    setMatch(null);
  }
  useEffect(() => {
    results.current?.scrollTo(0, 0);
  }, [query]);

  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [searching, section]);

  const clearSearch = () => {
    setQuery("");
    setMatch(null);
    search.current?.focus();
  };

  const pick = (result: SettingMatch) => {
    // Each pick asks the page to reveal the row again, even for the same result.
    setMatch({ ...result });
    onSection(result.section);
  };

  useEffect(() => {
    if (!open) return;
    api
      .info()
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [open]);

  if (!open) return null;

  const copyUrl = () => {
    if (info) void copy(`http://127.0.0.1:${info.port}`);
  };

  return (
    <Dialog
      label="Settings"
      plain
      // a page that fills the window, over the app, with a bar to go back
      className={`settings ${overlayTitleBar ? "has-overlay-bar" : ""}`}
      backdropClass="settings-backdrop"
      closeOnBackdrop={false}
      initialFocus={current}
      onClose={onClose}
      // Esc while recording a shortcut is the recorder's, with a menu open
      // it closes the menu, in the install panel it clears the source or
      // closes the menu first, and in a form of the Projects section it
      // cancels the form. In a server's login it goes to the terminal
      closeOnEscape={(event) => {
        if (query && search.current?.closest("nav")?.contains(event.target as Node)) {
          event.preventDefault();
          event.stopPropagation();
          clearSearch();
          return false;
        }
        return (
          !document.querySelector(".shortcut-recorder.is-recording") &&
          !document.querySelector(".menu-popup") &&
          !document.querySelector(".project-form, .prefix-edit") &&
          !document.activeElement?.closest(".host-login-terminal") &&
          !document.activeElement?.matches("[data-install-source]:not(:placeholder-shown), .install-menu *")
        );
      }}
    >
      <header className="app-topbar settings-topbar" data-tauri-drag-region>
        <Tooltip label="Back to the app" keys={["Esc"]}>
          <button type="button" className="bar-button topbar-leave" onClick={onClose}>
            <ArrowLeft size={16} aria-hidden="true" />
            Back to the app
          </button>
        </Tooltip>
        <span className="topbar-title">Settings</span>
      </header>
      <nav className="settings-rail" aria-label="Settings sections">
        <div className="settings-search">
          <label
            onKeyDown={(event) => {
              if (!searching || composing(event)) return;
              const first = results.current?.querySelector("button");
              if (!first) return;
              if (event.key === "Enter") first.click();
              else if (event.key === "ArrowDown") first.focus();
              else return;
              event.preventDefault();
            }}
          >
            <Search size={16} strokeWidth={1.8} aria-hidden="true" />
            <SearchInput
              ref={search}
              label="Search settings"
              placeholder="Search"
              value={query}
              onChange={(value) => {
                setMatch(null);
                setQuery(value);
              }}
            />
          </label>
          {query ? (
            <button type="button" aria-label="Clear search" onClick={clearSearch}>
              <X size={14} aria-hidden="true" />
            </button>
          ) : (
            <kbd aria-hidden="true">/</kbd>
          )}
        </div>
        {searching ? (
          <div
            ref={results}
            className="settings-results"
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
              const i = buttons.indexOf(event.target as HTMLButtonElement);
              if (i < 0) return;
              event.preventDefault();
              if (event.key === "ArrowDown") buttons[i + 1]?.focus();
              else (buttons[i - 1] ?? search.current)?.focus();
            }}
          >
            <SettingsResults selected={match} query={query} pages={PAGES} native={native} onPick={pick} />
          </div>
        ) : (
          <div className="settings-links">
            {SECTION_GROUPS.map(({ title, sections }) => (
              <div key={title} role="group" aria-label={title}>
                <h3>{title}</h3>
                {sections.map((s) => (
                  <button
                    key={s.key}
                    ref={section === s.key ? current : undefined}
                    type="button"
                    aria-current={section === s.key ? "page" : undefined}
                    onClick={() => {
                      setMatch(null);
                      setQuery("");
                      onSection(s.key);
                    }}
                  >
                    {s.icon}
                    {s.label}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </nav>
      <div ref={body} className="settings-body" data-section={section} data-testid="settings-body">
        {/* a section that fails to render says so, and the others stay usable */}
        <ErrorBoundary resetKey={section}>
          {section === "general" ? (
            <SettingsPage title="General">
              <SettingsGroup caption="Inbox" icon={<Inbox size={16} />}>
                <SettingsRow
                  label="Opening a review"
                  description={
                    settings.inbox.open_in === "page"
                      ? "A review opens as a page of its own."
                      : "The inbox or history stays visible beside the review."
                  }
                >
                  <Segmented
                    label="Opening a review"
                    value={settings.inbox.open_in}
                    onChange={(v) => update({ inbox: { open_in: v } })}
                    options={[
                      { value: "panel", label: "Beside the list" },
                      { value: "page", label: "As a page" },
                    ]}
                  />
                </SettingsRow>
                <SettingsRow
                  label="Mark read updates as done"
                  description={`Read updates are marked done ${
                    {
                      return: "when you return to the inbox",
                      day: "a day after their last change",
                      week: "a week after their last change",
                    }[settings.inbox.done_read]
                  }. To see them, turn on Show done in the Filter menu.`}
                >
                  <Segmented
                    label="Mark read updates as done"
                    value={settings.inbox.done_read}
                    onChange={(v) => update({ inbox: { done_read: v } })}
                    options={[
                      { value: "return", label: "On return" },
                      { value: "day", label: "After a day" },
                      { value: "week", label: "After a week" },
                    ]}
                  />
                </SettingsRow>
              </SettingsGroup>
              <SettingsGroup caption={isMac ? "Startup and menu bar" : "Startup and tray"} icon={<Power size={16} />}>
                <SettingsRow
                  label="Launch at login"
                  description={`Start Pinrail in ${TRAY} when you sign in.`}
                  note={native ? undefined : "Only in the app"}
                >
                  <Toggle
                    label="Launch at login"
                    checked={settings.autostart === true}
                    disabled={!native || settings.autostart === null}
                    onChange={(v) => update({ autostart: v })}
                  />
                </SettingsRow>
                <SettingsRow
                  label={`Show in ${TRAY}`}
                  description="See how many reviews are waiting and open them from the menu."
                  note={native ? undefined : "Only in the app"}
                >
                  <Toggle
                    label={`Show in ${TRAY}`}
                    checked={settings.menu_bar_icon}
                    disabled={!native}
                    onChange={(v) => update({ menu_bar_icon: v })}
                  />
                </SettingsRow>
              </SettingsGroup>
              <SettingsGroup caption="Closing and quitting" icon={<PanelTopClose size={16} />}>
                <SettingsRow
                  label="Closing the window"
                  description={
                    settings.close_window === "quit"
                      ? "Quits Pinrail and removes its icon."
                      : `Hides the window. Pinrail stays in ${TRAY} until you quit it.`
                  }
                >
                  <Segmented
                    label="Closing the window"
                    value={settings.close_window}
                    onChange={(v) => update({ close_window: v })}
                    options={[
                      { value: "hide", label: `Hide to ${TRAY}` },
                      { value: "quit", label: "Quit" },
                    ]}
                  />
                </SettingsRow>
                <SettingsRow
                  label="Quitting with agents or terminals running"
                  description={QUIT_CHOICES[settings.runtime.on_quit]}
                >
                  <Segmented
                    label="Quitting with agents or terminals running"
                    value={settings.runtime.on_quit}
                    onChange={(v) => update({ runtime: { on_quit: v } })}
                    options={[
                      { value: "ask", label: "Ask" },
                      { value: "keep", label: "Keep them running" },
                      { value: "stop", label: "Stop them" },
                    ]}
                  />
                </SettingsRow>
              </SettingsGroup>
            </SettingsPage>
          ) : null}

          {section === "notifications" ? <NotificationsSection open={open} /> : null}

          {section === "items" ? (
            <SettingsPage title="Work items">
              <SettingsGroup>
                <SettingsRow
                  label="Close a parent with its last sub-item"
                  description="When its last open sub-item is done or cancelled, and at least one is done, a work item is done too, unless someone works on it or something of it waits for you."
                >
                  <Toggle
                    label="Close a parent with its last sub-item"
                    checked={settings.items.close_parents}
                    onChange={(v) => update({ items: { close_parents: v } })}
                  />
                </SettingsRow>
                <SettingsRow
                  label="Fold done parents"
                  description="On the Work items page, a done or cancelled work item starts with its sub-items folded. You can still unfold it."
                >
                  <Toggle
                    label="Fold done parents"
                    checked={settings.items.fold_closed}
                    onChange={(v) => update({ items: { fold_closed: v } })}
                  />
                </SettingsRow>
                <SettingsRow
                  label="Count sub-items at every level"
                  description="On the Work items page, a parent's progress counts every work item under it, at any depth, not only its own sub-items. The item's panel shows both."
                >
                  <Toggle
                    label="Count sub-items at every level"
                    checked={settings.items.count_nested}
                    onChange={(v) => update({ items: { count_nested: v } })}
                  />
                </SettingsRow>
              </SettingsGroup>
            </SettingsPage>
          ) : null}
          {section === "terminal" ? <TerminalSection /> : null}
          {section === "running" ? (
            <SettingsPage title="Running agents">
              <RunningAgentsSection open={open} onClose={onClose} />
            </SettingsPage>
          ) : null}
          {section === "hosts" ? (
            <SettingsPage title="Hosts">
              <HostsSection open={open} />
            </SettingsPage>
          ) : null}
          {section === "appearance" ? (
            <SettingsPage title="Appearance">
              <SettingsGroup>
                <SettingsRow
                  label="Colour scheme"
                  description={`System follows your computer's setting. ${combo(MOD, SHIFT, "L")} switches between dark and light.`}
                >
                  <Segmented
                    label="Colour scheme"
                    value={settings.appearance.theme}
                    onChange={(v) => update({ appearance: { theme: v } })}
                    options={[
                      { value: "system", label: "System" },
                      { value: "dark", label: "Dark" },
                      { value: "light", label: "Light" },
                    ]}
                  />
                </SettingsRow>
                <ThemeRows />
                <SettingsRow label="Text size" description="The size of the interface; plugin views keep their own">
                  <Segmented
                    label="Text size"
                    value={settings.appearance.text_size}
                    onChange={(v) => update({ appearance: { text_size: v } })}
                    options={[
                      { value: "small", label: "Small" },
                      { value: "default", label: "Default" },
                      { value: "large", label: "Large" },
                    ]}
                  />
                </SettingsRow>
                <SettingsRow label="Tables" description="How tables look in messages, notes and work item descriptions">
                  <Segmented
                    label="Tables"
                    value={settings.appearance.tables}
                    onChange={(v) => update({ appearance: { tables: v } })}
                    options={[
                      { value: "bordered", label: "Bordered" },
                      { value: "lines", label: "Lines" },
                      { value: "striped", label: "Striped" },
                    ]}
                  />
                </SettingsRow>
                <SettingsRow
                  label="Table width"
                  description="Fit each table to its content, or stretch it across the text"
                >
                  <Segmented
                    label="Table width"
                    value={settings.appearance.table_width}
                    onChange={(v) => update({ appearance: { table_width: v } })}
                    options={[
                      { value: "fit", label: "Fit" },
                      { value: "full", label: "Full width" },
                    ]}
                  />
                </SettingsRow>
                <SettingsRow label="Element tiles" description="Show the chemical element each session is named after">
                  <Toggle
                    label="Element tiles"
                    checked={settings.appearance.element_tiles}
                    onChange={(v) => update({ appearance: { element_tiles: v } })}
                  />
                </SettingsRow>
              </SettingsGroup>
            </SettingsPage>
          ) : null}

          {section === "shortcuts" ? (
            <SettingsPage title="Shortcuts">
              <SettingsGroup caption="Anywhere on your computer">
                <SettingsRow
                  label="Open Pinrail"
                  description={`Click the keys and press a new combination; it needs ${GLOBAL_MODIFIERS}`}
                  note={describeShortcut(shortcut, settings.shortcut.global)}
                >
                  <ShortcutRecorder
                    label="Global shortcut"
                    value={settings.shortcut.global}
                    onChange={(v) => update({ shortcut: { global: v } })}
                  />
                  {settings.shortcut.global !== DEFAULT_GLOBAL_SHORTCUT ? (
                    <button
                      type="button"
                      className="chrome-button settings-reset"
                      onClick={() => update({ shortcut: { global: DEFAULT_GLOBAL_SHORTCUT } })}
                    >
                      Reset
                    </button>
                  ) : null}
                </SettingsRow>
                <SettingsRow
                  label="It opens"
                  description={
                    settings.shortcut.global_opens === "inbox"
                      ? "The inbox, whatever is pending"
                      : "The oldest pending review, or the inbox when nothing is pending"
                  }
                >
                  <Segmented
                    label="The shortcut opens"
                    value={settings.shortcut.global_opens}
                    onChange={(v) => update({ shortcut: { global_opens: v } })}
                    options={[
                      { value: "oldest", label: "Oldest review" },
                      { value: "inbox", label: "Inbox" },
                    ]}
                  />
                </SettingsRow>
              </SettingsGroup>
              {SHORTCUT_SECTIONS.map((section) => (
                <SettingsGroup key={section} caption={`In the app: ${section}`}>
                  {SHORTCUTS.filter((s) => s.section === section).map((s) => (
                    <SettingsRow key={s.what} label={s.what}>
                      <Keys keys={s.keys} />
                    </SettingsRow>
                  ))}
                </SettingsGroup>
              ))}
            </SettingsPage>
          ) : null}

          {section === "agents" ? (
            <SettingsPage title="Agents">
              <AgentsSection focus={match} open={open && section === "agents"} />
            </SettingsPage>
          ) : null}

          {section === "projects" ? (
            <ProjectsSection focus={match} startNew={newProject} onStarted={onNewProjectStarted ?? (() => {})} />
          ) : null}

          {section === "browser" ? <BrowserSection /> : null}

          {section === "plugins" ? (
            <PluginsSection
              focus={match?.plugin ? match : (plugin ?? null)}
              onOpenReview={(id) => {
                onClose();
                navigate(reviewPath(id, settings.inbox.open_in));
              }}
            />
          ) : null}

          {section === "data" ? (
            <SettingsPage title="Data">
              <SettingsGroup caption="Where things are">
                <SettingsRow
                  label="Data directory"
                  description={<span className="mono">{info?.data_dir ?? "…"}</span>}
                  note="The database, the settings file, and under plugins/ the installed copies, build logs and scratch"
                >
                  {native ? (
                    <Tooltip label={REVEAL}>
                      <button
                        type="button"
                        className="bar-button"
                        aria-label="Reveal the data directory"
                        disabled={!info}
                        onClick={() =>
                          info &&
                          import("@tauri-apps/plugin-opener").then(({ revealItemInDir }) =>
                            revealItemInDir(info.data_dir).catch(() => {}),
                          )
                        }
                      >
                        <FolderOpen size={15} />
                      </button>
                    </Tooltip>
                  ) : null}
                </SettingsRow>
                <SettingsRow
                  label="Server"
                  description={info ? <span className="mono">http://127.0.0.1:{info.port}</span> : "…"}
                >
                  <button type="button" className="chrome-button" onClick={copyUrl} disabled={!info}>
                    {copied === "done" ? "Copied" : "Copy URL"}
                  </button>
                </SettingsRow>
                <SettingsRow
                  label="Port"
                  description="Where the server listens for the CLI and the agents"
                  note={
                    info && settings.port !== info.port ? (
                      <span>
                        Takes effect when Pinrail starts next; until then the server stays on {info.port}. The CLI
                        follows either.
                      </span>
                    ) : undefined
                  }
                >
                  <PortField value={settings.port} onChange={(port) => update({ port })} />
                </SettingsRow>
              </SettingsGroup>
              <SettingsGroup caption="History">
                <SettingsRow
                  label="Keep reviews for"
                  description="Decided, withdrawn, discarded and expired reviews older than this are removed; pending ones stay"
                >
                  <Select
                    label="Keep reviews for"
                    value={settings.history.keep_days === null ? "forever" : String(settings.history.keep_days)}
                    options={[
                      { value: "forever", label: "Forever" },
                      { value: "30", label: "30 days" },
                      { value: "90", label: "90 days" },
                      { value: "365", label: "A year" },
                    ]}
                    onChange={(v) => update({ history: { keep_days: v === "forever" ? null : Number(v) } })}
                  />
                </SettingsRow>
                <SettingsRow
                  label="Files sent with reviews"
                  description={
                    info?.attachments ? (
                      <span data-testid="attachment-totals">
                        {info.attachments.count === 0
                          ? "None stored"
                          : `${info.attachments.count} file${info.attachments.count === 1 ? "" : "s"}, ${size(info.attachments.bytes)}. They go with their reviews`}
                      </span>
                    ) : (
                      "…"
                    )
                  }
                />
              </SettingsGroup>
              <SettingsGroup caption="Command line">
                <CliRow open={open && section === "data"} />
              </SettingsGroup>
            </SettingsPage>
          ) : null}

          {section === "privacy" ? <PrivacySection /> : null}

          {section === "about" ? (
            <SettingsPage title="About">
              <SettingsGroup>
                <SettingsRow
                  label="Pinrail"
                  description={
                    info
                      ? `Version ${info.version} · server started ${new Date(info.started_at).toLocaleString()}`
                      : "…"
                  }
                >
                  {onWhatsNew ? (
                    <button type="button" className="chrome-button" onClick={onWhatsNew}>
                      What's new
                    </button>
                  ) : null}
                </SettingsRow>
                <UpdatesRows />
                <SettingsRow label="Plugins" description="To write your own, see pinrail.dev/docs/building/writing" />
                <SettingsRow label="License" description="Apache License 2.0" note={noticesError ?? undefined}>
                  {native ? (
                    <button type="button" className="chrome-button" onClick={openNotices}>
                      Third-party notices
                    </button>
                  ) : null}
                </SettingsRow>
              </SettingsGroup>
            </SettingsPage>
          ) : null}
        </ErrorBoundary>
      </div>
    </Dialog>
  );
}
