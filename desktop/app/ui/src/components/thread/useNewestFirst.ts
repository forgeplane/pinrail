// A long thread draws its newest entries, and older ones only as the person
// scrolls up to them, a chunk at a time, so that opening it, switching to it
// and its reloads draw what is near the end, not everything. While older
// entries are added above, the thread stays at its end, or, when the person
// has scrolled up, keeps what they see in place. Find draws the rest a
// chunk a frame, and a jump to an entry further up all of them at once.

import { flushSync } from "react-dom";
import {
  Component,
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
    least = 0,
  }: {
    /** whether to draw every entry at once, to scroll to one of them */
    all: boolean;
    /** whether to draw the rest a chunk a frame without waiting for the
     *  person to scroll, as find does to search them all */
    grow?: boolean;
    /** the thread shown, which starts again with its newest entries */
    thread: string | null;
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

  // `jumping` goes to the KeepInPlace drawn beside the timeline
  return { shown, whole, drawAll, jumping };
}

type KeepProps = {
  timelineRef: RefObject<HTMLDivElement | null>;
  /** how many entries are drawn */
  drawn: number;
  pinned: RefObject<boolean>;
  /** whether the entries are drawn for a jump, which scrolls on its own */
  jumping: RefObject<boolean>;
};

/**
 * Keeps what the timeline shows in place as older entries are drawn above
 * it, or keeps it at its end. Where the oldest entry drawn is on screen is
 * read right before the commit that draws more, and the timeline scrolls by
 * as much as that entry moved right after; read then, it is right whatever
 * scrolled since the last scroll event. The entries drawn above go on
 * changing size as they lay out, a folded reply measured or an image
 * loaded, so that entry is then held at its place in the content, which
 * scrolling does not change, until the person clicks or types in the
 * timeline, scrolls up past it into the entries drawn, the timeline's
 * width changes, or more are drawn.
 * A class, because only getSnapshotBeforeUpdate reads the page before React
 * changes it.
 */
/** What KeepInPlace notes before older entries are drawn: that the view
 *  follows the end, or the entry at the top and where it shows. */
type Kept = { follows: true } | { follows: false; anchor: Element; top: number };

/** Whether the view is at the end of the timeline, as the thread judges it. */
const atEnd = (el: Element) => el.scrollHeight - el.clientHeight - el.scrollTop < 40;

export class KeepInPlace extends Component<KeepProps> {
  /** the entry held, how far down the content it is, and the timeline's
   *  width then */
  private held: { anchor: Element; offset: number; width: number } | null = null;
  private sizes: ResizeObserver | null = null;
  private timeline: HTMLElement | null = null;

  componentDidMount() {
    this.watch();
  }

  componentWillUnmount() {
    this.unwatch();
  }

  /** Listens to the timeline shown now, which may be a new one. */
  private watch() {
    const el = this.props.timelineRef.current;
    if (el === this.timeline) return;
    this.unwatch();
    this.timeline = el;
    if (!el) return;
    this.sizes = new ResizeObserver(this.keep);
    el.addEventListener("pointerdown", this.release, true);
    el.addEventListener("keydown", this.release, true);
  }

  private unwatch() {
    this.release();
    this.sizes = null;
    this.timeline?.removeEventListener("pointerdown", this.release, true);
    this.timeline?.removeEventListener("keydown", this.release, true);
    this.timeline = null;
  }

  getSnapshotBeforeUpdate(prev: KeepProps): Kept | null {
    const el = this.props.timelineRef.current;
    if (!el || this.props.drawn <= prev.drawn || this.props.jumping.current) return null;
    // following the end only while the view is there: one the person just
    // scrolled up from it still counts as following until its scroll event
    // arrives, which can come after these entries are drawn
    if (this.props.pinned.current && atEnd(el)) return { follows: true };
    const anchor = el.firstElementChild;
    return anchor ? { follows: false, anchor, top: this.topOf(el, anchor) } : null;
  }

  componentDidUpdate(prev: KeepProps, _state: unknown, kept: Kept | null) {
    this.watch();
    const el = this.props.timelineRef.current;
    if (!el || this.props.drawn <= prev.drawn || this.props.jumping.current) return;
    this.release();
    if (kept?.follows) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (!kept?.anchor.isConnected) return;
    // no longer following the end: a scroll event that arrives after this
    // finds the view further down than before, which is no scroll up
    this.props.pinned.current = false;
    el.scrollTop += this.topOf(el, kept.anchor) - kept.top;
    // hold it while the entries drawn above it lay out
    this.held = { anchor: kept.anchor, offset: this.offsetOf(el, kept.anchor), width: el.clientWidth };
    for (let kid = el.firstElementChild; kid && kid !== kept.anchor; kid = kid.nextElementSibling)
      this.sizes?.observe(kid);
  }

  private topOf(el: Element, anchor: Element) {
    return anchor.getBoundingClientRect().top - el.getBoundingClientRect().top;
  }

  /** How far down the timeline's content `anchor` is. */
  private offsetOf(el: Element, anchor: Element) {
    return this.topOf(el, anchor) + el.scrollTop;
  }

  /** Something above the entry changed size: the view moves by as much,
   *  so that the entry stays where it shows. */
  private keep = () => {
    const el = this.timeline;
    const held = this.held;
    if (!el || !held?.anchor.isConnected) return this.release();
    // the width changed, which useThreadScroll answers, or the person is
    // reading the entries drawn above, which then stay where they are
    if (el.clientWidth !== held.width || this.topOf(el, held.anchor) > el.clientHeight) return this.release();
    const offset = this.offsetOf(el, held.anchor);
    const moved = offset - held.offset;
    if (Math.abs(moved) < 0.5) return;
    el.scrollTop += moved;
    held.offset = offset;
  };

  /** Stops holding the entry. */
  private release = () => {
    this.held = null;
    this.sizes?.disconnect();
  };

  render() {
    return null;
  }
}
