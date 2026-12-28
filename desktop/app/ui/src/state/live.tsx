// What every screen shares: the pending reviews, kept up to date from the
// server's events, the connection state, the installed plugins, and the
// events themselves, which a screen listens to with useNotice.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Context,
  type ReactNode,
  useEffectEvent,
} from "react";
import { api, subscribe } from "../api/client";
import type { Notice, NoticeItem, Plugin, ProjectRef, ProjectsListing, Review } from "../api/types";
import { setItemPrefixes } from "../lib/markdown";
import { ENDINGS, applyNotice } from "./pending";
import { useLoad } from "../lib/useLoad";
import { useLatest } from "../lib/useLatest";

/** How long the window waits for its event stream before it reads what it
 *  shows anyway. */
const STREAM_WAIT_MS = 1500;

/** The most pending reviews the app loads; the server has the rest. */
const PENDING_LOADED = 500;

type Live = {
  connected: boolean;
  pending: Review[];
  /** every pending review, including those beyond the ones loaded */
  pendingCount: number;
  /** pending reviews the server has beyond the newest ones loaded */
  pendingUnloaded: number;
  /** the projects (`origin.repo`) of what is pending, sorted */
  projects: string[];
  /** how many pending reviews name no project */
  unassigned: number;
  /** advances when a review ends or old history is deleted: what the
   *  history lists has changed */
  historyVersion: number;
  /** advances when a project changes: what names or groups by projects
   *  must read them again */
  projectsVersion: number;
  /** the person's projects, by name, for the filters */
  namedProjects: ProjectRef[];
  /** the projects with their repositories, and the repositories in none */
  projectsListing: ProjectsListing | null;
  /** how many work items are open, in progress or on hold */
  openItems: number;
  /** how many of them are in progress */
  itemsInProgress: number;
  /** how many of the person's notifications are unread */
  unreadUpdates: number;
  /** the registered plugins, by name */
  plugins: Map<string, Plugin>;
  /** the icon a plugin declares, if any */
  pluginIcon: (name: string) => string | null;
};

type Plugins = Pick<Live, "plugins" | "pluginIcon">;
/** The pending reviews, and what is drawn from them. */
export type Pending = Pick<Live, "pending" | "pendingCount" | "pendingUnloaded" | "projects" | "unassigned">;
/** The counts the sidebar shows. */
export type Counts = Pick<Live, "openItems" | "itemsInProgress" | "unreadUpdates">;
/** The person's projects. */
export type Projects = Pick<Live, "projectsVersion" | "namedProjects" | "projectsListing">;

// each part alone, so that a component redraws only for the part it reads:
// a count that changes does not redraw what shows the pending reviews
export const PendingContext = createContext<Pending | null>(null);
export const CountsContext = createContext<Counts | null>(null);
export const ProjectsContext = createContext<Projects | null>(null);
const HistoryContext = createContext(0);
// the pending reviews as they are now, for a key or a command that acts on
// them without drawing them
export const PendingNowContext = createContext<{ readonly current: Review[] } | null>(null);
// the plugins alone, which change far less often than the rest: a badge
// that only shows an icon does not redraw on every event
const PluginsContext = createContext<Plugins | null>(null);
// whether the server is connected, alone: a send button needs nothing else
const ConnectedContext = createContext(false);
// how many times what the window shows has been read, for what reads its
// own from the core at the same moments
const ReadsContext = createContext(0);
// the events, delivered to listeners: a screen renders only for the events
// it acts on, not for every status an agent reports
type Listen = (listener: (notice: Notice) => void) => () => void;
const NoticesContext = createContext<Listen | null>(null);

export function LiveProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  // how many times what the window shows is to be read: once the event
  // stream opens, and again each time it opens after that, since a notice
  // sent while it was closed never arrives. Read when the stream opens, it
  // misses nothing, and it is read once at startup, not before and after.
  // A stream that does not open in time is not waited for.
  const [reads, setReads] = useState(0);
  const [pending, setPending] = useState<Review[]>([]);
  const [unloaded, setUnloaded] = useState(0);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [projectsVersion, setProjectsVersion] = useState(0);
  const [projectsListing, setProjectsListing] = useState<ProjectsListing | null>(null);
  // advances when an item changes, and when one names a key prefix not yet
  // known: a repository gets its prefix with its first item
  const [itemsVersion, setItemsVersion] = useState(0);
  const [prefixesVersion, setPrefixesVersion] = useState(0);
  const prefixes = useRef(new Set<string>());
  const listeners = useRef(new Set<(notice: Notice) => void>());
  const listen = useCallback<Listen>((listener) => {
    listeners.current.add(listener);
    return () => listeners.current.delete(listener);
  }, []);
  const [plugins, setPlugins] = useState<Map<string, Plugin>>(new Map());
  // read once, then from the counts each notice of a notification carries
  const [unreadUpdates, setUnreadUpdates] = useState(0);
  const loadCounts = useCallback(() => {
    api
      .notificationCounts()
      .then((counts) => setUnreadUpdates(counts.unread))
      .catch(() => {});
  }, []);

  const loadPlugins = useCallback(async () => {
    try {
      const { plugins } = await api.plugins();
      setPlugins(new Map(plugins.map((p) => [p.name, p])));
    } catch {
      // the list stays as it was; the next reload event retries
    }
  }, []);

  // A review created while a request for the pending list is in progress
  // is missing from the response. Each request therefore records the
  // events that arrive while it waits and applies them to the response
  // before showing it. When requests overlap, the response to an earlier
  // request is discarded if a later one has already been shown.
  const fetching = useRef(new Set<Notice[]>());
  const asked = useRef(0);
  const shown = useRef(0);
  const refresh = useCallback(async () => {
    const missed: Notice[] = [];
    const turn = ++asked.current;
    fetching.current.add(missed);
    try {
      // every pending review, up to the server's maximum: the sidebar, the
      // project counts and the inbox's pages are all drawn from this list
      const listing = await api.listReviews({ status: "pending", limit: String(PENDING_LOADED) });
      if (turn < shown.current) return;
      shown.current = turn;
      setPending(missed.reduce(applyNotice, listing.reviews));
      setUnloaded(Math.max(0, (listing.total ?? listing.reviews.length) - listing.reviews.length));
    } catch {
      // the connection indicator reports the outage; the next event retries
    } finally {
      fetching.current.delete(missed);
    }
  }, []);

  // the projects, read once for every screen, again whenever one changes;
  // their repositories' key prefixes are what links item keys in Markdown
  useEffect(() => {
    if (!reads) return;
    let cancelled = false;
    api
      .projects()
      .then((listing) => {
        if (cancelled) return;
        setProjectsListing(listing);
        const known = [...listing.projects.flatMap((p) => p.repos), ...listing.loose]
          .map((r) => r.prefix)
          .filter((p): p is string => !!p);
        prefixes.current = new Set(known);
        setItemPrefixes(known, listing.old_prefixes);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectsVersion, prefixesVersion, reads]);
  const namedProjects = useMemo<ProjectRef[]>(
    () =>
      (projectsListing?.projects ?? []).map(({ id, name, color, emoji, image }) => ({ id, name, color, emoji, image })),
    [projectsListing],
  );

  // how many work items are open, and how many of them in progress,
  // beside their entry in the sidebar
  const itemCounts = useLoad(() => (reads ? api.itemCounts() : Promise.resolve(null)), [itemsVersion, reads]).data;
  const openItems = itemCounts?.open ?? 0;
  const itemsInProgress = itemCounts?.in_progress ?? 0;

  useEffect(() => {
    if (!reads) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads from the core
    refresh();
    loadPlugins();
    loadCounts();
  }, [reads, refresh, loadPlugins, loadCounts]);

  useEffect(() => {
    const waited = window.setTimeout(() => setReads((n) => n || 1), STREAM_WAIT_MS);
    const unsubscribe = subscribe({
      onOpen: () => {
        window.clearTimeout(waited);
        setConnected(true);
        setReads((n) => n + 1);
      },
      onError: () => setConnected(false),
      onNotice: (notice) => {
        for (const listener of listeners.current) listener(notice);
        for (const missed of fetching.current) missed.push(notice);
        if (notice.review_id) setPending((pending) => applyNotice(pending, notice));
        if (notice.counts) setUnreadUpdates(notice.counts.unread);
        // the notices missed were swept: everything is read again
        if (notice.kind === "resync") {
          refresh();
          loadPlugins();
          loadCounts();
          setHistoryVersion((v) => v + 1);
          setProjectsVersion((v) => v + 1);
          setItemsVersion((v) => v + 1);
          setPrefixesVersion((v) => v + 1);
        }
        if (ENDINGS.has(notice.kind) || notice.kind === "history_swept") setHistoryVersion((v) => v + 1);
        // a deleted review leaves the inbox and the history
        if (notice.kind === "review_deleted") {
          setHistoryVersion((v) => v + 1);
          refresh();
        }
        // a star on one round marks the whole review, in the inbox and the history
        if (notice.kind === "starred" || notice.kind === "unstarred") {
          setHistoryVersion((v) => v + 1);
          refresh();
        }
        // the pending reviews name their project, which may have changed;
        // a deleted repository leaves the lists and its project
        if (["projects_changed", "repository_added", "repository_deleted"].includes(notice.kind)) {
          setProjectsVersion((v) => v + 1);
          setHistoryVersion((v) => v + 1);
          refresh();
        }
        // a new prefix renames every item of its repository
        const item = noticeItem(notice);
        if (notice.kind === "prefix_changed") {
          setItemsVersion((v) => v + 1);
          setPrefixesVersion((v) => v + 1);
        } else if (item) {
          setItemsVersion((v) => v + 1);
          const prefix = item.key.replace(/-\d+$/, "");
          if (!prefixes.current.has(prefix)) setPrefixesVersion((v) => v + 1);
        }
        // a review that moved may have taken a linked folder as it is now
        if (notice.kind === "plugins_reloaded" || notice.kind === "plugin_changed") loadPlugins();
      },
    });
    return () => {
      window.clearTimeout(waited);
      unsubscribe();
    };
  }, [refresh, loadPlugins, loadCounts]);

  const projects = useMemo(
    () => [...new Set(pending.map((r) => r.origin.repo).filter((r): r is string => !!r))].sort(),
    [pending],
  );
  const unassigned = useMemo(() => pending.filter((r) => !r.origin.repo).length, [pending]);

  useEffect(() => {
    const count = pending.length + unloaded;
    const badge = count > 0 ? `(${count}) ` : "";
    document.title = `${badge}Pinrail`;
  }, [pending.length, unloaded]);

  const pluginIcon = useCallback((name: string) => plugins.get(name)?.icon ?? null, [plugins]);
  const pendingValue = useMemo<Pending>(
    () => ({ pending, pendingCount: pending.length + unloaded, pendingUnloaded: unloaded, projects, unassigned }),
    [pending, unloaded, projects, unassigned],
  );
  const countsValue = useMemo<Counts>(
    () => ({ openItems, itemsInProgress, unreadUpdates }),
    [openItems, itemsInProgress, unreadUpdates],
  );
  const projectsValue = useMemo<Projects>(
    () => ({ projectsVersion, namedProjects, projectsListing }),
    [projectsVersion, namedProjects, projectsListing],
  );
  const pluginsValue = useMemo<Plugins>(() => ({ plugins, pluginIcon }), [plugins, pluginIcon]);
  const pendingNow = useLatest(pending);
  return (
    <NoticesContext.Provider value={listen}>
      <ConnectedContext.Provider value={connected}>
        <ReadsContext.Provider value={reads}>
          <PendingNowContext.Provider value={pendingNow}>
            <PendingContext.Provider value={pendingValue}>
              <CountsContext.Provider value={countsValue}>
                <ProjectsContext.Provider value={projectsValue}>
                  <HistoryContext.Provider value={historyVersion}>
                    <PluginsContext.Provider value={pluginsValue}>{children}</PluginsContext.Provider>
                  </HistoryContext.Provider>
                </ProjectsContext.Provider>
              </CountsContext.Provider>
            </PendingContext.Provider>
          </PendingNowContext.Provider>
        </ReadsContext.Provider>
      </ConnectedContext.Provider>
    </NoticesContext.Provider>
  );
}

function usePart<T>(context: Context<T | null>, name: string): T {
  const value = useContext(context);
  if (!value) throw new Error(`${name} outside LiveProvider`);
  return value;
}

/** Everything the server keeps current: a screen that reads it redraws
 *  for any change, so a component that is always shown reads only the
 *  part it needs. */
export function useLive(): Live {
  return {
    connected: useConnected(),
    historyVersion: useContext(HistoryContext),
    ...usePending(),
    ...useCounts(),
    ...useProjects(),
    ...usePlugins(),
  };
}

/** The pending reviews, and what is drawn from them. */
export function usePending(): Pending {
  return usePart(PendingContext, "usePending");
}

/** How many work items are open and in progress, and how many
 *  notifications are unread. */
export function useCounts(): Counts {
  return usePart(CountsContext, "useCounts");
}

/** The person's projects. */
export function useProjects(): Projects {
  return usePart(ProjectsContext, "useProjects");
}

/** The pending reviews as they are now, in `current`, for a key or a
 *  command that reads them when it runs, without redrawing when they
 *  change. */
export function usePendingNow(): { readonly current: Review[] } {
  return usePart(PendingNowContext, "usePendingNow");
}

/** The installed plugins alone, for what needs nothing else from the server. */
export function usePlugins(): Plugins {
  const plugins = useContext(PluginsContext);
  if (!plugins) throw new Error("usePlugins outside LiveProvider");
  return plugins;
}

/** How many times what the window shows has been read from the core: 0
 *  until the event stream first opens, or the window stops waiting for it,
 *  then one more each time the stream opens again. Data that a screen
 *  keeps for as long as the window is open is read when this changes and
 *  is not 0. */
export function useReads(): number {
  return useContext(ReadsContext);
}

/** Whether the server is connected, for what needs nothing else. */
export function useConnected(): boolean {
  return useContext(ConnectedContext);
}

/** Calls `handler` with each event from the server, as it arrives. The
 *  latest `handler` is called, so it can read the component's state. */
export function useNotice(handler: (notice: Notice) => void) {
  const listen = useContext(NoticesContext);
  if (!listen) throw new Error("useNotice outside LiveProvider");
  const onNotice = useEffectEvent(handler);
  useEffect(() => listen((notice) => onNotice(notice)), [listen]);
}

/** A number that goes up with each live notice `about` keeps: an effect that
 *  depends on it loads its data again for those notices alone. */
export function useNoticeCount(about: (notice: Notice) => boolean): number {
  const [count, setCount] = useState(0);
  useNotice((notice) => {
    if (about(notice)) setCount((n) => n + 1);
  });
  return count;
}

/** Whether a notice can change what a list of work items shows: a change
 *  to an item, a review of items, a session archived or restored, which
 *  gives up or keeps its claims, a history sweep, which releases the
 *  claims of the sessions it deletes, a change to the projects, or a
 *  resync, after which everything is read again. */
export const aboutItems = (notice: Notice) =>
  !!notice.item ||
  !!notice.review?.items?.length ||
  [
    "session_archived",
    "session_unarchived",
    "session_deleted",
    "history_swept",
    "projects_changed",
    "repository_deleted",
    "resync",
  ].includes(notice.kind);

/** The item a notice is about, if it is about one: a prefix change is about
 *  every item of a repository. */
export const noticeItem = (notice: Notice): NoticeItem | null =>
  notice.item && "key" in notice.item ? notice.item : null;

/** Whether a notice is about a work item itself. */
export const anItem = (notice: Notice) => !!notice.item;

/** Whether a notice can change what a list of sessions shows: a review, a
 *  session's status, message or archive, a run that starts a session, a
 *  change to the projects, or a resync. */
export const aboutSessions = (notice: Notice) =>
  !!notice.review_id ||
  notice.kind.startsWith("session_") ||
  ["run_started", "projects_changed", "repository_deleted", "resync"].includes(notice.kind);
