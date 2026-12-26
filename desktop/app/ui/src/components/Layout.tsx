import {
  ArrowLeft,
  Atom,
  ArrowRight,
  Ban,
  Blocks,
  Hand,
  History,
  Inbox,
  Keyboard,
  LayoutGrid,
  ListChecks,
  ListPlus,
  SquarePen,
  MessageSquare,
  Moon,
  PanelBottom,
  PanelLeft,
  Settings,
  SquareTerminal,
  Sparkles,
  Sun,
  SunMoon,
  Palette,
  ArrowRightLeft,
  Trash2,
  type LucideIcon,
  Layers,
} from "lucide-react";
import { pageLink } from "../lib/pageMemory";
import { useScrollMemory } from "../lib/useScrollMemory";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { sendFeedback } from "../api/client";
import { closeWindow, overlayTitleBar } from "../lib/native";
import { CommandPalette, type Filter, type PaletteAction } from "./CommandPalette";
import { SettingsDialog, type SettingsSection } from "./settings/SettingsDialog";
import { Toasts } from "./Toasts";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { FeedbackDialog, rememberFeedbackEmail, type FeedbackDraft } from "./FeedbackDialog";
import { MOD, SHIFT, modalOpen, isTyping, isMac } from "../lib/keys";
import { useWorkspace, workspaceKey } from "../state/workspace";
import { QuickAddDialog } from "./QuickAddDialog";
import { NEW_SESSION_PATH, type NewSessionInitial } from "./NewSession";
import { HISTORY_PATH, Sidebar, useSidebarWidth } from "./Sidebar";
import { useWelcome } from "./useWelcome";
import { useWhatsNew } from "./useWhatsNew";
import { useAppCommands, type CommandRun } from "./useAppCommands";
import { command, type CommandId } from "../lib/commands";
import { reviewPath, reviewShown } from "../lib/url";
import { usePendingNow, useProjects } from "../state/live";
import { useToast } from "../state/toasts";
import { useSettings } from "../state/settings";
import { useTopBarContent } from "../state/topbar";
import { toggleTheme, useTheme } from "../lib/theme";
import { chooseTheme, chosenTheme } from "../lib/themes";
import { Tooltip } from "./Tooltip";
import { SetupDialog } from "./welcome/SetupDialog";
import { WhatsNewDialog } from "./WhatsNewDialog";
import { QuitAsk } from "./QuitDialog";
import { BrowserPairingAsk } from "./BrowserPairingAsk";
import { useLatest } from "../lib/useLatest";
import { TerminalPanel, terminalPanelArea, useTerminalPanelHeight } from "./terminal/TerminalPanel";
import { useShells } from "./terminal/useShells";

// On macOS the window has no title bar of its own: the traffic lights sit
// over the sidebar's first row and the bars are the drag handles.

/** The pages that take the whole window, with no sidebar: their bar has a
 *  link back to the page they were opened from. */
const FULL_PAGES: Record<string, string> = { "/elements": "Periodic table" };

const pageTitle = (path: string) =>
  path === "/"
    ? "Inbox"
    : path === "/sessions/new"
      ? "New session"
      : path.startsWith("/sessions/")
        ? "Session"
        : path.startsWith("/sessions")
          ? "Sessions"
          : path.startsWith("/items")
            ? "Work items"
            : "Review";

export function Layout({ children }: { children: ReactNode }) {
  const pendingNow = usePendingNow();
  const { namedProjects } = useProjects();
  const workspace = useWorkspace();
  // ⌃1 to ⌃9 select the workspaces in their order, and ⌃0 All workspaces
  const workspaceNow = useLatest(workspace);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const n = workspaceKey(event, isMac);
      if (n === null || event.defaultPrevented) return;
      const { workspaces, select } = workspaceNow.current;
      if (n === 0) select(null);
      else if (workspaces[n - 1]) select(workspaces[n - 1].id);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [workspaceNow]);
  const location = useLocation();
  // the element the pages scroll in
  const main = useRef<HTMLElement>(null);
  useScrollMemory(main);
  const navigate = useNavigate();
  const theme = useTheme();
  const topbar = useTopBarContent();
  const [help, setHelp] = useState(false);
  const [feedback, setFeedback] = useState(false);
  // a report that was not sent, to open the dialog again with
  const [unsent, setUnsent] = useState<{ draft: FeedbackDraft; reason: string } | null>(null);
  const feedbackOpen = useLatest(feedback);
  const toast = useToast();
  // the palette, by the filter it opened on, and the presses of the
  // Sessions key while it is open
  const [palette, setPalette] = useState<false | Filter>(false);
  const [paletteNext, setPaletteNext] = useState(0);
  const paletteOpen = useLatest(palette);
  // each opening is a new palette, also one opened from the palette itself
  const [paletteOpenings, setPaletteOpenings] = useState(0);
  const openPalette = (filter: Filter) => {
    setPaletteNext(0);
    setPaletteOpenings((n) => n + 1);
    setPalette(filter);
  };
  // ⌘⇧C adds a work item: in a dialog, or on the Work items page in its own
  // quick add
  const [quickAdd, setQuickAdd] = useState(false);
  const onItemsPage = useLatest(location.pathname === "/items");
  const startQuickAdd = useCallback(() => {
    if (onItemsPage.current) window.dispatchEvent(new CustomEvent("pinrail:quick-add"));
    else setQuickAdd(true);
  }, [onItemsPage]);
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [settingsPlugin, setSettingsPlugin] = useState<string | null>(null);
  // the Projects section opens with the form for a new project
  const [newProject, setNewProject] = useState(false);
  const newProjectStarted = useCallback(() => setNewProject(false), []);
  // a page opens a section of the settings with an event, as the project
  // filters' Manage projects… does, and keeps its own address
  useEffect(() => {
    const open = (event: Event) => setSettings((event as CustomEvent<SettingsSection>).detail);
    window.addEventListener("pinrail:settings", open);
    return () => window.removeEventListener("pinrail:settings", open);
  }, []);
  const { settings: prefs, themes, update, loaded } = useSettings();
  // ⌘N opens the New session page, while the agent runtime is on; a run
  // to edit and start again asks for it with an event, with what it opens with
  useEffect(() => {
    const open = (event: Event) => {
      // as from a server's page in Settings
      setSettings(null);
      navigate(NEW_SESSION_PATH, { state: { start: (event as CustomEvent<NewSessionInitial | undefined>).detail } });
    };
    window.addEventListener("pinrail:start-agent", open);
    return () => window.removeEventListener("pinrail:start-agent", open);
  }, [navigate]);
  const sidebar = prefs.sidebar.open;
  const toggleSidebar = useCallback(() => update((s) => ({ sidebar: { open: !s.sidebar.open } })), [update]);
  const sidebarButton = (
    <Tooltip label={sidebar ? "Hide sidebar" : "Show sidebar"} keys={[MOD, "B"]}>
      <button
        type="button"
        className="bar-button"
        onClick={toggleSidebar}
        aria-label={sidebar ? "Hide sidebar" : "Show sidebar"}
      >
        <PanelLeft size={16} />
      </button>
    </Tooltip>
  );

  const { whatsNew, latest, openWhatsNew, openWhatsNewRef, closeWhatsNew, openFromWhatsNew } = useWhatsNew({
    onSettings: (section) => setSettings(section),
  });

  const { welcome, openWelcome, closeWelcome } = useWelcome();

  // a link to /plugins lands in the settings section
  useEffect(() => {
    const state = location.state as { settings?: SettingsSection; plugin?: string } | null;
    if (state?.settings) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a request that a navigation carries, taken once
      setSettings(state.settings);
      setSettingsPlugin(state.plugin ?? null);
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.state, location.pathname, navigate]);

  // The reviews waiting, oldest first, the order the global shortcut uses;
  // kept in a ref so the key handler below sees the current list.
  // the review shown, on its own page or in the inbox's side panel
  const shown = reviewShown(location.pathname, location.search);
  const shownRef = useLatest(reviewShown(location.pathname, location.search));
  const openInRef = useLatest(prefs.inbox.open_in);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") {
        setHelp(false);
        // Esc leaves a page's search field, keeping what was typed, so
        // the page's keys act again; a dialog's field has its own Esc
        const field = event.target as HTMLElement | null;
        if (field?.matches?.('input[type="search"]') && !field.closest('[role="dialog"]')) {
          // the browser would empty the field: the search stays, to move through its results
          event.preventDefault();
          field.blur();
        }
        return;
      }
      if (isTyping(event.target)) return;
      if (event.key === "?") {
        // the key must not land in the dialog's search field
        event.preventDefault();
        setHelp((h) => !h);
      }
    };
    const onThemeToggle = (event: Event) =>
      update({ appearance: { theme: (event as CustomEvent<"dark" | "light">).detail } });
    window.addEventListener("keydown", onKey);
    window.addEventListener("pinrail:theme-toggle", onThemeToggle);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pinrail:theme-toggle", onThemeToggle);
    };
  }, [update]);

  const panelHeight = useTerminalPanelHeight();
  const terminals = useShells(() => terminalPanelArea(main.current, panelHeight.height));

  /** ⌥↓ and ⌥↑ walk the waiting reviews from wherever you are, in a circle;
   *  the inbox handles them itself while a review is open in its side
   *  panel. Nothing happens, and the keys keep their use, when none waits,
   *  in a text field, where they move the caret, or with a dialog open. */
  const walkWaiting = (by: 1 | -1) => {
    const list = [...pendingNow.current].sort(
      (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );
    if (!list.length || isTyping(document.activeElement) || modalOpen()) return false;
    const at = list.findIndex((r) => r.id === shownRef.current);
    const next = at < 0 ? (by > 0 ? 0 : list.length - 1) : (at + by + list.length) % list.length;
    navigate(reviewPath(list[next].id, openInRef.current));
  };
  const runs: Partial<Record<CommandId, CommandRun>> = {
    search: () => (paletteOpen.current ? setPalette(false) : openPalette("all")),
    "go-session": () => {
      if (paletteOpen.current) setPaletteNext((n) => n + 1);
      else if (!modalOpen()) openPalette("sessions");
      else return false;
    },
    "go-inbox": () => void navigate(pageLink("/")),
    "go-sessions": () => void navigate(pageLink("/sessions")),
    "go-items": () => void navigate(pageLink("/items")),
    "go-projects": () => setSettings("projects"),
    "go-history": () => void navigate(HISTORY_PATH),
    "go-plugins": () => setSettings("plugins"),
    "next-waiting": () => walkWaiting(1),
    "previous-waiting": () => walkWaiting(-1),
    "add-item": () => {
      if (!modalOpen()) startQuickAdd();
    },
    "start-agent": () => {
      if (!modalOpen()) navigate(NEW_SESSION_PATH);
    },
    settings: () => setSettings((s) => (s ? null : "general")),
    "toggle-theme": () => void toggleTheme(),
    "toggle-sidebar": () => void toggleSidebar(),
    "toggle-terminals": () => {
      if (!modalOpen()) terminals.toggle();
    },
    "new-terminal": () => {
      if (!modalOpen()) void terminals.create();
    },
    "previous-terminal": () => (modalOpen() ? false : terminals.step(-1)),
    "next-terminal": () => (modalOpen() ? false : terminals.step(1)),
    "close-terminal": () => {
      if (terminals.active && terminals.inPanel()) void terminals.close(terminals.active);
      else if (isMac) void closeWindow();
      else return false;
    },
    back: () => void navigate(-1),
    forward: () => void navigate(1),
    shortcuts: () => setHelp(true),
    "whats-new": () => openWhatsNewRef.current(),
    feedback: () => setFeedback(true),
  };
  useAppCommands(runs);
  /** A palette entry for a command of the table: its label and keys. */
  const fromCommand = (id: CommandId, icon: LucideIcon): PaletteAction => {
    const c = command(id);
    return { id, label: c.label ?? id, keys: c.keys?.[0], icon, run: () => void runs[id]?.() };
  };

  const actions: PaletteAction[] = [
    { ...fromCommand("go-session", ArrowRightLeft), run: () => openPalette("sessions") },
    fromCommand("go-inbox", Inbox),
    {
      id: "oldest",
      label: "Open the oldest pending review",
      icon: Inbox,
      run: () => {
        const pending = pendingNow.current;
        const oldest = pending[pending.length - 1];
        navigate(oldest ? reviewPath(oldest.id, prefs.inbox.open_in) : "/");
      },
    },
    fromCommand("go-history", History),
    fromCommand("go-items", ListChecks),
    { ...fromCommand("add-item", ListPlus), run: startQuickAdd },
    fromCommand("start-agent", SquarePen),
    fromCommand("go-projects", LayoutGrid),
    {
      id: "new-project",
      label: "New project…",
      icon: LayoutGrid,
      run: () => {
        setSettings("projects");
        setNewProject(true);
      },
    },
    // each project, to see what waits in it
    ...namedProjects.map<PaletteAction>((project) => ({
      id: `project-${project.id}`,
      label: `Show ${project.name} in the inbox`,
      icon: LayoutGrid,
      run: () => navigate(`/?project=${encodeURIComponent(project.id)}`),
    })),
    // each workspace, to switch to it
    ...workspace.workspaces
      .filter((w) => w.id !== workspace.selected?.id)
      .map<PaletteAction>((w) => ({
        id: `workspace-${w.id}`,
        label: `Switch to ${w.name}`,
        icon: Layers,
        run: () => workspace.select(w.id),
      })),
    ...(workspace.selected
      ? [{ id: "workspace-all", label: "Switch to all workspaces", icon: Layers, run: () => workspace.select(null) }]
      : []),
    fromCommand("go-plugins", Blocks),
    { id: "periodic-table", label: "Show the periodic table", icon: Atom, run: () => void navigate("/elements") },
    {
      ...fromCommand("toggle-theme", SunMoon),
      label: theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme",
    },
    ...themes.flatMap((entry) => {
      const scheme = entry.scheme;
      if (!scheme || entry.error) return [];
      const chosen = (of: "dark" | "light") =>
        chosenTheme(themes, of === "dark" ? prefs.appearance.dark_theme : prefs.appearance.light_theme, of)?.id ?? of;
      if (entry.id === chosen(theme)) return [];
      // the action above already switches to the other scheme's built-in theme
      if (scheme !== theme && entry.id === scheme && chosen(scheme) === scheme) return [];
      return [
        {
          id: `theme-${entry.id}`,
          label: `Switch to the ${entry.name} theme`,
          icon: Palette,
          run: () => void update(chooseTheme(entry.id, scheme, prefs.appearance.theme)),
        },
      ];
    }),
    { ...fromCommand("toggle-sidebar", PanelLeft), label: sidebar ? "Hide the sidebar" : "Show the sidebar" },
    { ...fromCommand("new-terminal", SquareTerminal), run: () => void terminals.create() },
    {
      ...fromCommand("toggle-terminals", PanelBottom),
      label: terminals.shown ? "Hide the terminals" : "Show the terminals",
      run: terminals.toggle,
    },
    fromCommand("shortcuts", Keyboard),
    fromCommand("settings", Settings),
    { id: "welcome", label: "Set up Pinrail", icon: Hand, run: openWelcome },
    ...(latest.length ? [fromCommand("whats-new", Sparkles)] : []),
    fromCommand("feedback", MessageSquare),
    ...(reviewShown(location.pathname, location.search)
      ? [
          {
            id: "discard",
            label: "Discard this review",
            keys: [MOD, "D"],
            icon: Ban,
            run: () => window.dispatchEvent(new Event("pinrail:discard")),
          },
          {
            id: "delete-review",
            label: "Delete this review…",
            icon: Trash2,
            run: () => window.dispatchEvent(new Event("pinrail:delete-review")),
          },
        ]
      : []),
  ];

  const sidebarWidth = useSidebarWidth();
  const fullPage = FULL_PAGES[location.pathname];
  // the page a full page was opened from, or the session list when it was
  // opened first, as after a reload
  const leaveFullPage = () => {
    if ((window.history.state as { idx?: number } | null)?.idx) void navigate(-1);
    else void navigate("/sessions");
  };

  // declared last, so it runs after the effects that listen for the app's
  // keys, here and in the page inside: from then on a key press is heard,
  // which the end-to-end tests wait for before they press one. The settings
  // are loaded by then too, such as where a review opens.
  useEffect(() => {
    if (loaded) document.documentElement.dataset.ready = "true";
  }, [loaded]);

  return (
    <div
      className={`app-frame ${overlayTitleBar ? "has-overlay-bar" : ""} ${sidebar && !fullPage ? "" : "sidebar-closed"}`}
      style={{ "--sidebar-width": `${sidebarWidth.width}px` } as CSSProperties}
    >
      {sidebar && !fullPage ? (
        <Sidebar
          width={sidebarWidth}
          toggle={sidebarButton}
          shown={shown}
          onSearch={() => openPalette("all")}
          onSettings={setSettings}
          onFeedback={() => setFeedback(true)}
        />
      ) : null}
      <div className="app-shell">
        <header className="app-topbar" data-tauri-drag-region data-testid="top-bar">
          {fullPage ? (
            <>
              <button type="button" className="bar-button topbar-leave" onClick={leaveFullPage}>
                <ArrowLeft size={16} aria-hidden="true" />
                Back to the app
              </button>
              <span className="topbar-title">{fullPage}</span>
            </>
          ) : (
            <>
              {sidebar ? null : sidebarButton}
              <span className="topbar-history">
                <Tooltip label="Back" keys={[MOD, "["]}>
                  <button type="button" className="bar-button" onClick={() => navigate(-1)} aria-label="Back">
                    <ArrowLeft size={16} />
                  </button>
                </Tooltip>
                <Tooltip label="Forward" keys={[MOD, "]"]}>
                  <button type="button" className="bar-button" onClick={() => navigate(1)} aria-label="Forward">
                    <ArrowRight size={16} />
                  </button>
                </Tooltip>
              </span>
              {topbar?.crumb ?? <span className="topbar-title">{pageTitle(location.pathname)}</span>}
            </>
          )}
          <Tooltip label={terminals.shown ? "Hide terminals" : "Show terminals"} keys={[MOD, "J"]}>
            <button
              type="button"
              className={`bar-button ${terminals.shown ? "is-on" : ""}`}
              onClick={terminals.toggle}
              aria-label={terminals.shown ? "Hide terminals" : "Show terminals"}
            >
              <PanelBottom size={16} />
            </button>
          </Tooltip>
          <Tooltip label="Keyboard shortcuts" keys={["?"]}>
            <button type="button" className="bar-button" onClick={() => setHelp(true)} aria-label="Keyboard shortcuts">
              <Keyboard size={16} />
            </button>
          </Tooltip>
          <Tooltip label={theme === "dark" ? "Light theme" : "Dark theme"} keys={[MOD, SHIFT, "L"]}>
            <button type="button" className="bar-button" onClick={toggleTheme} aria-label="Toggle light and dark theme">
              {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </Tooltip>
        </header>
        <main className="app-main" tabIndex={-1} ref={main} inert={terminals.shown && terminals.maximized}>
          {children}
        </main>
        {terminals.shown ? <TerminalPanel terminals={terminals} size={panelHeight} /> : null}
      </div>
      {palette ? (
        <CommandPalette
          key={paletteOpenings}
          onClose={() => setPalette(false)}
          actions={actions}
          opening={palette}
          next={paletteNext}
          onNewSession={(folder) => navigate(NEW_SESSION_PATH, { state: { start: folder ? { folder } : undefined } })}
        />
      ) : null}
      {quickAdd ? <QuickAddDialog onClose={() => setQuickAdd(false)} /> : null}
      {welcome ? <SetupDialog onClose={closeWelcome} /> : null}
      <SettingsDialog
        open={settings !== null}
        section={settings ?? "general"}
        plugin={settingsPlugin}
        newProject={newProject}
        onNewProjectStarted={newProjectStarted}
        onSection={(s) => {
          setSettings(s);
          setSettingsPlugin(null);
        }}
        onClose={() => {
          setSettings(null);
          setSettingsPlugin(null);
          setNewProject(false);
        }}
        onWhatsNew={
          latest.length
            ? () => {
                setSettings(null);
                openWhatsNew();
              }
            : undefined
        }
      />
      <QuitAsk />
      <BrowserPairingAsk />
      {help ? <ShortcutsDialog plugin={topbar?.plugin} onClose={() => setHelp(false)} /> : null}
      {whatsNew ? <WhatsNewDialog releases={whatsNew} onAction={openFromWhatsNew} onClose={closeWhatsNew} /> : null}
      {feedback ? (
        <FeedbackDialog
          draft={unsent?.draft}
          refusal={unsent?.reason}
          onClose={() => {
            setFeedback(false);
            setUnsent(null);
          }}
          onSend={(form, draft) => {
            setFeedback(false);
            setUnsent(null);
            toast("Sending your feedback…");
            sendFeedback(form).then(
              () => {
                rememberFeedbackEmail(draft.email.trim());
                toast("Thank you. Your feedback was sent.");
              },
              (e: unknown) => {
                const reason = e instanceof Error ? e.message : "The feedback was not sent.";
                // a dialog opened since holds another report; leave it as it is
                if (feedbackOpen.current) {
                  toast(reason, "danger");
                  return;
                }
                setUnsent({ draft, reason });
                setFeedback(true);
              },
            );
          }}
        />
      ) : null}
      <Toasts />
    </div>
  );
}
