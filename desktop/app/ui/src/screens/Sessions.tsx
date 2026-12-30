// The agents' sessions that sent questions or reviews, those waiting for the
// person first, and one session's thread: in the side panel beside the list,
// or on a page of its own.

import { waitingOn } from "@pinrail/client";
import { FolderGit2, MessagesSquare, Pin, Search, SearchX } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type MouseEvent } from "react";
import { Link, useLocation, useNavigate, useParams, type To } from "react-router";
import { api } from "../api/client";
import type { Session } from "../api/types";
import { AgentIcon } from "@pinrail/agent-icons";
import { ArchiveButton, useToggleArchive } from "../components/ArchiveButton";
import { EmptyState } from "../components/EmptyState";
import { Pager, pageOf, pageSizeOf } from "../components/Pager";
import { GroupHeading } from "../components/GroupHeading";
import { FilterChips, ListMenuButtons, groupingDisplay, type Filter, type Toggle } from "../components/ListMenus";
import { groupKey, grouped, mixedGroups } from "../lib/grouping";
import { ProjectAvatar } from "../components/ProjectAvatar";
import { RestartBanner } from "../components/session/RestartBanner";
import { SidePanel } from "../components/SidePanel";
import { SearchInput } from "../components/SearchInput";
import { Thread, sessionPath } from "../components/Thread";
import { statusLine } from "../components/thread/messages";
import { age, stamp } from "../lib/format";
import { modalOpen, isTyping } from "../lib/keys";
import { scopeOf, MANAGE_PROJECTS, scopeOptions, setScope, useUrlParams } from "../lib/url";
import { useLive, aboutSessions, useNoticeCount } from "../state/live";
import { useWorkspace } from "../state/workspace";
import { STATE_LABEL, stateOf } from "../lib/sidebarSessions";
import { useSettings } from "../state/settings";
import { useTopBar } from "../state/topbar";
import { ReviewView } from "./ReviewScreen";
import { useWindowKey } from "../lib/useWindowKey";
import { useListKeys } from "../lib/useListKeys";
import { useSlashSearch } from "../lib/useSlashSearch";
import { useSearchText } from "../lib/useSearchText";
import { useDebounced } from "../lib/useDebounced";
import { useLoad } from "../lib/useLoad";
import { useLatest } from "../lib/useLatest";
import { sessionLabel, stageBeside } from "../lib/sessions";
import { useElements } from "../lib/elements";
import { ElementTile } from "../components/ElementTile";

/** How long the search waits for typing to pause before it asks the server. */
const SEARCH_DELAY_MS = 250;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What a session holds, as "2 questions · 1 review". */
const contents = (counts: { questions: number; reviews: number }) =>
  [
    counts.questions ? plural(counts.questions, "question", "questions") : null,
    counts.reviews ? plural(counts.reviews, "review", "reviews") : null,
  ]
    .filter(Boolean)
    .join(" · ");

export function Sessions() {
  const live = useLive();
  const navigate = useNavigate();
  const [params, updateParams, currentParams] = useUrlParams();
  const toggleArchive = useToggleArchive();
  const { settings: prefs, update } = useSettings();
  // as in the inbox, ?open= names the session shown beside the list, as
  // agent/id, when reviews open in the side panel
  const panelMode = prefs.inbox.open_in === "panel";
  const openKey = panelMode ? params.get("open") : null;
  const query = params.get("q") ?? "";
  const [q, setQ] = useSearchText(query);
  const repo = params.get("repo") ?? "";
  const project = params.get("project") ?? "";
  const scope = scopeOf(params);
  // with the archived sessions among the others
  const withArchived = params.get("archived") === "1";
  // only the sessions that ask this of the person, such as needs_you, or
  // needs_you,finished from the inbox's Agents section
  const attention = params.get("attention") ?? "";
  const needsYou = attention === "needs_you";
  // the sessions named after an element
  const element = params.get("element") ?? "";
  const elements = useElements();
  const filtered = !!(query || repo || project || attention || element);
  const page = pageOf(params.get("page"));
  const size = pageSizeOf(params.get("per"));

  const debounced = useDebounced(query, SEARCH_DELAY_MS);
  // anything sent, answered or withdrawn moves the sessions
  const sessionNotices = useNoticeCount(aboutSessions);
  const { scope: inWorkspace } = useWorkspace();
  const { data, error: loadError } = useLoad(
    () =>
      api.sessions({
        ...inWorkspace,
        q: debounced,
        repo,
        project,
        include_archived: withArchived ? "true" : undefined,
        attention: attention || undefined,
        element: element || undefined,
        limit: String(size),
        offset: String((page - 1) * size),
      }),
    [debounced, repo, project, withArchived, attention, element, page, size, sessionNotices],
  );

  // grouped by project or by repository within the page shown, or one
  // list; J, K and Enter walk the rows in the order they are drawn
  const layout = prefs.sessions.layout;
  const groups = useMemo(() => {
    const fetched = data?.sessions ?? [];
    return layout === "list" ? null : grouped(fetched, (s) => groupKey(layout, s.repo, s.project, s.kind === "chat"));
  }, [data, layout]);
  const sessions = useMemo(
    () => (groups ? groups.flatMap(([, items]) => items) : (data?.sessions ?? [])),
    [groups, data],
  );
  const mixed = useMemo(() => (groups ? mixedGroups(groups, (s) => s.repo) : new Set<string>()), [groups]);
  const total = data?.total ?? 0;
  const setParam = (key: string, value: string | null) =>
    updateParams(
      (next) => {
        if (value) next.set(key, value);
        else next.delete(key);
        if (key !== "page") next.delete("page");
      },
      { replace: true },
    );

  const keyOf = (s: { agent: string; id: string }) => `${s.agent}/${s.id}`;
  /** Opens a session in the side panel, or closes the panel with null. */
  const openInPanel = useCallback(
    (key: string | null, options?: { replace?: boolean }) =>
      updateParams((next) => {
        if (key) next.set("open", key);
        else next.delete("open");
      }, options),
    [updateParams],
  );
  /** Opens a session: in the side panel, or on its own page. */
  const open = useCallback(
    (s: Session) => {
      if (panelMode) openInPanel(keyOf(s), { replace: currentParams().has("open") });
      else navigate(sessionPath(s));
    },
    [panelMode, openInPanel, currentParams, navigate],
  );
  /** The link of a session's row: the side panel, keeping the search, or its page. */
  const hrefFor = (s: Session): To => {
    if (!panelMode) return sessionPath(s);
    const next = new URLSearchParams(params);
    next.set("open", keyOf(s));
    return { pathname: "/sessions", search: `?${next}` };
  };
  /** A plain click on a session's link opens it in the side panel. */
  const openFromLink = (event: MouseEvent, s: Session) => {
    if (!panelMode || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(s);
  };
  const closePanel = useCallback(() => openInPanel(null), [openInPanel]);
  // the element that holds the list and the side panel
  const split = useRef<HTMLDivElement>(null);
  const opened = useMemo(() => {
    const at = openKey?.indexOf("/") ?? -1;
    return openKey && at > 0 ? { agent: openKey.slice(0, at), id: openKey.slice(at + 1) } : null;
  }, [openKey]);
  const followedKey = useFollowedKey(openKey);

  // J, K and Enter, and walking the side panel, as in the other lists
  const search = useRef<HTMLInputElement>(null);
  const { focused, setFocused, hover } = useListKeys({
    items: sessions,
    keyOf,
    openKey,
    onOpen: (s) => open(s),
    onWalk: (s) => openInPanel(keyOf(s), { replace: true }),
    rowOf: (i) => document.querySelector<HTMLElement>(`[data-testid="session-row"][data-row="${i}"]`),
  });
  useSlashSearch(search);
  // Esc closes the session open beside the list
  useWindowKey(
    (event) => {
      if (event.key !== "Escape" || modalOpen() || isTyping(event.target)) return;
      event.preventDefault();
      closePanel();
    },
    { capture: true, enabled: !!openKey },
  );

  // E archives the focused row; with a session open, the thread takes it
  useWindowKey((event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || modalOpen()) return;
    if (isTyping(event.target) || openKey) return;
    if ((event.key === "e" || event.key === "E") && sessions[focused]) toggleArchive(sessions[focused]);
  });

  /** A session's row; `i` is its place in the order J and K walk, and
   *  `group` the group it is drawn in, if any. */
  const row = (s: Session, i: number, group?: string) => {
    const waiting = waitingOn(s);
    // the newest status, unless it is the start that titles the session
    const status = s.status && !(s.status.kind === "start" && s.title) ? s.status : null;
    const state = stateOf(s);
    // since the state last changed, for a session whose hooks report it
    const since = s.presence?.since ?? s.last_at;
    return (
      <Link
        key={keyOf(s)}
        to={hrefFor(s)}
        onClick={(event) => openFromLink(event, s)}
        className={`review-row session-row ${waiting ? "is-waiting" : ""} ${s.archived_at ? "is-archived" : ""} ${i === focused ? "is-focused" : ""} ${keyOf(s) === openKey ? "is-open" : ""}`}
        aria-current={keyOf(s) === openKey ? "true" : undefined}
        onMouseEnter={() => hover(i)}
        data-testid="session-row"
        data-row={i}
      >
        <span className={`agent-mark is-${state}`} role="img" aria-label={STATE_LABEL[state]}>
          <AgentIcon requestedBy={s.agent} size={15} />
        </span>
        <span className="review-row-main">
          <span className="review-row-title truncate">
            {sessionLabel(s)}
            {s.pinned_at && !s.archived_at ? (
              <span className="session-row-pin" role="img" aria-label="Pinned" data-testid="session-row-pin">
                <Pin size={12} aria-hidden />
              </span>
            ) : null}
            {s.ref ? <span className="review-row-ref">{s.ref}</span> : null}
            {s.archived_at ? <span className="archived-chip">Archived</span> : null}
          </span>
          <span className="review-row-meta">
            {stageBeside(s) ? <span className="session-row-stage truncate">{stageBeside(s)}</span> : null}
            {s.name || s.title || s.generated_name ? <span>{s.agent}</span> : null}
            {s.repo && (!group || mixed.has(group)) ? <span className="review-row-project">{s.repo}</span> : null}
            {s.agent_session ? (
              <span className="session-row-id mono" title={s.agent_session}>
                {s.agent_session}
              </span>
            ) : null}
            {status ? (
              <span
                className={`session-status truncate ${status.kind === "done" ? "is-done" : ""}`}
                data-testid="session-status"
              >
                {statusLine(status)}
              </span>
            ) : null}
          </span>
        </span>
        <span className="session-row-waiting">
          {waiting ? <span className="asks-chip pill">{contents(s.waiting)} waiting</span> : null}
        </span>
        <span className="session-row-total">{contents(s.total)}</span>
        <span className="review-row-end">
          <time className="review-row-time" dateTime={since} title={stamp(since)}>
            {age(since)}
          </time>
          <ArchiveButton session={s} inRow />
        </span>
      </Link>
    );
  };

  // the filters, in the Filter menu and as chips while they are on
  const clearFilters = () => {
    setQ("");
    updateParams(
      (next) => {
        for (const key of ["q", "repo", "project", "archived", "attention", "element", "page"]) next.delete(key);
      },
      { replace: true },
    );
  };
  const filters: Filter[] = [
    {
      key: "scope",
      label: "Project or repository",
      action: MANAGE_PROJECTS,
      value: scope,
      off: "",
      searchable: true,
      choices: scopeOptions(live.namedProjects, data?.facets.repos ?? [], !!data?.facets.unassigned, scope).map(
        (o) => ({
          value: o.value,
          label: o.label,
          mark: o.project ? <ProjectAvatar project={o.project} size={14} /> : <FolderGit2 size={13} />,
        }),
      ),
      onChange: (v) =>
        updateParams(
          (next) => {
            setScope(next, v);
            next.delete("page");
          },
          { replace: true },
        ),
    },
  ];
  // the elements some session was named after, while Settings shows them
  const found = (elements ?? []).filter((e) => (e.sessions ?? 0) > 0 || String(e.number) === element);
  if (prefs.appearance.element_tiles)
    filters.push({
      key: "element",
      label: "Element",
      value: element,
      off: "",
      searchable: true,
      choices: [
        { value: "", label: "Any element" },
        ...found.map((e) => ({ value: String(e.number), label: e.name, mark: <ElementTile element={e} /> })),
      ],
      onChange: (v) => setParam("element", v || null),
    });
  const toggles: Toggle[] = [
    {
      key: "attention",
      label: "Needs you only",
      on: needsYou,
      onChange: (on) => setParam("attention", on ? "needs_you" : null),
    },
    {
      key: "archived",
      label: "Show archived",
      on: withArchived,
      onChange: (on) => setParam("archived", on ? "1" : null),
    },
  ];

  return (
    <div className={`sessions ${opened ? "has-panel" : ""}`} ref={split}>
      <div className="sessions-side split-side">
        <header className="page-head">
          <h1>Sessions</h1>
          <div className="inbox-controls">
            <label className="search-field">
              <Search size={14} aria-hidden="true" />
              <SearchInput
                ref={search}
                placeholder="Search sessions…"
                label="Search sessions"
                value={q}
                onChange={(text) => {
                  setQ(text);
                  setParam("q", text);
                }}
              />
            </label>
            <ListMenuButtons
              label="sessions"
              filters={filters}
              toggles={toggles}
              onReset={clearFilters}
              displays={[
                groupingDisplay(layout, (next) => {
                  void update({ sessions: { layout: next } });
                  setFocused(0);
                }),
              ]}
            />
          </div>
        </header>
        <RestartBanner />
        <FilterChips filters={filters} toggles={toggles} onReset={clearFilters} />
        {loadError ? <p className="notice notice-danger">{loadError}</p> : null}
        {!data ? null : total === 0 ? (
          <EmptyState
            title={filtered ? "No matching sessions" : "Agents' sessions belong here"}
            icon={filtered ? <SearchX size={28} strokeWidth={1.5} /> : <MessagesSquare size={28} strokeWidth={1.5} />}
          >
            {filtered
              ? "Try a different search or clear the filters."
              : "Each agent session that asks you a question or sends a review appears here, with everything it sent."}
          </EmptyState>
        ) : (
          <>
            {groups ? (
              <div className="inbox-groups">
                {groups.map(([key, items]) => (
                  <details key={key || "none"} className="inbox-repo" open data-testid="inbox-group">
                    <summary data-testid="inbox-group-heading">
                      <GroupHeading groupKey={key} project={items[0].project} count={items.length} />
                    </summary>
                    {items.map((s) => row(s, sessions.indexOf(s), key))}
                  </details>
                ))}
              </div>
            ) : (
              <div className="inbox-list">{sessions.map((s, i) => row(s, i))}</div>
            )}
            <Pager
              page={page}
              size={size}
              total={total}
              label="Sessions"
              onPage={(n) => {
                const value = typeof n === "function" ? n(page) : n;
                setParam("page", value > 1 ? String(value) : null);
              }}
              onSize={(n) => setParam("per", String(n))}
            />
          </>
        )}
      </div>
      {opened ? (
        <SidePanel split={split} label="Session">
          <div className="review-page thread-page in-panel">
            <Thread
              key={followedKey.shown}
              session={opened}
              inPanel
              onClose={closePanel}
              onSession={(s) => followedKey.follow(s, (key) => openInPanel(key, { replace: true }))}
            />
          </div>
        </SidePanel>
      ) : null}
    </div>
  );
}

/**
 * The key of the thread shown for `key`, `agent/id`, and `follow`, which
 * replaces the address of a session named by its agent's own id, as links
 * from before Pinrail's ids do, with Pinrail's id for it. The thread keeps
 * its key across that change, so it is not drawn again.
 */
function useFollowedKey(key: string | null) {
  const [moved, setMoved] = useState<{ from: string; to: string } | null>(null);
  const shown = key && moved?.to === key ? moved.from : key;
  /** Whether the session loaded for `key` has another id, and if so
   *  replaces the address with `replace`. */
  const follow = (session: { agent: string; id: string }, replace: (key: string) => void) => {
    const to = `${session.agent}/${session.id}`;
    if (!key || to === key || !key.startsWith(`${session.agent}/`)) return false;
    setMoved({ from: shown ?? key, to });
    replace(to);
    return true;
  };
  return { shown, follow };
}

/** A session's thread, at /sessions/:agent/:id. */
export function SessionScreen() {
  const { agent = "", id = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  // the stage the command palette opened the thread at
  const stage = (location.state as { stage?: number } | null)?.stage;
  // the question a link to it opened the session at
  const question = (location.state as { question?: string } | null)?.question;
  // the task the agent works on names the session, once the thread has it;
  // kept with the session it names, so that a title loaded for the session
  // shown before is not this one's
  const [titled, setTitled] = useState<{ key: string; title: string | null } | null>(null);
  const title = titled?.key === `${agent}/${id}` ? titled.title : null;
  const crumb = useMemo(
    () => (
      <span className="crumb" data-tauri-drag-region>
        <Link to="/sessions" className="crumb-root">
          Sessions
        </Link>
        <span className="crumb-sep">›</span>
        <span className="crumb-title truncate">{title ?? agent}</span>
      </span>
    ),
    [agent, title],
  );
  useTopBar(useMemo(() => ({ crumb }), [crumb]));
  const { shown, follow } = useFollowedKey(`${agent}/${id}`);
  const here = useLatest(location);
  return (
    <div className="review-page thread-page">
      <Thread
        key={`${shown}/${stage ?? ""}/${question ?? ""}`}
        session={{ agent, id }}
        stage={stage}
        question={question}
        onSession={(s) => {
          setTitled({ key: `${s.agent}/${s.id}`, title: sessionLabel(s) });
          // with the view the person may have chosen meanwhile
          const { pathname, search, state } = here.current;
          // the person opened another page, which is not drawn yet
          if (window.location.hash && window.location.hash.slice(1).split("?")[0] !== pathname) return;
          follow(s, () => navigate(`${sessionPath(s)}${search}`, { replace: true, state }));
        }}
        onMoved={(to, view) => {
          // the terminal goes on there: the page follows it, in the same
          // view, without being drawn again
          const { search, state } = here.current;
          const params = new URLSearchParams(search);
          params.set("view", view);
          follow(to, () => navigate(`${sessionPath(to)}?${params}`, { state }));
        }}
        reviewPanel={({ id: review, linkTo, onEnded, onClose }) => (
          <ReviewView
            key={review}
            id={review}
            inPanel
            besideThread
            linkTo={linkTo}
            onEnded={onEnded}
            onClose={onClose}
          />
        )}
      />
    </div>
  );
}
