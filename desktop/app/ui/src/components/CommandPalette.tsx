// Search across the app: pending reviews, decided ones, work items, the
// stages agents started, plugins and the shell's actions, from one field. Cmd+K opens it; arrows move, Enter opens,
// Tab cycles the filter, Escape closes. Cmd+P opens it on Sessions, which
// with nothing typed lists the sessions that need the person first and
// opens on the current one.

import { ChevronDown, ChevronRight, GitCommitHorizontal, Plus, Search, Zap, type LucideIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { api, EVERY_ITEM_STATUS } from "../api/client";
import type { Review, Session, Stage, WorkItem } from "../api/types";
import { age, settledAt } from "../lib/format";
import { reviewPath } from "../lib/url";
import { sessionLabel, stageBeside } from "../lib/sessions";
import { AgentIcon } from "@pinrail/agent-icons";
import { itemPath } from "./ItemChip";
import { ItemStatusIcon } from "./ItemStatusIcon";
import { aboutSessions, useLive, useNoticeCount, usePlugins } from "../state/live";
import { useWorkspace } from "../state/workspace";
import { useSettings } from "../state/settings";
import { countFeature } from "../lib/usage";
import { OutcomeBadge } from "./Badges";
import { PluginIcon } from "./PluginIcon";
import { ReviewIcon, reviewLabel } from "./ReviewIcon";
import { sessionPath } from "./Thread";
import { composing } from "../lib/keys";
import { command } from "../lib/commands";
import { STATE_LABEL, stateOf } from "../lib/sidebarSessions";
import { EARLIER_SHOWN, SECTION_LABEL, sectionOf, sections, sessionShown, waitText } from "../lib/sessionSwitcher";
import { useLatest } from "../lib/useLatest";

export type PaletteAction = {
  id: string;
  label: string;
  keys?: string[];
  icon?: LucideIcon;
  run: () => void;
};

/** How many work items the Work items filter lists before anything is typed. */
const ITEMS_LISTED = 100;

export type Filter = "all" | "inbox" | "history" | "items" | "sessions" | "stages" | "plugins" | "actions";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "inbox", label: "Inbox" },
  { key: "history", label: "History" },
  { key: "items", label: "Work items" },
  { key: "sessions", label: "Sessions" },
  { key: "stages", label: "Stages" },
  { key: "plugins", label: "Plugins" },
  { key: "actions", label: "Actions" },
];

type Item = {
  key: string;
  group: Filter;
  /** the heading it is listed under, in place of its group's; null lists
   *  it under the heading before it */
  section?: string | null;
  title: ReactNode;
  meta?: ReactNode;
  icon: ReactNode;
  run: () => void;
  /** the palette stays open when it runs */
  keep?: boolean;
  className?: string;
};

/** The sessions listed with nothing typed, which the palette loads once. */
const LISTED = "200";

const GROUP_TITLES: Record<Exclude<Filter, "all">, [string, string]> = {
  inbox: ["Pending reviews", "Pending reviews"],
  history: ["Recent decisions", "Decisions"],
  items: ["Work items", "Work items"],
  sessions: ["Sessions", "Sessions"],
  stages: ["Stages", "Stages"],
  plugins: ["Plugins", "Plugins"],
  actions: ["Actions", "Actions"],
};

const matches = (q: string, ...fields: (string | null | undefined)[]) =>
  !q || fields.some((f) => f && f.toLowerCase().includes(q));

const reviewText = (r: Review) => [r.title, r.plugin, r.requested_by, r.origin.repo, r.origin.workflow, r.origin.ref];

export function CommandPalette({
  onClose,
  actions,
  opening = "all",
  next = 0,
  onNewSession,
}: {
  onClose: () => void;
  actions: PaletteAction[];
  /** the filter it opens on */
  opening?: Filter;
  /** counts the presses of the Sessions key while it is open: each one
   *  shows Sessions, or moves down a row there */
  next?: number;
  /** opens the New session dialog, in the folder given; none leaves the row out */
  onNewSession?: (folder?: string) => void;
}) {
  const { pending: waiting } = useLive();
  // what the palette finds is in the selected workspace
  const workspace = useWorkspace().scope.workspace;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { inbox } = useSettings().settings;
  const openIn = inbox.open_in;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>(opening);
  // whether the Sessions list shows its Earlier sessions
  const [unfolded, setUnfolded] = useState(false);
  // whether the Sessions list was opened on the current session yet
  const placed = useRef(false);
  useEffect(() => countFeature("command_palette"), []);
  // the highlighted entry, the first again after each change of the search
  const [active, setActive] = useState(0);
  // whether the last move of the highlight was made with the keys
  const byKeys = useRef(false);
  const search = (text: string) => {
    setQuery(text);
    setActive(0);
  };
  const show = (next: Filter) => {
    setFilter(next);
    setActive(0);
    placed.current = false;
  };
  const [history, setHistory] = useState<Review[]>([]);
  // the plugins the app already keeps
  const { plugins: pluginMap } = usePlugins();
  const plugins = useMemo(() => [...pluginMap.values()], [pluginMap]);
  const [stages, setStages] = useState<Stage[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [workItems, setWorkItems] = useState<WorkItem[]>([]);
  // the sessions listed by what they ask of the person, kept up to date
  const [listed, setListed] = useState<Session[] | null>(null);
  const changed = useNoticeCount(aboutSessions);
  useEffect(() => {
    let current = true;
    api
      .sessions({ workspace, limit: LISTED })
      .then((found) => current && setListed(found.sessions))
      .catch(() => current && setListed([]));
    return () => {
      current = false;
    };
  }, [changed, workspace]);
  const shown = sessionShown(pathname);
  const isShown = (s: Session) => !!shown && s.agent === shown.agent && s.id === shown.id;
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();
  const all = filter === "all";

  // at once, not on a timer: the keys pressed right after the one that opens
  // the palette reach the page before a timer runs
  useEffect(() => input.current?.focus(), []);
  // every work item, found by its key or its title as the person types:
  // read the first time they are asked for, not on every opening
  const wantsItems = filter === "items" || (filter === "all" && !!q);
  const itemsAsked = useRef(false);
  useEffect(() => {
    if (!wantsItems || itemsAsked.current) return;
    itemsAsked.current = true;
    api
      .items({ workspace, status: EVERY_ITEM_STATUS })
      .then(({ items }) => setWorkItems(items))
      .catch(() => setWorkItems([]));
  }, [wantsItems, workspace]);

  // decided reviews come from the server, a moment after typing stops
  useEffect(() => {
    if (filter !== "all" && filter !== "history") return;
    // an answer for a search typed over, or a palette closed, is dropped
    let current = true;
    const timer = window.setTimeout(
      () => {
        api
          .listReviews({
            workspace,
            status: "decided,discarded,withdrawn,expired",
            q: q || undefined,
            include_revised: "true",
            limit: all ? "5" : "20",
          })
          .then((listing) => current && setHistory(listing.reviews))
          .catch(() => current && setHistory([]));
      },
      q ? 150 : 0,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [q, filter, all, workspace]);

  // the sessions whose name, stage or agent holds the words, from the
  // server, once something is typed
  useEffect(() => {
    // with nothing typed, Sessions lists the sessions loaded above
    if ((filter !== "all" && filter !== "sessions") || !q) return;
    let current = true;
    const timer = window.setTimeout(
      () => {
        api
          .sessions({ workspace, q: q || undefined, limit: all ? "5" : "20", include_archived: "true" })
          .then((found) => current && setSessions(found.sessions))
          .catch(() => current && setSessions([]));
      },
      q ? 150 : 0,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [q, filter, all, workspace]);

  // the stages agents started, from the server, once something is typed
  useEffect(() => {
    // with nothing typed, the stages show only under their own filter
    if ((filter !== "all" && filter !== "stages") || (!q && all)) return;
    let current = true;
    const timer = window.setTimeout(
      () => {
        api
          .stages({ q: q || undefined, limit: all ? "5" : "20" })
          .then((found) => current && setStages(found.stages))
          .catch(() => current && setStages([]));
      },
      q ? 150 : 0,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [q, filter, all]);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    const want = (g: Filter) => all || filter === g;
    const sessionItem = (s: Session, section: string | null): Item => {
      const wait = waitText(s);
      const finished = !wait && sectionOf(s) === "finished";
      return {
        key: `session:${s.agent}/${s.id}`,
        group: "sessions",
        section,
        icon: (
          <span className={`agent-mark is-${stateOf(s)}`} role="img" aria-label={STATE_LABEL[stateOf(s)]}>
            <AgentIcon requestedBy={s.agent} size={15} />
          </span>
        ),
        title: (
          <>
            {sessionLabel(s)}
            {isShown(s) ? <span className="palette-tag is-current">Current</span> : null}
          </>
        ),
        meta: (
          <>
            {wait ? (
              <span className="palette-wait truncate">{wait}</span>
            ) : finished ? (
              <span className="palette-finished">Finished</span>
            ) : stageBeside(s) ? (
              <span className="truncate">{stageBeside(s)}</span>
            ) : null}
            {s.archived_at ? <span className="palette-tag">Archived</span> : null}
            {s.repo ? <span>{s.repo}</span> : null}
            <span>{age(s.last_at)}</span>
          </>
        ),
        run: () => navigate(sessionPath(s)),
      };
    };
    // with nothing typed, All lists the sessions that need the person first
    if (all && !q && listed) {
      for (const s of sections(listed).needs_you.slice(0, 5)) out.push(sessionItem(s, "Sessions that need you"));
    }
    if (want("inbox")) {
      const pending = waiting.filter((r) => matches(q, ...reviewText(r)));
      for (const r of all ? pending.slice(0, 5) : pending) {
        out.push({
          key: `inbox:${r.id}`,
          group: "inbox",
          icon: <ReviewIcon review={r} />,
          title: r.title,
          meta: (
            <>
              <span className="mono">{reviewLabel(r)}</span>
              <span>{age(r.created_at)}</span>
            </>
          ),
          run: () => navigate(reviewPath(r.id, openIn)),
        });
      }
    }
    if (want("history")) {
      for (const r of history) {
        out.push({
          key: `history:${r.id}`,
          group: "history",
          icon: <ReviewIcon review={r} />,
          title: r.title,
          meta: (
            <>
              <OutcomeBadge review={r} />
              <span className="mono">{r.plugin}</span>
              <span>{age(settledAt(r))}</span>
            </>
          ),
          run: () => navigate(`/reviews/${r.id}`),
        });
      }
    }
    if (want("items") && (q || filter === "items")) {
      // what is not closed first, then by key
      const found = workItems
        .filter((i) => matches(q, i.key.toLowerCase(), i.title))
        .sort(
          (a, b) =>
            Number(a.status === "done" || a.status === "cancelled") -
              Number(b.status === "done" || b.status === "cancelled") ||
            a.repo.localeCompare(b.repo) ||
            a.number - b.number,
        );
      for (const i of found.slice(0, all ? 5 : q ? found.length : ITEMS_LISTED)) {
        out.push({
          key: `item:${i.id}`,
          group: "items",
          icon: <ItemStatusIcon status={i.status} />,
          title: i.title,
          meta: (
            <>
              <span className="mono">{i.key}</span>
              <span>{i.repo}</span>
            </>
          ),
          run: () => navigate(itemPath(i.key)),
        });
      }
    }
    if (want("sessions") && !all && !q && listed) {
      // what needs the person, what finished and what works, then the
      // rest folded, and a new session last
      const by = sections(listed);
      for (const section of ["needs_you", "finished", "working"] as const)
        for (const s of by[section]) out.push(sessionItem(s, SECTION_LABEL[section]));
      if (by.earlier.length) {
        const Chevron = unfolded ? ChevronDown : ChevronRight;
        out.push({
          key: "earlier",
          group: "sessions",
          section: null,
          className: "palette-fold",
          icon: <Chevron size={15} />,
          title: (
            <>
              Earlier <span className="palette-fold-count">· {by.earlier.length} idle or stopped</span>
            </>
          ),
          meta: <kbd>{unfolded ? "←" : "→"}</kbd>,
          run: () => setUnfolded((u) => !u),
          keep: true,
        });
        if (unfolded) for (const s of by.earlier.slice(0, EARLIER_SHOWN)) out.push(sessionItem(s, null));
      }
    } else if (want("sessions")) {
      // what the search found, in the same sections
      const found = !q && all ? [] : sessions;
      const order = ["needs_you", "finished", "working", "earlier"] as const;
      const sorted = [...found].sort((a, b) => order.indexOf(sectionOf(a)) - order.indexOf(sectionOf(b)));
      for (const s of sorted) out.push(sessionItem(s, SECTION_LABEL[sectionOf(s)]));
    }
    if (filter === "sessions" && !q && onNewSession) {
      const current = listed?.find(isShown);
      // a chat's folder is its own
      const folder = (current?.kind !== "chat" && current?.folder) || undefined;
      out.push({
        key: "new-session",
        group: "sessions",
        section: null,
        className: "palette-new",
        icon: <Plus size={15} />,
        title: "New session",
        meta: (
          <span className="palette-keys">
            {command("start-agent").keys![0].map((k) => (
              <kbd key={k}>{k}</kbd>
            ))}
          </span>
        ),
        run: () => onNewSession(folder),
      });
    }
    if (want("stages")) {
      for (const s of !q && all ? [] : stages) {
        out.push({
          key: `stage:${s.id}`,
          group: "stages",
          icon: <GitCommitHorizontal size={15} />,
          title: s.text,
          meta: (
            <>
              <span className="with-icon">
                <AgentIcon requestedBy={s.agent} size={12} /> {s.agent}
              </span>
              {s.repo ? <span>{s.repo}</span> : null}
              <span>{age(s.at)}</span>
            </>
          ),
          run: () => navigate(sessionPath({ agent: s.agent, id: s.session }), { state: { stage: s.id } }),
        });
      }
    }
    if (want("plugins")) {
      const found = plugins.filter((p) => matches(q, p.name, p.title));
      for (const p of all ? found.slice(0, q ? 5 : 3) : found) {
        out.push({
          key: `plugin:${p.name}`,
          group: "plugins",
          icon: <PluginIcon icon={p.icon} />,
          title: p.title || p.name,
          meta: (
            <span className="mono">
              {p.name} {p.version}
            </span>
          ),
          run: () => navigate("/", { state: { settings: "plugins", plugin: p.name } }),
        });
      }
    }
    if (want("actions")) {
      const found = actions.filter((a) => matches(q, a.label));
      for (const a of all && !q ? found.slice(0, 4) : found) {
        const Icon = a.icon ?? Zap;
        out.push({
          key: `action:${a.id}`,
          group: "actions",
          icon: <Icon size={15} />,
          title: a.label,
          meta: a.keys ? (
            <span className="palette-keys">
              {a.keys.map((k, i) => (
                <kbd key={i}>{k}</kbd>
              ))}
            </span>
          ) : undefined,
          run: a.run,
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isShown follows `shown`
  }, [
    all,
    filter,
    q,
    waiting,
    history,
    workItems,
    sessions,
    listed,
    unfolded,
    shown?.agent,
    shown?.id,
    onNewSession,
    stages,
    plugins,
    actions,
    navigate,
    openIn,
  ]);

  // the Sessions list opens on the current session, once it has loaded
  useEffect(() => {
    if (placed.current || filter !== "sessions" || q || !listed) return;
    placed.current = true;
    const at = items.findIndex((item) => shown && item.key === `session:${shown.agent}/${shown.id}`);
    setActive(Math.max(0, at));
  }, [items, filter, q, listed, shown]);

  // each press of the Sessions key shows Sessions, or moves down a row there
  const itemsRef = useLatest(items);
  const filterRef = useLatest(filter);
  useEffect(() => {
    if (!next) return;
    if (filterRef.current !== "sessions") {
      setFilter("sessions");
      setActive(0);
      placed.current = false;
    } else {
      byKeys.current = true;
      setActive((i) => (itemsRef.current.length ? (i + 1) % itemsRef.current.length : 0));
    }
  }, [next, filterRef, itemsRef]);

  // a move with the keys brings the highlighted entry into view; the
  // pointer highlights what is already in view
  useEffect(() => {
    if (!byKeys.current) return;
    byKeys.current = false;
    list.current?.querySelectorAll<HTMLElement>("[data-item]")[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // the highlighted entry, kept on the list when the list gets shorter
  const at = items.length ? Math.min(active, items.length - 1) : -1;
  const pick = (item: Item) => {
    if (!item.keep) onClose();
    item.run();
  };
  const cycle = (dir: 1 | -1) => {
    const at = FILTERS.findIndex((f) => f.key === filter);
    show(FILTERS[(at + dir + FILTERS.length) % FILTERS.length].key);
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    // the Sessions key goes on to the app, which counts it in `next`
    if (command("go-session").matches?.(event.nativeEvent)) return;
    event.stopPropagation();
    if (composing(event)) return;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowLeft":
        // the Earlier row folds and unfolds; elsewhere the caret moves
        if (items[at]?.key === "earlier" && (event.key === "ArrowRight") !== unfolded) {
          event.preventDefault();
          setUnfolded(event.key === "ArrowRight");
        }
        break;
      case "ArrowDown":
        event.preventDefault();
        byKeys.current = true;
        setActive(Math.min(at + 1, Math.max(0, items.length - 1)));
        break;
      case "ArrowUp":
        event.preventDefault();
        byKeys.current = true;
        setActive(Math.max(at - 1, 0));
        break;
      case "Enter":
        event.preventDefault();
        if (items[at]) pick(items[at]);
        break;
      case "Tab":
        event.preventDefault();
        cycle(event.shiftKey ? -1 : 1);
        break;
      case "Escape":
        event.preventDefault();
        onClose();
        break;
    }
  };

  // the work items left out of the list until something is typed
  const itemsBeyond = filter === "items" && !q ? workItems.length - ITEMS_LISTED : 0;
  // the entries under each heading, each with its place in the list
  const groups: { heading: string | null; entries: { item: Item; index: number }[] }[] = [];
  items.forEach((item, index) => {
    const last = groups.at(-1);
    const heading =
      item.section === null
        ? (last?.heading ?? null)
        : (item.section ?? GROUP_TITLES[item.group as Exclude<Filter, "all">][all ? 0 : 1]);
    if (last && last.heading === heading) last.entries.push({ item, index });
    else groups.push({ heading, entries: [{ item, index }] });
  });
  const optionId = (index: number) => `${id}-option-${index}`;

  return (
    <div className="app-dialog-backdrop palette-backdrop" onMouseDown={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <label className="palette-field">
          <Search size={16} aria-hidden="true" />
          <input
            autoCorrect="off"
            autoCapitalize="off"
            ref={input}
            type="text"
            value={query}
            placeholder={filter === "sessions" ? "Go to a session…" : "Search reviews, plugins, actions…"}
            aria-label="Search"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={at >= 0 ? optionId(at) : undefined}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <div className="palette-filters" role="tablist">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              className={filter === f.key ? "is-active" : ""}
              onClick={() => show(f.key)}
              tabIndex={-1}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="palette-list" ref={list} role="listbox" id={`${id}-list`} aria-label="Results">
          {items.length === 0 ? (
            <p className="palette-empty">{q ? `Nothing matches “${query.trim()}”.` : "Nothing here yet."}</p>
          ) : null}
          {groups.map(({ heading, entries }, g) => (
            <div key={entries[0].item.key} role="group" aria-labelledby={heading ? `${id}-group-${g}` : undefined}>
              {heading ? (
                <div className="palette-group" id={`${id}-group-${g}`}>
                  {heading}
                </div>
              ) : null}
              {entries.map(({ item, index }) => (
                <div
                  key={item.key}
                  id={optionId(index)}
                  data-item
                  role="option"
                  aria-selected={index === at}
                  className={`palette-item ${item.className ?? ""} ${index === at ? "is-active" : ""}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => pick(item)}
                >
                  <span className="palette-icon">{item.icon}</span>
                  <span className="palette-title truncate">{item.title}</span>
                  {item.meta ? <span className="palette-meta">{item.meta}</span> : null}
                </div>
              ))}
            </div>
          ))}
          {itemsBeyond > 0 ? (
            <p className="palette-empty">
              {`Showing ${ITEMS_LISTED} of ${workItems.length} work items. Type to find the others.`}
            </p>
          ) : null}
        </div>
        <div className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> Select
          </span>
          <span>
            <kbd>↵</kbd> Open
          </span>
          {filter === "sessions" ? (
            <span>
              {command("go-session").keys![0].map((k) => (
                <kbd key={k}>{k}</kbd>
              ))}{" "}
              Next
            </span>
          ) : null}
          <span>
            <kbd>Tab</kbd> Change filter
          </span>
          <span>
            <kbd>Esc</kbd> Close
          </span>
        </div>
      </div>
    </div>
  );
}
