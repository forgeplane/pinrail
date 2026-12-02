// A long thread draws its newest entries, and older ones only as the person
// scrolls up to them, a chunk at a time, so that opening it, switching to it
// and its reloads draw what is near the end, not everything. While older
// entries are added above, the thread stays at its end, or, when the person
// has scrolled up, keeps what they see in place. Find draws the rest a
// chunk a frame, and a jump to an entry further up all of them at once.

import { flushSync } from "react-dom";
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";

/** How many of the newest entries are drawn first. */
const FIRST = 60;
/** How many older entries are drawn at a time. */
const CHUNK = 100;
/** How many are drawn a frame while find draws the rest. */
const GROW = 50;
/** How close to the top, in heights of the view, older entries are drawn. */
const NEAR_TOP = 2;

export function useNewestFirst<T>(
  entries: T[],
  timelineRef: RefObject<HTMLDivElement | null>,
  {
    all,
    grow = false,
    thread,
    pinned,
    least = 0,
  }: {
    /** whether to draw every entry at once, to scroll to one of them */
    all: boolean;
    /** whether to draw the rest a chunk a frame without waiting for the
     *  person to scroll, as find does to search them all */
    grow?: boolean;
    /** the thread shown, which starts again with its newest entries */
    thread: string | null;
    /** whether the thread stays at its end, as `useThreadScroll` keeps it */
    pinned: RefObject<boolean>;
    /** how many of the newest entries to draw at least, from the start */
    least?: number;
  },
) {
  // how many of the newest entries the thread shown draws
  // at least as many as asked for, which may grow once the entries load
  const start = Math.max(FIRST, least);
  const [drawn, setDrawn] = useState<{ thread: string | null; count: number }>({ thread, count: start });
  const count = Math.max(drawn.thread === thread ? drawn.count : start, least);
  const whole = all || count >= entries.length;
  // the same array while nothing changes, which the memoized entries need
  const shown = useMemo(() => (whole ? entries : entries.slice(-count)), [whole, entries, count]);

  // whether the entries are being drawn for a jump, which scrolls on its
  // own: the view is not kept in place, or kept at the end
  const jumping = useRef(false);
  /** Draws every entry now, before a jump to one of them. */
  const drawAll = useCallback(() => {
    jumping.current = true;
    try {
      flushSync(() => setDrawn({ thread, count: Infinity }));
    } finally {
      jumping.current = false;
    }
  }, [thread]);

  // the rest, a chunk a frame, each drawn when the page is free
  useEffect(() => {
    if (!grow || whole) return;
    const frame = requestAnimationFrame(() => startTransition(() => setDrawn({ thread, count: count + GROW })));
    return () => cancelAnimationFrame(frame);
  }, [grow, whole, thread, count]);

  // the oldest entry drawn and how far down the timeline's content it was,
  // which scrolling does not change: read once each time entries are
  // added, not on every scroll
  const kept = useRef<{ anchor: Element | null; offset: number }>({ anchor: null, offset: 0 });
  const offsetOf = (el: HTMLElement, anchor: Element) =>
    anchor.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;

  // once older entries are drawn above, before they are painted: the view
  // moves down by as much as the oldest entry did, or stays at the end
  const wasShown = useRef(shown.length);
  useLayoutEffect(() => {
    const el = timelineRef.current;
    const added = shown.length > wasShown.current;
    wasShown.current = shown.length;
    if (!el) return;
    const { anchor, offset } = kept.current;
    if (added && !jumping.current) {
      if (pinned.current) el.scrollTop = el.scrollHeight;
      else if (anchor?.isConnected) el.scrollTop += offsetOf(el, anchor) - offset;
    }
    const first = el.firstElementChild;
    kept.current = { anchor: first, offset: first ? offsetOf(el, first) : 0 };
  }, [timelineRef, shown.length, pinned]);

  // more drawn as the person nears the top
  useLayoutEffect(() => {
    const el = timelineRef.current;
    if (!el || whole) return;
    const onScroll = () => {
      if (el.clientHeight > 0 && el.scrollTop < el.clientHeight * NEAR_TOP)
        startTransition(() => setDrawn({ thread, count: count + CHUNK }));
    };
    // once the thread is where it opens, which may be restored after this
    const first = requestAnimationFrame(onScroll);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(first);
      el.removeEventListener("scroll", onScroll);
    };
  }, [timelineRef, whole, thread, count]);

  return { shown, whole, drawAll };
}
