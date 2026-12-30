// A list under a text field, opened by typing a trigger, such as `#`, at the
// start of a word: the text after it narrows the list, arrow keys move
// through it, Enter or Tab puts the chosen entry's text in place of what was
// typed, and Esc closes it. Entries can come in groups, each under a
// heading. The work item and mention pickers are built on it.

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { insertKey, pickerQuery } from "../lib/itemPicker";
import { countFeature, type Feature } from "../lib/usage";
import type { TextBox } from "./PillField";

/** The text with the letters at `hits` marked. */
export function Marked({ text, hits }: { text: string; hits: number[] }) {
  if (!hits.length) return <>{text}</>;
  const marked = new Set(hits);
  const parts: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = marked.has(i);
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.text += text[i];
    else parts.push({ text: text[i], hit });
  }
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>{part.hit ? <mark>{part.text}</mark> : part.text}</Fragment>
      ))}
    </>
  );
}

type Place = { left: number; width: number; top?: number; bottom?: number };
type Open = { at: number; query: string; place: Place };

/** Under the field, or above it when there is no room below. */
function placeBy(el: TextBox): Place {
  const rect = el.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom;
  const width = Math.min(Math.max(rect.width, 320), 480);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  return below >= 220 || below >= rect.top
    ? { left, width, top: rect.bottom + 4 }
    : { left, width, bottom: window.innerHeight - rect.top + 4 };
}

/** The picker that `trigger` opens in the text field `box`, whose text is
 *  `value`: render what it returns beside the field. `onQuery` hears the
 *  query while the list is open, and null once it closes; `offers` gives
 *  the entries for a query, or null while they load. */
export function useTextPicker<T>({
  box,
  value,
  onChange,
  trigger,
  label,
  empty,
  feature,
  spaces = false,
  groupOf,
  onQuery,
  offers,
  keyOf,
  textOf,
  row,
}: {
  box: RefObject<TextBox | null>;
  value: string;
  onChange: (text: string) => void;
  trigger: string;
  /** the list's accessible name */
  label: string;
  /** what the list says when nothing matches */
  empty: string;
  /** the feature a choice counts as used, for every entry or by entry */
  feature: Feature | ((offer: T) => Feature);
  /** lets the query hold several words, separated by single spaces */
  spaces?: boolean;
  /** the heading of the group an entry is in; entries of a group come
   *  together, and its heading shows above the first */
  groupOf?: (offer: T) => string;
  onQuery?: (query: string | null) => void;
  offers: (query: string) => T[] | null;
  keyOf: (offer: T) => string;
  /** the text that takes the place of the trigger and the query */
  textOf: (offer: T) => string;
  row: (offer: T) => ReactNode;
}) {
  const [open, setOpen] = useState<Open | null>(null);
  const [active, setActive] = useState(0);
  // the trigger that Esc closed the list for, which does not open it again
  const dismissed = useRef<number | null>(null);
  // where the cursor goes once the inserted text is in the text
  const caret = useRef<number | null>(null);

  const query = open?.query ?? null;
  const heard = useRef(onQuery);
  useLayoutEffect(() => {
    heard.current = onQuery;
  });
  useEffect(() => {
    heard.current?.(query);
  }, [query]);

  const offered = open ? offers(open.query) : null;
  // words that match nothing were not a query: the list steps aside, and
  // the keys go to the field
  const aside = !!open && !!offered && !offered.length && /\s/.test(open.query);
  const found = aside ? null : offered;
  const shown: T[] = found ?? [];

  // what the text before the cursor asks for, after each change or move
  const look = () => {
    const el = box.current;
    if (!el || el.selectionStart !== el.selectionEnd) return setOpen(null);
    const asked = pickerQuery(el.value, el.selectionStart, trigger, { spaces });
    if (!asked || asked.at === dismissed.current) {
      if (!asked) dismissed.current = null;
      return setOpen(null);
    }
    if (open?.at !== asked.at || open.query !== asked.query) setActive(0);
    setOpen({ ...asked, place: open?.at === asked.at ? open.place : placeBy(el) });
  };

  const choose = (offer: T) => {
    const el = box.current;
    if (!el || !open) return;
    const next = insertKey(value, open.at, el.selectionStart, textOf(offer));
    caret.current = next.cursor;
    onChange(next.text);
    setOpen(null);
    countFeature(typeof feature === "function" ? feature(offer) : feature);
  };

  // before the field's own keys, which save, cancel or leave on them
  const onKey = (event: KeyboardEvent) => {
    if (!open || aside || event.isComposing) return;
    const take = () => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      take();
      const by = event.key === "ArrowDown" ? 1 : -1;
      if (shown.length) setActive((active + by + shown.length) % shown.length);
    } else if ((event.key === "Enter" || event.key === "Tab") && !event.metaKey && !event.ctrlKey && shown[active]) {
      take();
      choose(shown[active]);
    } else if (event.key === "Escape") {
      take();
      dismissed.current = open.at;
      setOpen(null);
    }
  };

  // the listeners call the handlers of the latest render
  const handlers = useRef({ look, onKey });
  useLayoutEffect(() => {
    handlers.current = { look, onKey };
  });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onLook = () => handlers.current.look();
    // after React has taken the new text: a render before then would put
    // the old text back in the field
    let frame = 0;
    const onInput = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(onLook);
    };
    const onKeyDown = (event: KeyboardEvent) => handlers.current.onKey(event);
    const close = () => setOpen(null);
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("input", onInput);
    el.addEventListener("click", onLook);
    el.addEventListener("keyup", onLook);
    el.addEventListener("blur", close);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("keydown", onKeyDown);
      el.removeEventListener("input", onInput);
      el.removeEventListener("click", onLook);
      el.removeEventListener("keyup", onLook);
      el.removeEventListener("blur", close);
    };
  }, [box]);

  // the cursor after the inserted text, once the text has it
  useLayoutEffect(() => {
    const el = box.current;
    if (caret.current === null || !el) return;
    el.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [value, box]);

  // the active row stays in view
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector(".item-picker-row.is-active")?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  if (!open || aside) return null;
  return createPortal(
    <div className="item-picker" style={open.place} role="listbox" aria-label={label} ref={list}>
      {!found ? (
        <div className="item-picker-empty">Loading…</div>
      ) : shown.length === 0 ? (
        <div className="item-picker-empty">{empty}</div>
      ) : (
        shown.map((offer, i) => {
          const group = groupOf?.(offer);
          const heading = group && (i === 0 || groupOf?.(shown[i - 1]) !== group);
          return (
            <Fragment key={keyOf(offer)}>
              {heading && (
                <div className="item-picker-group" role="presentation" onMouseDown={(event) => event.preventDefault()}>
                  {group}
                </div>
              )}
              <div
                role="option"
                aria-selected={i === active}
                className={`item-picker-row ${i === active ? "is-active" : ""}`}
                // keeps the focus in the field
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(offer)}
              >
                {row(offer)}
              </div>
            </Fragment>
          );
        })
      )}
    </div>,
    document.body,
  );
}
