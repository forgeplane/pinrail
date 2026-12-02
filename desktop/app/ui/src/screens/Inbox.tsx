import { CheckCheck, SearchX } from "lucide-react";
import { TelemetryNotice } from "../components/TelemetryNotice";
import { type MouseEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, type To } from "react-router";
import { api, type NotificationQuery } from "../api/client";
import type { InboxCounts, Notification, NotificationList, NotificationTab, Review } from "../api/types";
import { EmptyState } from "../components/EmptyState";
import { Pager, pageOf, pageSizeOf } from "../components/Pager";
import { DiscardDialog } from "../components/DiscardDialog";
import { clearAll, useUrlParams } from "../lib/url";
import { useLive, useNoticeCount } from "../state/live";
import { hasMod, modalOpen, isTyping } from "../lib/keys";
import { useSettings } from "../state/settings";
import { SidePanel } from "../components/SidePanel";
import { History } from "./History";
import { InboxHead, tabOf, type InboxTab } from "./InboxHead";
import { ReviewView } from "./ReviewScreen";
import { InboxRow, type InboxRowActions } from "../components/InboxRow";
import { ItemPanel } from "../components/ItemPanel";
import {
  NotificationRow,
  notificationPath,
  opensOnTerminal,
  panelToken,
  type NotificationActions,
} from "../components/NotificationRow";
import { Thread } from "../components/Thread";
import { useWindowKey } from "../lib/useWindowKey";
import { useListKeys } from "../lib/useListKeys";
import { useSlashSearch } from "../lib/useSlashSearch";
import { useLatest } from "../lib/useLatest";
import { useDebounced } from "../lib/useDebounced";
import { useLoad } from "../lib/useLoad";

/** How many waiting notifications the All tab shows above the updates: all
 *  of them, up to the core's page. */
const WAITING_SHOWN = 200;
/** How long the search waits for typing to pause before it asks the core. */
const SEARCH_DELAY_MS = 250;

export function Inbox() {
  const [params, updateParams] = useUrlParams();
  // the New rounds tab of earlier versions is a choice of the Kind filter
  const oldRounds = params.get("rounds") === "new";
  useEffect(() => {
    if (!oldRounds) return;
    updateParams(
      (next) => {
        next.delete("rounds");
        next.set("kind", "new_round");
      },
      { replace: true },
    );
  }, [oldRounds, updateParams]);
  const tab = tabOf(params);
  // the sidebar, the Projects page and the command palette open a project
  // or a repository with `project` or `repo`, as the History tab reads them;
  // the other tabs take it as the Project or repository filter
  const repo = params.get("repo");
  const project = params.get("project");
  const oldScope = tab !== "history" && (repo !== null || project !== null);
  useEffect(() => {
    if (!oldScope) return;
    updateParams(
      (next) => {
        const scope = project ? `project:${project}` : repo;
        next.delete("repo");
        next.delete("project");
        if (scope) next.set("scope", scope);
      },
      { replace: true },
    );
  }, [oldScope, repo, project, updateParams]);
  const ready = useDoneOnReturn();
  return tab === "history" ? <History /> : ready ? <Notifications tab={tab} /> : null;
}

/** With read updates marked done on return, marks them done when the inbox
 *  opens and when the window shows again. The setting counts as it was when
 *  the inbox opened, so choosing it in Settings changes nothing on screen.
 *  Answers whether the list may load: not before the first marking ends. */
function useDoneOnReturn(): boolean {
  const { settings, loaded } = useSettings();
  // the setting when the inbox opened, or null when it opened before the
  // settings loaded, as at the app's start: its list loads at once
  const [atOpen] = useState(() => (loaded ? settings.inbox.done_read : null));
  const [decided, setDecided] = useState(atOpen);
  if (decided === null && loaded) setDecided(settings.inbox.done_read);
  const [marked, setMarked] = useState(false);
  const mode = useLatest(settings.inbox.done_read);
  useEffect(() => {
    if (decided !== "return") return;
    void api
      .doneReadNotifications()
      .catch(() => {})
      .finally(() => setMarked(true));
    const shown = () => {
      if (document.visibilityState === "visible" && mode.current === "return") {
        void api.doneReadNotifications().catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [decided, mode]);
  return atOpen !== "return" || marked;
}

/** Whether a notice can change what the inbox lists. */
const aboutNotifications = (notice: { notification?: unknown; kind: string }) =>
  !!notice.notification || notice.kind === "notification_changed" || notice.kind === "resync";

/** A list of notifications from the core, read again when one changes, and
 *  whether it is the list `query` asks for: not while another page or other
 *  filters load, when the list is still the one before. */
function useNotifications(query: NotificationQuery | null): { list: NotificationList | null; current: boolean } {
  const changed = useNoticeCount(aboutNotifications);
  const key = JSON.stringify(query);
  const loaded = useLoad(
    async () => ({ key, list: query ? await api.notifications(query) : null }),
    [key, changed],
  ).data;
  return { list: loaded?.list ?? null, current: loaded?.key === key };
}

/** The All, Waiting on you and Unread tabs: the notifications the core keeps
 *  for each, with what waits on the person first on All. */
function Notifications({ tab }: { tab: Exclude<InboxTab, "history"> }) {
  const live = useLive();
  const navigate = useNavigate();
  const [params, updateParams, currentParams] = useUrlParams();
  const { settings: prefs } = useSettings();
  // with the side panel, ?open= names the review shown beside the list
  const panelMode = prefs.inbox.open_in === "panel";
  // what the side panel shows: a review by its id, `item:KEY`, or
  // `session:AGENT/ID`
  const opened = panelMode ? params.get("open") : null;
  const openItem = opened?.startsWith("item:") ? opened.slice(5) : null;
  const openSession = opened?.startsWith("session:")
    ? (([agent, ...id]) => ({ agent, id: id.join("/") }))(opened.slice(8).split("/"))
    : null;
  const openId = opened && !openItem && !openSession ? opened : null;
  // The search box keeps its own text: a router navigation per keystroke is
  // deferred, and a controlled input bound to the URL would snap back.
  const [q, setQ] = useState(params.get("q") ?? "");
  const query = useDebounced(q, SEARCH_DELAY_MS);
  const list = (key: string) => (params.get(key) ?? "").split(",").filter(Boolean);
  const starred = params.get("starred") === "1";
  const [discarding, setDiscarding] = useState<Review | null>(null);
  const search = useRef<HTMLInputElement>(null);

  const page = pageOf(params.get("page"));
  const size = pageSizeOf(params.get("per"));
  const filters: NotificationQuery = {
    kind: list("kind"),
    scope: list("scope"),
    plugin: list("plugin"),
    q: query.trim() || undefined,
    done: params.get("done") === "1",
    starred,
  };
  // All: what waits, whole, above a page of the updates; the other tabs: a
  // page of their own list
  const pagedTab: NotificationTab = tab === "all" ? "updates" : tab;
  const waiting = useNotifications(tab === "all" ? { ...filters, tab: "waiting", limit: WAITING_SHOWN } : null).list;
  const pagedLoad = useNotifications({ ...filters, tab: pagedTab, limit: size, offset: (page - 1) * size });
  const paged = pagedLoad.list;
  // the rows of the page before, while the page asked for loads
  const behind = !!paged && !pagedLoad.current;
  const counts: InboxCounts | undefined = paged?.counts;

  const waitingRows = useMemo(() => waiting?.notifications ?? [], [waiting]);
  const pagedRows = useMemo(() => paged?.notifications ?? [], [paged]);
  const rows = useMemo(() => [...waitingRows, ...pagedRows], [waitingRows, pagedRows]);
  const upTo = Math.max(waiting?.up_to ?? 0, paged?.up_to ?? 0);

  const pages = Math.max(1, Math.ceil((paged?.total ?? 0) / size));
  // a page past the last, as when its rows were marked done, moves to the last
  useEffect(() => {
    if (!paged || page <= pages) return;
    updateParams(
      (next) => {
        if (pages > 1) next.set("page", String(pages));
        else next.delete("page");
      },
      { replace: true },
    );
  }, [paged, page, pages, updateParams]);
  const setPage = (n: number | ((current: number) => number)) => {
    updateParams((next) => {
      const now = Math.min(pageOf(next.get("page")), pages);
      const wanted = typeof n === "function" ? n(now) : n;
      const value = Math.min(Math.max(1, wanted), pages);
      if (value > 1) next.set("page", String(value));
      else next.delete("page");
    });
    setFocused(0);
    window.scrollTo({ top: 0 });
  };
  const setSize = (n: number) => {
    updateParams(
      (next) => {
        next.set("per", String(n));
        next.delete("page");
      },
      { replace: true },
    );
  };

  /** The Waiting on you tab, with the filters kept, from its first page. */
  const waitingTab = (): To => {
    const next = new URLSearchParams(params);
    next.set("tab", "waiting");
    next.delete("page");
    return { pathname: "/", search: `?${next}` };
  };
  /** The link of a review's row: the side panel, keeping the filters, or its page. */
  const hrefFor = useCallback(
    (id: string): To => {
      if (!panelMode) return `/reviews/${id}`;
      const next = new URLSearchParams(params);
      next.set("open", id);
      return { pathname: "/", search: `?${next}` };
    },
    [panelMode, params],
  );
  /** Opens a subject in the side panel, a session on its terminal with
   *  `terminal`, or closes the panel with null. */
  const openInPanel = useCallback(
    (id: string | null, options?: { replace?: boolean; terminal?: boolean }) =>
      updateParams((next) => {
        if (id) next.set("open", id);
        else next.delete("open");
        // the view is the open session's: the next subject opens in its own
        if (options?.terminal) next.set("view", "terminal");
        else next.delete("view");
      }, options),
    [updateParams],
  );
  // the reviews in the order drawn, which the side panel walks
  const reviews = useMemo(() => rows.flatMap((n) => (n.subject.kind === "review" ? [n.subject.review] : [])), [rows]);
  const reviewsRef = useLatest(reviews);
  // where the open review was in the list when last seen there: once it has
  // ended, the list may have dropped it before the panel moves on
  const openAt = useRef(-1);
  const seenAt = reviews.findIndex((r) => r.id === openId);
  useLayoutEffect(() => {
    if (seenAt >= 0) openAt.current = seenAt;
  }, [seenAt]);
  /** The review after the one that just ended, or before it at the end of the list. */
  const openNext = useCallback(() => {
    const list = reviewsRef.current;
    const at = list.findIndex((r) => r.id === openId);
    const next = at >= 0 ? (list[at + 1] ?? list[at - 1]) : (list[openAt.current] ?? list[list.length - 1]);
    openInPanel(next && next.id !== openId ? next.id : null, { replace: true });
  }, [openId, openInPanel, reviewsRef]);
  const closePanel = useCallback(() => openInPanel(null), [openInPanel]);
  /** A plain click on a review's link in the panel mode opens it in the side panel. */
  const openFromLink = (event: MouseEvent, id: string) => {
    if (!panelMode || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openInPanel(id, { replace: currentParams().has("open") });
  };

  const split = useRef<HTMLDivElement>(null);
  const setRead = (n: Notification, read: boolean) => void api.setNotificationRead(n.id, read).catch(() => {});
  /** Marks a notification done, or one shown as done not done. */
  const setDone = (n: Notification) => void api.setNotificationDone(n.id, !n.done).catch(() => {});
  const readAll = () => void api.readNotifications({ ...filters, tab }, upTo).catch(() => {});
  /** Opening a notification other than a review marks it read; a review is
   *  read when the person opens it, which the core records. */
  const markOpened = (n: Notification) => {
    if (n.subject.kind !== "review" && !n.read) setRead(n, true);
  };
  /** A row's link: with the side panel, the inbox with the row's subject
   *  open beside the list; otherwise the subject's page. */
  const rowHref = (n: Notification): To => {
    if (!panelMode) return notificationPath(n, hrefFor);
    const next = new URLSearchParams(params);
    next.set("open", panelToken(n));
    if (opensOnTerminal(n)) next.set("view", "terminal");
    else next.delete("view");
    // a string, which the memoized row sees as the same from one render
    // to the next
    return `/?${next}`;
  };
  /** A plain click on a row in the panel mode opens its subject in the
   *  side panel, replacing the history entry when the panel is open. */
  const openRow = (event: MouseEvent, n: Notification) => {
    markOpened(n);
    if (!panelMode || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openInPanel(panelToken(n), { replace: currentParams().has("open"), terminal: opensOnTerminal(n) });
  };

  // J, K and Enter over every row, what waits first; the side panel walks
  // the reviews alone
  const openKey = opened ? (rows.find((n) => panelToken(n) === opened)?.id.toString() ?? null) : null;
  const { focused, setFocused, hover } = useListKeys<Notification>({
    items: rows,
    walkItems: rows,
    altWalk: true,
    keyOf: (n) => String(n.id),
    openKey,
    onOpen: (n) => {
      markOpened(n);
      navigate(rowHref(n));
    },
    onWalk: (n) => {
      markOpened(n);
      openInPanel(panelToken(n), { replace: true, terminal: opensOnTerminal(n) });
    },
    rowOf: (i) => document.querySelector<HTMLElement>(`.inbox-side [data-row="${i}"]`),
  });
  const focusedRow = rows[focused];
  const focusedReview = focusedRow?.subject.kind === "review" ? focusedRow.subject.review : null;
  useSlashSearch(search);

  // E marks the focused notification done or not done, unless it waits.
  // It is the list's while a work item or a session is open beside it, in
  // place of the item panel's E and the thread's; a review keeps its keys.
  useWindowKey(
    (event) => {
      if (event.key !== "e" && event.key !== "E") return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || modalOpen()) return;
      if (isTyping(event.target)) return;
      if (openId) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (focusedRow && !focusedRow.waiting) setDone(focusedRow);
    },
    { capture: true },
  );

  useWindowKey((event) => {
    // the inbox's keys are not for a dialog in front of it
    if (modalOpen()) return;
    // the open review handles the other keys: the panel handles discard,
    // and the view may use Enter
    if (opened) return;
    if (hasMod(event) && !event.altKey && !event.shiftKey && (event.key === "d" || event.key === "D")) {
      // the key must not land in the reason field that opens
      event.preventDefault();
      if (!discarding && focusedReview && focusedRow?.waiting) setDiscarding(focusedReview);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // U marks the focused notification read or unread, and ⇧U the list read
    if ((event.key === "u" || event.key === "U") && !isTyping(event.target)) {
      if (event.shiftKey) {
        event.preventDefault();
        readAll();
      } else if (focusedRow) {
        event.preventDefault();
        setRead(focusedRow, !focusedRow.read);
      }
      return;
    }
    const el = event.target as HTMLElement | null;
    if (isTyping(el) && event.key === "Escape") {
      (el as HTMLElement).blur();
      return;
    }
    if (event.key === "Escape" && panelMode && new URLSearchParams(window.location.hash.split("?")[1]).has("open")) {
      openInPanel(null, { replace: true });
    }
  });

  // What a row does, the same functions from one render to the next, so a
  // memoized row draws again only when its own props change
  const latest = useLatest({
    hover: (here: number) => hover(here),
    open: (event: MouseEvent, id: string) => openFromLink(event, id),
    discard: (review: Review) => setDiscarding(review),
    openRow,
    setRead,
    setDone,
  });
  const reviewActions = useMemo<InboxRowActions>(
    () => ({
      hover: (here) => latest.current.hover(here),
      open: (event, id) => latest.current.open(event, id),
      discard: (review) => latest.current.discard(review),
    }),
    [latest],
  );
  const notificationActions = useMemo<NotificationActions>(
    () => ({
      hover: (here) => latest.current.hover(here),
      open: (event, n) => latest.current.openRow(event, n),
      setRead: (n, read) => latest.current.setRead(n, read),
      setDone: (n) => latest.current.setDone(n),
    }),
    [latest],
  );

  /** A notification's row; `here` is its place in the order J and K walk. A
   *  review that waits keeps the review's own row, with its star and Discard. */
  const row = (n: Notification, here: number) =>
    n.waiting && n.subject.kind === "review" ? (
      <InboxRow
        key={n.id}
        review={n.subject.review}
        here={here}
        focused={here === focused}
        open={n.subject.review.id === openId}
        showRepo
        hrefFor={hrefFor}
        actions={reviewActions}
      />
    ) : (
      <NotificationRow
        key={n.id}
        notification={n}
        here={here}
        focused={here === focused}
        open={panelMode && opened === panelToken(n)}
        href={rowHref(n)}
        actions={notificationActions}
      />
    );

  const filtered = !!(q || list("kind").length || list("scope").length || list("plugin").length || starred);
  const loaded = !!paged && (tab !== "all" || !!waiting);
  const repos = useMemo(() => {
    const listing = live.projectsListing;
    if (!listing) return [];
    return [...listing.projects.flatMap((p) => p.repos.map((r) => r.repo)), ...listing.loose.map((r) => r.repo)];
  }, [live.projectsListing]);
  // the work items the item panel's pickers offer, read when one is open
  const items =
    useLoad(() => (openItem ? api.items().then((d) => d.items) : Promise.resolve([])), [!!openItem]).data ?? [];
  const clearFilters = () => {
    setQ("");
    updateParams(
      (next) => {
        const kept = next.get("tab");
        clearAll(next);
        if (kept) next.set("tab", kept);
      },
      { replace: true },
    );
  };

  return (
    <div className={`inbox ${opened ? "has-panel" : ""}`} ref={split}>
      <div className="inbox-side split-side">
        <InboxHead
          tab={tab}
          search={search}
          q={q}
          onSearch={setQ}
          projects={repos}
          unassigned
          plugins={[...live.plugins.keys()].sort()}
          onClear={() => setQ("")}
          counts={counts}
          all={paged?.all}
          onReadAll={(counts?.unread ?? 0) > 0 ? readAll : undefined}
        />
        <TelemetryNotice />
        {!loaded ? null : rows.length === 0 ? (
          <EmptyState
            title={
              filtered ? "No matching notifications" : tab === "waiting" ? "Nothing waits on you" : "All caught up"
            }
            icon={filtered ? <SearchX size={28} strokeWidth={1.5} /> : <CheckCheck size={28} strokeWidth={1.5} />}
            actions={
              filtered ? (
                <button type="button" className="chrome-button" onClick={clearFilters}>
                  Clear filters
                </button>
              ) : (
                <Link to="/?tab=history" className="chrome-button">
                  View history
                </Link>
              )
            }
          >
            {filtered
              ? "Try a different search or clear the filters."
              : "Reviews, questions and what your agents do appear here."}
          </EmptyState>
        ) : tab === "all" ? (
          <>
            {waitingRows.length ? (
              <section className="inbox-section" aria-label="Waiting on you">
                <h2 className="inbox-section-title">
                  Waiting on you <span>{waiting?.total ?? waitingRows.length}</span>
                  {/* All shows the first of them: the tab has every one */}
                  {(waiting?.total ?? 0) > (waiting?.notifications.length ?? 0) ? (
                    <Link className="inbox-section-more" to={waitingTab()} data-testid="inbox-waiting-more">
                      {waiting!.notifications.length} shown · see all
                    </Link>
                  ) : null}
                </h2>
                {waitingRows.map((n, i) => row(n, i))}
              </section>
            ) : null}
            {pagedRows.length ? (
              <section
                className={`inbox-section inbox-rows ${behind ? "is-loading" : ""}`}
                aria-label="Updates"
                aria-busy={behind}
              >
                <h2 className="inbox-section-title">
                  Updates <span>{paged?.total ?? pagedRows.length}</span>
                  {counts && counts.unread > 0 ? (
                    <span className="inbox-section-unread">{counts.unread} unread</span>
                  ) : null}
                </h2>
                {pagedRows.map((n, i) => row(n, waitingRows.length + i))}
              </section>
            ) : null}
          </>
        ) : (
          <div className={`inbox-list inbox-rows ${behind ? "is-loading" : ""}`} aria-busy={behind}>
            {pagedRows.map((n, i) => row(n, i))}
          </div>
        )}
        <Pager
          label="Inbox"
          page={Math.min(page, pages)}
          size={size}
          total={paged?.total ?? 0}
          onPage={setPage}
          onSize={setSize}
        />
        {discarding ? (
          <DiscardDialog
            review={discarding}
            onClose={() => setDiscarding(null)}
            onDone={(done) => {
              setDiscarding(null);
              // the review open in the panel: on to the next, as after a hand-over
              if (done.id === openId) openNext();
            }}
          />
        ) : null}
        <footer className="inbox-footer">
          {opened ? (
            <>
              <kbd>J</kbd> <kbd>K</kbd> next and previous · <kbd>Esc</kbd> close · <kbd>/</kbd> search
            </>
          ) : (
            <>
              <kbd>J</kbd> <kbd>K</kbd> move · <kbd>↵</kbd> open · <kbd>U</kbd> read · <kbd>E</kbd> done · <kbd>/</kbd>{" "}
              search
            </>
          )}
        </footer>
      </div>
      {openId ? (
        <SidePanel split={split}>
          <ReviewView id={openId} inPanel linkTo={hrefFor} onEnded={openNext} onClose={closePanel} />
        </SidePanel>
      ) : openItem ? (
        <SidePanel split={split} label="Work item">
          <ItemPanel
            key={openItem}
            itemKey={openItem}
            items={items}
            repos={repos}
            onOpen={(key) => openInPanel(`item:${key}`)}
            onClose={closePanel}
            onChanged={() => {}}
            onOpenPage={() => navigate(`/items?open=${encodeURIComponent(openItem)}`)}
          />
        </SidePanel>
      ) : openSession ? (
        <SidePanel split={split} label="Session">
          <div className="review-page thread-page in-panel">
            <Thread key={opened} session={openSession} inPanel onClose={closePanel} />
          </div>
        </SidePanel>
      ) : null}
    </div>
  );
}
