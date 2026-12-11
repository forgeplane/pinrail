// A session's thread as the page shows it: the session, what it sent and
// said, the person's messages, its agent's comments and changes to work
// items, and the items it holds or worked on, loaded again when a live
// notice is about any of them.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, EVERY_ITEM_STATUS, errorMessage } from "../../api/client";
import type {
  SessionTurn,
  Notice,
  Review,
  Session,
  SessionComment,
  SessionItemEvent,
  SessionMessage,
  SessionStatus,
  WorkItem,
} from "../../api/types";
import { noticeItem, useConnected, useNotice } from "../../state/live";
import { useLoad } from "../../lib/useLoad";
import { useLatest } from "../../lib/useLatest";
import { reuse, sameValue } from "../../lib/reuse";
import { knownSession } from "../../lib/knownSessions";
import {
  applyMessages,
  ask,
  change,
  commentOrder,
  eventOrder,
  merge,
  mergeOfItems,
  mergeReviews,
  mergeTurns,
  SESSION,
  WHOLE,
  type Parts,
  type Wanted,
} from "./threadParts";

/** What a live notice changes in a session's thread: `thread` when the
 *  thread is to load again, `item` when one of its work items changed.
 *  `reviews` are the thread's reviews by id, and `items` the keys of the
 *  items it holds, worked on or commented on. */
export function aboutThread(
  notice: Notice,
  named: { agent: string; id: string } | null,
  reviews: Set<string>,
  items: Set<string>,
): { thread: boolean; item: boolean } {
  // a change its agent made to an item, any change to one of its items, or
  // a new prefix, which may rename them
  const changed = noticeItem(notice);
  const item =
    !!named &&
    (notice.kind === "prefix_changed" ||
      (!!changed && ((changed.agent === named.agent && changed.session === named.id) || items.has(changed.key))));
  // a rename changes the session's name only, which the notice carries
  const thread =
    notice.kind !== "session_renamed" &&
    (item ||
      (!!notice.review_id && reviews.has(notice.review_id)) ||
      (!!named && notice.review?.requested_by === named.agent && notice.review?.session === named.id) ||
      (!!named && notice.session?.agent === named.agent && notice.session.id === named.id));
  return { thread, item };
}

/** No items, the same array each time, while none have loaded. */
const NO_ITEMS: WorkItem[] = [];

/** A session's thread as last loaded. */
type Loaded = {
  session: Session;
  items: Review[];
  statuses: SessionStatus[];
  messages: SessionMessage[];
  comments: SessionComment[];
  itemEvents: SessionItemEvent[];
  turns: SessionTurn[];
};

/** How many threads opened last are kept to show at once when opened again. */
const KEPT = 4;
/** The threads opened last, by `agent/id`, the newest last. Opening one
 *  shows it at once from here, and loads it again as usual. */
const kept = new Map<string, Loaded>();

function keep(key: string, loaded: Loaded) {
  kept.delete(key);
  kept.set(key, loaded);
  while (kept.size > KEPT) kept.delete(kept.keys().next().value!);
}

export function useSessionThread(
  named: { agent: string; id: string } | null,
  focus: Review | undefined,
  onSession?: (session: Session) => void,
) {
  // the work items the session holds or worked on, with what changes them
  // how many times its items changed, which loads them again
  const [itemsChanged, setItemsChanged] = useState(0);
  const sessionItems =
    useLoad(
      () =>
        named
          ? api.items({ agent: named.agent, session: named.id, status: EVERY_ITEM_STATUS }).then((d) => d.items)
          : Promise.resolve<WorkItem[]>([]),
      [named?.agent, named?.id, itemsChanged],
    ).data ?? NO_ITEMS;
  // a thread opened lately shows as it was until it has loaded again
  const key = named ? `${named.agent}/${named.id}` : null;
  const [cached] = useState(() => (key ? kept.get(key) : undefined));
  // a session a list gave already shows its header while its thread loads
  const [session, setSession] = useState<Session | null>(cached?.session ?? knownSession(key));
  // a question of a session shows with its thread, not alone before it
  const [items, setItems] = useState<Review[]>(cached?.items ?? (focus && !named ? [focus] : []));
  const [statuses, setStatuses] = useState<SessionStatus[]>(cached?.statuses ?? []);
  const [messages, setMessages] = useState<SessionMessage[]>(cached?.messages ?? []);
  const [comments, setComments] = useState<SessionComment[]>(cached?.comments ?? []);
  const [itemEvents, setItemEvents] = useState<SessionItemEvent[]>(cached?.itemEvents ?? []);
  const [turns, setTurns] = useState<SessionTurn[]>(cached?.turns ?? []);
  const [error, setError] = useState<string | null>(null);
  // whether the thread itself is there, kept or loaded, rather than only the
  // session a list gave
  const [loaded, setLoaded] = useState(!!cached);
  useEffect(() => {
    if (cached) onSession?.(cached.session);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, for the thread it opened with
  // what it shows now, for the next time it is opened
  useEffect(() => {
    if (key && session) keep(key, { session, items, statuses, messages, comments, itemEvents, turns });
  }, [key, session, items, statuses, messages, comments, itemEvents, turns]);

  // whether the thread is still shown, and which session it shows, for a
  // load that ends after it
  const open = useRef(true);
  const shownKey = useLatest(key);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  // one load at a time: notices that come while one runs are answered by
  // one more load after it, however many they are, which reads all they
  // ask for. A name the session was given while a load runs is `renamed`:
  // the core may have read the session before the rename, so the load's
  // answer takes that name
  const loading = useRef<{
    key: string;
    running: boolean;
    renamed?: { name: string | null };
  } | null>(null);
  const queued = useRef<Wanted | null>(null);
  // whether the whole thread has loaded once, after which a question no
  // longer loads ahead of it
  const loadedOnce = useRef(false);
  const load = useCallback(
    async (wanted: Wanted = WHOLE): Promise<void> => {
      queued.current = merge(queued.current, wanted);
      const key = named ? `${named.agent}/${named.id}` : (focus?.id ?? "");
      const current = loading.current;
      if (current?.running && current.key === key) return;
      const mine: NonNullable<typeof loading.current> = { key, running: true };
      loading.current = mine;
      try {
        while (queued.current && loading.current === mine && open.current) {
          const next = queued.current;
          queued.current = null;
          // a part of the thread reads on what loaded whole
          await (next.whole || !loadedOnce.current ? loadWhole(mine) : loadParts(next, mine));
        }
      } finally {
        mine.running = false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the names, not the objects
    [named?.agent, named?.id, focus?.id],
  );

  /** Whether a load's answer is for the thread shown now. */
  const shown = (agent: string, id: string) => open.current && shownKey.current === `${agent}/${id}`;

  /** Shows the session as a load read it, under a name given meanwhile. */
  const takeSession = (read: Session, mine: { renamed?: { name: string | null } }) => {
    const loaded = mine.renamed ? { ...read, name: mine.renamed.name } : read;
    // the same session, unchanged, draws nothing again
    setSession((prev) => (prev && sameValue(prev, loaded) ? prev : loaded));
    onSession?.(loaded);
  };

  /** Loads part of the thread and puts it in place of what it had. */
  const loadParts = async (wanted: Parts, mine: { renamed?: { name: string | null } }) => {
    if (!named) return;
    try {
      const read = await api.sessionParts(named.agent, named.id, ask(wanted));
      if (!shown(named.agent, named.id)) return;
      takeSession(read.session, mine);
      const { statuses, messages, turns, comments, item_events, items } = read;
      if (statuses) setStatuses((prev) => reuse(prev, statuses, (s) => s.id));
      if (messages) setMessages((prev) => reuse(prev, messages, (m) => m.id));
      if (turns) setTurns((prev) => reuse(prev, mergeTurns(prev, turns, wanted.turnsFrom), (t) => t.turn));
      if (comments && wanted.items)
        setComments((prev) => reuse(prev, mergeOfItems(prev, comments, wanted.items!, commentOrder), (c) => c.id));
      if (item_events && wanted.items)
        setItemEvents((prev) => reuse(prev, mergeOfItems(prev, item_events, wanted.items!, eventOrder), (e) => e.id));
      if (items && wanted.reviews)
        setItems((prev) => reuse(prev, mergeReviews(prev, items, wanted.reviews!), (r) => r.id));
      setError(null);
    } catch (e) {
      setError(errorMessage(e, "The server did not answer."));
    }
  };

  /** Loads the whole thread. */
  const loadWhole = async (mine: { renamed?: { name: string | null } }) => {
    try {
      if (named) {
        const whole = api.session(named.agent, named.id);
        // a question opened in its session shows at once: a long session
        // takes a while to load, and the question alone is one small request
        if (focus && !loadedOnce.current) {
          const review = await api.getReview(focus.id).catch(() => null);
          if (review && open.current && shownKey.current === `${named.agent}/${named.id}`) {
            setItems((prev) => (prev.length ? prev : [review]));
          }
        }
        const thread = await whole;
        loadedOnce.current = true;
        // the thread was closed, or shows another session, meanwhile, as
        // when an old address took Pinrail's id for the session
        if (!shown(named.agent, named.id)) return;
        takeSession(thread.session, mine);
        // what did not change stays the same objects, which the thread's
        // entries do not draw again
        setItems((prev) => reuse(prev, thread.items, (r) => r.id));
        setStatuses((prev) => reuse(prev, thread.statuses, (s) => s.id));
        setMessages((prev) => reuse(prev, thread.messages ?? [], (m) => m.id));
        setComments((prev) => reuse(prev, thread.comments ?? [], (c) => c.id));
        setItemEvents((prev) => reuse(prev, thread.item_events ?? [], (e) => e.id));
        setTurns((prev) => reuse(prev, thread.turns ?? [], (t) => t.turn));
        setLoaded(true);
      } else if (focus) {
        setItems([await api.getReview(focus.id)]);
      }
      setError(null);
    } catch (e) {
      setError(errorMessage(e, "The server did not answer."));
    }
  };
  useEffect(() => {
    load();
  }, [load]);
  /** Loads the whole thread again. */
  const reload = useCallback(() => load(), [load]);
  // and again when the event stream opens: what changed before it opened,
  // such as while the thread loaded at startup, reaches no notice
  const connected = useConnected();
  const wasConnected = useRef(connected);
  useEffect(() => {
    if (connected && !wasConnected.current) load();
    wasConnected.current = connected;
  }, [connected, load]);

  // anything about one of its reviews, or a new one from the session
  const ids = useLatest(new Set(items.map((r) => r.id)));
  // the items it holds, worked on or commented on
  const keys = useLatest(
    new Set([
      ...sessionItems.map((i) => i.key),
      ...comments.map((c) => c.item.key),
      ...itemEvents.map((e) => e.item.key),
    ]),
  );
  useNotice((notice) => {
    // the core lost track of what changed: everything is read again
    if (notice.kind === "resync") {
      load();
      return;
    }
    // a rename, here or elsewhere, carries the session's new name. The
    // notice names the session by Pinrail's id, which the thread has from
    // its session while its address still has the agent's own id
    const renamed = notice.kind === "session_renamed" ? notice.session : undefined;
    if (renamed && named && renamed.agent === named.agent && (renamed.id === named.id || renamed.id === session?.id)) {
      const name = renamed.name ?? null;
      setSession((s) => (s ? { ...s, name } : s));
      if (loading.current?.running) loading.current.renamed = { name };
    }
    const { thread, item } = aboutThread(notice, named, ids.current, keys.current);
    if (item) setItemsChanged((n) => n + 1);
    if (!thread) return;
    // what the notice carries shows at once. A load that runs meanwhile
    // may have read the thread before the change, so the part it changed
    // is read again after it
    const running = !!loading.current?.running;
    const { presence, status, messages: carried, load: wanted } = change(notice, item);
    if (presence) {
      setSession((s) => (s ? { ...s, presence, attention: presence.attention } : s));
      if (running) load(SESSION);
    }
    if (status) {
      setStatuses((prev) => (prev.some((s) => s.id === status.id) ? prev : [...prev, status]));
      // the newest status, and the stage it starts, which the header shows
      setSession((s) =>
        s ? { ...s, status, last_at: status.at, title: status.kind === "start" ? status.text : s.title } : s,
      );
      if (running) load({ ...SESSION, statuses: true });
    }
    if (carried) {
      setMessages((prev) => applyMessages(prev, notice));
      if (running) load({ ...SESSION, messages: true });
    }
    if (wanted) load(wanted);
  });

  /** Shows the session under a new name at once: the person's, or with
   *  null the name Pinrail gave it. */
  const rename = useCallback((name: string | null) => {
    setSession((s) => (s ? { ...s, name } : s));
  }, []);

  return {
    session,
    rename,
    items,
    statuses,
    messages,
    comments,
    itemEvents,
    turns,
    error,
    load: reload,
    sessionItems,
    /** whether the thread is there, which its scroll waits for */
    loaded,
    /** whether it opened showing the thread as it was last shown */
    kept: !!cached,
  };
}
