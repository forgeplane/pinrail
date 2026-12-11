// A menu that opens under a button, or above it near the window's bottom: a
// list of actions, with headings and separators. It is drawn at the end of the body, so a scrolling list
// cannot clip it. A click outside, Escape or a pick closes it.

import { Check, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useWindowKey } from "../lib/useWindowKey";
import { createPortal } from "react-dom";
import { viewportRect } from "../lib/viewport";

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
      /** a second, quieter line under the label */
      detail?: string;
      /** what the pick does, shown as a button at the row's end and named
       *  before the label for a screen reader */
      action?: string;
      /** the pick opens a dialog in the menu's place, which its holder keeps
       *  open: the menu does not close, the dialog takes it away */
      asks?: boolean;
      /** the pick leaves the menu open: one of several choices to check */
      stays?: boolean;
    }
  | { kind: "heading"; label: string }
  | { kind: "separator" };

export function PopoverMenu({
  anchor,
  label,
  entries,
  onClose,
  align = "left",
}: {
  anchor: HTMLElement;
  label: string;
  entries: MenuEntry[];
  onClose: () => void;
  /** which edge of the button the menu lines up with */
  align?: "left" | "right";
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight?: number } | null>(null);

  useLayoutEffect(() => {
    const box = viewportRect(anchor);
    const width = menu.current?.offsetWidth ?? 210;
    const height = menu.current?.offsetHeight ?? 0;
    const left = Math.max(4, Math.min(align === "right" ? box.right - width : box.left, window.innerWidth - width - 4));
    // under the button, or above it when the window ends first; a menu
    // that fits neither way goes where there is more room, and scrolls
    const below = box.bottom + 4;
    const roomBelow = window.innerHeight - 4 - below;
    const roomAbove = box.top - 8;
    if (height <= roomBelow) setPos({ top: below, left });
    else if (height <= roomAbove) setPos({ top: box.top - height - 4, left });
    else if (roomBelow >= roomAbove) setPos({ top: below, left, maxHeight: roomBelow });
    else setPos({ top: 4, left, maxHeight: roomAbove });
  }, [anchor, align]);

  // the button says its menu is open, which keeps it and its row shown, and
  // says what it said before once the menu closes
  useEffect(() => {
    const before = anchor.getAttribute("aria-expanded");
    anchor.setAttribute("aria-expanded", "true");
    return () => anchor.setAttribute("aria-expanded", before ?? "false");
  }, [anchor]);

  useEffect(() => {
    menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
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
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
      items[next]?.focus();
    },
    { capture: true },
  );

  return createPortal(
    <div
      ref={menu}
      className="menu-popup"
      role="menu"
      aria-label={label}
      style={
        pos
          ? { top: pos.top, left: pos.left, maxHeight: pos.maxHeight, overflowY: pos.maxHeight ? "auto" : undefined }
          : { visibility: "hidden" }
      }
    >
      {entries.map((entry, i) => {
        if (entry.kind === "separator") return <hr key={i} className="menu-separator" />;
        if (entry.kind === "heading")
          return (
            <div key={i} className="menu-heading">
              {entry.label}
            </div>
          );
        const Icon = entry.icon;
        return (
          <button
            key={i}
            type="button"
            role="menuitem"
            className={`menu-item ${entry.danger ? "is-danger" : ""}`}
            disabled={!!entry.disabled}
            title={entry.disabled}
            aria-label={entry.action ? `${entry.action} ${entry.label}` : undefined}
            onClick={() => {
              if (!entry.asks && !entry.stays) onClose();
              entry.onPick();
            }}
          >
            {Icon ? <Icon size={14} className="menu-icon" aria-hidden /> : null}
            {entry.mark ? (
              <span className="menu-mark" aria-hidden="true">
                {entry.mark}
              </span>
            ) : null}
            {entry.detail ? (
              <span className="menu-text">
                <span className="menu-label truncate">{entry.label}</span>
                <span className="menu-detail truncate">{entry.detail}</span>
              </span>
            ) : (
              <span className="menu-label truncate">{entry.label}</span>
            )}
            {entry.hint ? <span className="menu-hint">{entry.hint}</span> : null}
            {entry.action ? <span className="menu-action">{entry.action}</span> : null}
            {/* a choice that can be checked keeps the check's room, so that
                its hint lines up with the others' */}
            {entry.checked !== undefined ? (
              <span className="menu-check">{entry.checked ? <Check size={13} /> : null}</span>
            ) : null}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
