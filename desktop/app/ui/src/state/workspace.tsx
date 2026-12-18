// The selected workspace: the setting that names it, what it holds, and the
// live state seen through it. The provider gives the pending reviews, the
// counts and the projects again, kept to the selected workspace, so that
// every view that reads them shows that workspace alone. What names no
// repository is in every workspace. With All workspaces, nothing changes.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { api } from "../api/client";
import type { Review, Workspace } from "../api/types";
import { isMainPage, pageLink, rememberFor, rememberPage } from "../lib/pageMemory";
import { useLoad } from "../lib/useLoad";
import { useLatest } from "../lib/useLatest";
import {
  CountsContext,
  PendingContext,
  PendingNowContext,
  ProjectsContext,
  useCounts,
  useNotice,
  usePending,
  useProjects,
  type Counts,
  type Pending,
  type Projects,
} from "./live";
import { useSettings } from "./settings";
import type { ToastAction } from "./toasts";

type WorkspaceState = {
  /** every workspace, in the person's order */
  workspaces: Workspace[];
  /** the workspace shown, or null for All workspaces */
  selected: Workspace | null;
  /** the id of the workspace a repository is in; a repository the app does
   *  not know yet is in the default one, as the core puts it there */
  workspaceOf: (repo: string | null | undefined) => string | null;
  /** whether what is in this repository shows in the selected workspace */
  shows: (repo: string | null | undefined) => boolean;
  /** what a list request adds to show the selected workspace alone */
  scope: { workspace?: string };
  /** how many pending reviews wait in each workspace, by its id */
  waiting: Map<string, number>;
  /** how many pending reviews wait in workspaces other than the selected one */
  elsewhere: number;
  /** selects a workspace, or All workspaces with null */
  select: (id: string | null) => void;
};

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { settings, update } = useSettings();
  const pending = usePending();
  const counts = useCounts();
  const projects = useProjects();
  const [params, setParams] = useSearchParams();
  const listing = projects.projectsListing;
  const workspaces = useMemo(() => listing?.workspaces ?? [], [listing]);
  const selected = workspaces.find((w) => w.id === settings.workspaces.selected) ?? null;
  // the pages' filters are kept for the selected workspace, also when it was
  // selected elsewhere, such as in another window
  useEffect(() => rememberFor(selected?.id ?? "all"), [selected?.id]);

  const repos = useMemo(() => {
    const of = new Map<string, string>();
    // a listing the app cannot read leaves every repository in the default
    // workspace, and Settings › Projects says what failed
    for (const p of listing?.projects ?? [])
      for (const r of Array.isArray(p.repos) ? p.repos : []) of.set(r.repo, r.workspace_id);
    for (const r of listing?.loose ?? []) of.set(r.repo, r.workspace_id);
    return of;
  }, [listing]);
  const fallback = workspaces.find((w) => w.default)?.id ?? null;
  const workspaceOf = useCallback(
    (repo: string | null | undefined) => (repo ? (repos.get(repo) ?? fallback) : null),
    [repos, fallback],
  );
  const shows = useCallback(
    (repo: string | null | undefined) => {
      if (!selected || !repo) return true;
      return workspaceOf(repo) === selected.id;
    },
    [selected, workspaceOf],
  );

  const waiting = useMemo(() => {
    const by = new Map<string, number>();
    for (const r of pending.pending) {
      const id = workspaceOf(r.origin.repo);
      // what names no repository waits in every workspace
      for (const w of id ? [id] : workspaces.map((w) => w.id)) by.set(w, (by.get(w) ?? 0) + 1);
    }
    return by;
  }, [pending.pending, workspaceOf, workspaces]);
  const elsewhere = useMemo(
    () => (selected ? pending.pending.filter((r) => !shows(r.origin.repo)).length : 0),
    [selected, pending.pending, shows],
  );

  // each workspace keeps its own filters on the main pages: a switch on one
  // brings back those the new workspace left there. Elsewhere, a filter on a
  // repository or a project of another workspace is dropped.
  const paramsNow = useLatest(params);
  const location = useLocation();
  const pathNow = useLatest(location.pathname);
  const searchNow = useLatest(location.search);
  // the selection, saved once the router shows the new address
  const afterNavigation = useRef<(() => void) | null>(null);
  useEffect(() => {
    const save = afterNavigation.current;
    afterNavigation.current = null;
    save?.();
  }, [location.key]);
  const navigate = useNavigate();
  const select = useCallback(
    (id: string | null) => {
      // the address changes first, so that the pages, which mount again for
      // the new workspace, start from its filters and not the old ones
      const save = () => void update({ workspaces: { selected: id ?? "all" } });
      // what the page shows now is the old workspace's to come back to
      rememberPage(pathNow.current, searchNow.current);
      rememberFor(id ?? "all");
      if (isMainPage(pathNow.current)) {
        const link = pageLink(pathNow.current) as { pathname: string; search: string };
        const next = new URLSearchParams(link.search);
        // the inbox stays on its tab
        const tab = paramsNow.current.get("tab");
        if (tab) next.set("tab", tab);
        const search = next.size ? `?${next}` : "";
        if (search === searchNow.current) return save();
        afterNavigation.current = save;
        navigate({ pathname: link.pathname, search }, { replace: true });
        return;
      }
      if (!id) return save();
      const next = new URLSearchParams(paramsNow.current);
      const repo = next.get("repo");
      const project = next.get("project");
      if (repo && repo !== "-" && workspaceOf(repo) !== id) next.delete("repo");
      if (project && listing?.projects.find((p) => p.id === project)?.workspace_id !== id) next.delete("project");
      if (next.toString() !== paramsNow.current.toString()) setParams(next, { replace: true });
      save();
    },
    [update, paramsNow, pathNow, searchNow, navigate, workspaceOf, listing, setParams],
  );

  const value = useMemo<WorkspaceState>(
    () => ({
      workspaces,
      selected,
      workspaceOf,
      shows,
      scope: selected ? { workspace: selected.id } : {},
      waiting,
      elsewhere,
      select,
    }),
    [workspaces, selected, workspaceOf, shows, waiting, elsewhere, select],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      <Scoped selected={selected} shows={shows} pending={pending} counts={counts} projects={projects}>
        {children}
      </Scoped>
    </WorkspaceContext.Provider>
  );
}

/** The live state again, kept to the selected workspace. */
function Scoped({
  selected,
  shows,
  pending,
  counts,
  projects,
  children,
}: {
  selected: Workspace | null;
  shows: (repo: string | null | undefined) => boolean;
  pending: Pending;
  counts: Counts;
  projects: Projects;
  children: ReactNode;
}) {
  const id = selected?.id;
  const kept = useMemo<Pending>(() => {
    if (!id) return pending;
    const list = pending.pending.filter((r: Review) => shows(r.origin.repo));
    return {
      pending: list,
      pendingCount: list.length,
      pendingUnloaded: 0,
      projects: pending.projects.filter((repo) => shows(repo)),
      unassigned: pending.unassigned,
    };
  }, [id, pending, shows]);
  const keptNow = useLatest(kept.pending);

  // the counts of the workspace, read again whenever those of all change
  const scoped = useLoad(
    () =>
      id
        ? Promise.all([api.itemCounts(id), api.notificationCounts(id)]).then(([items, notes]) => ({
            openItems: items.open,
            itemsInProgress: items.in_progress,
            unreadUpdates: notes.unread,
          }))
        : Promise.resolve(null),
    [id, counts.openItems, counts.itemsInProgress, counts.unreadUpdates],
  ).data;
  const keptCounts = useMemo<Counts>(() => (id && scoped ? scoped : counts), [id, scoped, counts]);

  const keptProjects = useMemo<Projects>(() => {
    const listing = projects.projectsListing;
    if (!id || !listing) return projects;
    const inside = listing.projects.filter((p) => p.workspace_id === id);
    const ids = new Set(inside.map((p) => p.id));
    return {
      projectsVersion: projects.projectsVersion,
      namedProjects: projects.namedProjects.filter((p) => ids.has(p.id)),
      projectsListing: { ...listing, projects: inside, loose: listing.loose.filter((r) => r.workspace_id === id) },
    };
  }, [id, projects]);

  return (
    <PendingNowContext.Provider value={keptNow}>
      <PendingContext.Provider value={kept}>
        <CountsContext.Provider value={keptCounts}>
          <ProjectsContext.Provider value={keptProjects}>{children}</ProjectsContext.Provider>
        </CountsContext.Provider>
      </PendingContext.Provider>
    </PendingNowContext.Provider>
  );
}

/** The selected workspace, and the means to change it. */
export function useWorkspace(): WorkspaceState {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("useWorkspace outside WorkspaceProvider");
  return value;
}

/** ⌃1 to ⌃9 (Alt elsewhere, where Ctrl with a digit opens a page) select the
 *  workspaces in their order, and ⌃0 selects All workspaces. */
export const workspaceKey = (event: KeyboardEvent, isMac: boolean): number | null => {
  const held = isMac
    ? event.ctrlKey && !event.metaKey && !event.altKey
    : event.altKey && !event.ctrlKey && !event.metaKey;
  if (!held || event.shiftKey) return null;
  const digit = /^Digit(\d)$/.exec(event.code)?.[1];
  return digit === undefined ? null : Number(digit);
};

/** What an address opens on its own: a review's page, a session's page, or a
 *  work item opened on the Work items page, as `review:ID`, `session:AGENT/ID`
 *  or `item:KEY`. Null for any other address. */
function subjectOf(pathname: string, search: string): string | null {
  const review = /^\/reviews\/([^/]+)$/.exec(pathname);
  if (review) return `review:${decodeURIComponent(review[1])}`;
  const session = /^\/sessions\/([^/]+)\/(.+)$/.exec(pathname);
  if (session && session[1] !== "new")
    return `session:${decodeURIComponent(session[1])}/${decodeURIComponent(session[2])}`;
  const item = pathname === "/items" ? new URLSearchParams(search).get("open") : null;
  return item ? `item:${item}` : null;
}

/** The repository of a subject `subjectOf` names. */
async function repoOf(subject: string): Promise<string | null> {
  const [kind, ...rest] = subject.split(":");
  const id = rest.join(":");
  if (kind === "review") return (await api.getReview(id)).origin.repo ?? null;
  if (kind === "item") return (await api.item(id)).repo;
  const [agent, ...session] = id.split("/");
  return (await api.session(agent, session.join("/"))).session.repo;
}

/** Switches to the workspace of a review, a session or a work item opened
 *  from a notification, a link, the CLI or the palette, when it is in
 *  another one, and says so with `tell`. With All workspaces, nothing
 *  changes. */
export function useWorkspaceFollowsLinks(pathname: string, search: string, tell: (text: string) => void) {
  const { selected, workspaces, workspaceOf, select } = useWorkspace();
  const now = useLatest({ selected, workspaces, workspaceOf, select, tell });
  // only when something else is opened: a switch made while a page stays
  // open is the person's, and is kept, whatever the page does to its address
  const subject = subjectOf(pathname, search);
  useEffect(() => {
    if (!subject || !now.current.selected) return;
    let current = true;
    repoOf(subject).then(
      (repo) => {
        const { selected, workspaces, workspaceOf, select, tell } = now.current;
        if (!current || !selected || !repo) return;
        const target = workspaces.find((w) => w.id === workspaceOf(repo));
        if (!target || target.id === selected.id) return;
        select(target.id);
        tell(`Switched to ${target.name}`);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [subject, now]);
}

// the workspace tab Settings › Projects opens on next, once
let tabToOpen: string | null = null;

/** The workspace tab Settings › Projects should open on, if one was asked
 *  for since it last opened. */
export function takeWorkspaceTab(): string | null {
  const tab = tabToOpen;
  tabToOpen = null;
  return tab;
}

/** Says when the core adds a repository, in the workspace it went into, with
 *  a Move… button that opens that workspace in Settings › Projects. Shown in
 *  every workspace, while there are several to move it to. */
export function useNewRepositoryToast(tell: (text: string, tone?: "ok", action?: ToastAction) => void) {
  const { workspaces } = useWorkspace();
  const now = useLatest({ workspaces, tell });
  useNotice((notice) => {
    const added = notice.kind === "repository_added" ? notice.repository : undefined;
    const { workspaces, tell } = now.current;
    if (!added || workspaces.length < 2) return;
    const into = workspaces.find((w) => w.id === added.workspace_id);
    if (!into) return;
    tell(`${added.repo} was added to ${into.name}`, "ok", {
      label: "Move…",
      run: () => {
        tabToOpen = into.id;
        window.dispatchEvent(new CustomEvent("pinrail:settings", { detail: "projects" }));
      },
    });
  });
}
