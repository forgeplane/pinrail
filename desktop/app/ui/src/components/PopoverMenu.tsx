// A menu that opens under a button, or above it near the window's bottom: a
// list of actions, with headings and separators. It is drawn at the end of the body, so a scrolling list
// cannot clip it. A click outside, Escape or a pick closes it.

import { Check, ChevronRight, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useWindowKey } from "../lib/useWindowKey";
import { createPortal } from "react-dom";
import { viewportRect } from "../lib/viewport";

type Fold = { open: boolean; onToggle: () => void };

export type MenuEntry =
  | {
      kind?: "item";
      label: string;
      icon?: LucideIcon;
      /** a picture in the icon's place, such as an agent's icon */
      mark?: ReactNode;
      onPick: () => void;
      /** why the action does not apply now, when it does not */
      disabled?: string;
      danger?: boolean;
      checked?: boolean;
      /** a word or two after the label, such as what the choice means */
      hint?: string;
      /** how many things wait in it, as a badge, and what they are */
      badge?: { count: number; label: string };
      /** the shortcut that does the same, at the row's end */
      keys?: string;
      /** more about the entry, shown when the pointer rests on it */
      tooltip?: string;
      /** what the pick does, shown as a button at the row's end and named
       *  before the label for a screen reader */
      action?: string;
      /** the pick opens a dialog in the menu's place, which its holder keeps
       *  open: the menu does not close, the dialog takes it away */
      asks?: boolean;
      /** the pick leaves the menu open: one of several choices to check */
      stays?: boolean;
      /** a second line, such as what a session is doing */
      detail?: string;
      /** the detail asks something of the person */
      asks_person?: boolean;
      /** how deep it is nested under the entries before it */
      depth?: number;
      /** the entries nested under it, which its count shows and hides, as →
       *  and ← do */
      branch?: Fold & { count: number; needs: boolean };
    }
  | {
      /** opens the entries beside it, on hover, on a click or with → */
      kind: "submenu";
      label: string;
      mark?: ReactNode;
      entries: MenuEntry[];
    }
  | { kind: "heading"; label: string; count?: number; needs?: boolean }
  /** shows and hides the entries after it, which its holder lists */
  | ({ kind: "fold"; label: string; count: number } & Fold)
  | { kind: "separator" };

/** How long the pointer may cross other rows on its way to an open submenu
 *  before it closes. */
const SUBMENU_STAYS_MS = 250;

/** Moves a submenu up, beside its row, as far as it runs past the window's
 *  bottom. */
function fitInWindow(node: HTMLElement | null) {
  if (!node) return;
  node.style.top = "";
  const over = node.getBoundingClientRect().bottom - (window.innerHeight - 8);
  if (over > 0) node.style.top = `${parseFloat(getComputedStyle(node).top) - over}px`;
}

const ITEMS = ":scope > button:not(:disabled), :scope > .menu-sub > button";

export function PopoverMenu({
  anchor,
  label,
  entries,
  onClose,
  align = "left",
  fill = false,
  className = "",
}: {
  anchor: HTMLElement;
  label: string;
  entries: MenuEntry[];
  onClose: () => void;
  /** which edge of the button the menu lines up with */
  align?: "left" | "right";
  /** the menu is at least as wide as the button */
  fill?: boolean;
  className?: string;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight?: number } | null>(null);

  const placedAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = viewportRect(anchor);
    const width = menu.current?.offsetWidth ?? 210;
    // its whole height, also while it scrolls
    const height = menu.current ? menu.current.scrollHeight + menu.current.offsetHeight - menu.current.clientHeight : 0;
    // a menu placed already stays where it is, though its button may have moved
    const from = align === "right" ? box.right - width : (placedAt.current ?? box.left);
    const left = Math.max(4, Math.min(from, window.innerWidth - width - 4));
    placedAt.current = left;
    // under the button, or above it when the window ends first; a menu
    // that fits neither way goes where there is more room, and scrolls
    const below = box.bottom + 4;
    const roomBelow = window.innerHeight - 4 - below;
    const roomAbove = box.top - 8;
    if (height <= roomBelow) setPos({ top: below, left });
    else if (height <= roomAbove) setPos({ top: box.top - height - 4, left });
    else if (roomBelow >= roomAbove) setPos({ top: below, left, maxHeight: roomBelow });
    else setPos({ top: 4, left, maxHeight: roomAbove });
    // placed again when a choice that leaves it open changes how much it lists
  }, [anchor, align, entries.length]);

  // the open submenu, by its row, and the timer that closes it
  const [submenu, setSubmenu] = useState<number | null>(null);
  const closing = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(closing.current), []);
  const openSubmenu = (row: number) => {
    window.clearTimeout(closing.current);
    setSubmenu(row);
  };
  const leaveSubmenu = () => {
    window.clearTimeout(closing.current);
    closing.current = window.setTimeout(() => setSubmenu(null), SUBMENU_STAYS_MS);
  };

  // the button says its menu is open, which keeps it and its row shown, and
  // says what it said before once the menu closes
  useEffect(() => {
    const before = anchor.getAttribute("aria-expanded");
    anchor.setAttribute("aria-expanded", "true");
    return () => anchor.setAttribute("aria-expanded", before ?? "false");
  }, [anchor]);

  // once the menu is placed, since a hidden one takes no focus, and only
  // then: a page drawn again leaves the focus where it is
  const placed = pos !== null;
  useEffect(() => {
    if (placed) menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [placed]);
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    // in the capture phase, since a dialog stops the press from bubbling
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [anchor, onClose]);
  // one listener while the menu is open, so no key is lost when the app
  // draws again during the key press
  useWindowKey(
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        anchor.focus();
        return;
      }
      const focused = document.activeElement as HTMLButtonElement;
      // the menu or the submenu that has the focus
      const list = focused.closest<HTMLElement>("[role=menu]") ?? menu.current;
      if (event.key === "ArrowRight" && focused.getAttribute("aria-haspopup") === "menu") {
        event.preventDefault();
        focused.click();
        // drawn by the next frame
        requestAnimationFrame(() => focused.parentElement?.querySelector<HTMLElement>(".menu-submenu button")?.focus());
        return;
      }
      const fold = focused.querySelector<HTMLElement>(".menu-branch") ?? focused.closest<HTMLElement>(".menu-fold");
      if (fold && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
        event.preventDefault();
        if ((focused.getAttribute("aria-expanded") === "true") === (event.key === "ArrowLeft")) fold.click();
        return;
      }
      if (event.key === "ArrowLeft" && list?.classList.contains("menu-submenu")) {
        event.preventDefault();
        list.parentElement?.querySelector<HTMLElement>(":scope > button")?.focus();
        setSubmenu(null);
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const items = [...(list?.querySelectorAll<HTMLButtonElement>(ITEMS) ?? [])];
      const at = items.indexOf(focused);
      const next = event.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
      items[next]?.focus();
    },
    { capture: true },
  );

  const draw = (list: MenuEntry[]) =>
    list.map((entry, i) => {
      if (entry.kind === "separator") return <hr key={i} className="menu-separator" />;
      if (entry.kind === "heading")
        return (
          <div key={i} className={`menu-heading ${entry.needs ? "is-needs_you" : ""}`}>
            {entry.count === undefined ? (
              entry.label
            ) : (
              <span>
                {entry.label} <span className="menu-count">{entry.count}</span>
              </span>
            )}
          </div>
        );
      if (entry.kind === "fold")
        return (
          <button
            key={i}
            type="button"
            role="menuitem"
            aria-expanded={entry.open}
            className="menu-item menu-fold"
            onClick={entry.onToggle}
          >
            <ChevronRight size={12} className="menu-fold-chevron" aria-hidden />
            {entry.label} <span className="menu-count">{entry.count}</span>
          </button>
        );
      if (entry.kind === "submenu")
        return (
          <div key={i} className="menu-sub" onMouseEnter={() => openSubmenu(i)} onMouseLeave={leaveSubmenu}>
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenu === i}
              className={`menu-item ${submenu === i ? "is-open" : ""}`}
              onClick={() => openSubmenu(i)}
            >
              {entry.mark ? (
                <span className="menu-icon menu-sub-mark" aria-hidden="true">
                  {entry.mark}
                </span>
              ) : null}
              <span className="menu-label truncate">{entry.label}</span>
              <ChevronRight size={13} className="menu-chevron" aria-hidden />
            </button>
            {submenu === i ? (
              <div ref={fitInWindow} className="menu-popup menu-submenu" role="menu" aria-label={entry.label}>
                {draw(entry.entries)}
              </div>
            ) : null}
          </div>
        );
      const Icon = entry.icon;
      const { branch, depth = 0 } = entry;
      const toggle = branch ? (
        // the arrow keys do the same from the row, which has the focus
        <span
          className={`menu-branch ${branch.needs && !branch.open ? "is-needs_you" : ""}`}
          title={branch.open ? "Hide the sessions it started" : "Show the sessions it started"}
          onClick={(event) => {
            event.stopPropagation();
            branch.onToggle();
          }}
        >
          <ChevronRight size={12} className="menu-fold-chevron" aria-hidden />
          {branch.count}
        </span>
      ) : null;
      const name = <span className="menu-label truncate">{entry.label}</span>;
      return (
        <button
          key={i}
          type="button"
          role="menuitem"
          className={`menu-item ${entry.danger ? "is-danger" : ""} ${entry.detail ? "has-detail" : ""}`}
          style={depth ? { paddingLeft: 8 + depth * 20 } : undefined}
          aria-expanded={branch?.open}
          disabled={!!entry.disabled}
          title={entry.disabled ?? entry.tooltip}
          aria-label={entry.action ? `${entry.action} ${entry.label}` : undefined}
          onClick={() => {
            if (!entry.asks && !entry.stays) onClose();
            entry.onPick();
          }}
        >
          {Array.from({ length: depth }, (_, level) => (
            <span key={level} className="menu-rail" style={{ left: 16 + level * 20 }} aria-hidden />
          ))}
          {Icon ? <Icon size={14} className="menu-icon" aria-hidden /> : null}
          {entry.mark ? (
            <span className="menu-mark" aria-hidden="true">
              {entry.mark}
            </span>
          ) : null}
          {entry.detail ? (
            <span className="menu-lines">
              <span className="menu-line">
                {name}
                {toggle}
              </span>
              <span className={`menu-detail truncate ${entry.asks_person ? "is-needs_you" : ""}`}>{entry.detail}</span>
            </span>
          ) : (
            <>
              {name}
              {toggle}
            </>
          )}
          {entry.hint ? <span className="menu-hint">{entry.hint}</span> : null}
          {entry.action ? <span className="menu-action">{entry.action}</span> : null}
          {/* beside a shortcut, the check follows the name, and the shortcuts
                line up at the row's end */}
          {entry.keys ? (
            <>
              {entry.checked ? <Check size={13} className="menu-checked" aria-hidden /> : null}
              <span className="menu-end">
                {entry.badge ? (
                  <span className="sidebar-badge" title={entry.badge.label} aria-label={entry.badge.label}>
                    {entry.badge.count}
                  </span>
                ) : null}
                <span className="menu-keys">{entry.keys}</span>
              </span>
            </>
          ) : /* a choice that can be checked keeps the check's room, so that
                its hint lines up with the others' */
          entry.checked !== undefined ? (
            <span className="menu-check">{entry.checked ? <Check size={13} /> : null}</span>
          ) : null}
        </button>
      );
    });

  return createPortal(
    <div
      ref={menu}
      className={`menu-popup ${align === "right" ? "opens-left" : ""} ${className}`}
      role="menu"
      aria-label={label}
      style={{
        minWidth: fill ? anchor.offsetWidth : undefined,
        ...(pos
          ? { top: pos.top, left: pos.left, maxHeight: pos.maxHeight, overflowY: pos.maxHeight ? "auto" : undefined }
          : { visibility: "hidden" }),
      }}
    >
      {draw(entries)}
    </div>,
    document.body,
  );
}
