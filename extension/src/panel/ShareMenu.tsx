// The ⋯ menu of a shared tab: its options as checkable items, what the
// agent did with the tab, and Stop sharing. It closes on Escape, on a click
// outside it, and after an item that is not an option; the arrow keys move
// between its items.

import { Check, Ellipsis } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export type MenuOption = { label: string; detail?: string; checked: boolean; onChange: (checked: boolean) => void };
export type MenuAction = { label: string; onSelect: () => void; danger?: boolean };

export function ShareMenu({
  options,
  actions,
  disabled,
}: {
  options: MenuOption[];
  actions: MenuAction[];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => items[(to + items.length) % items.length]?.focus();
    if (event.key === "Escape") close();
    else if (event.key === "ArrowDown") move(at + 1);
    else if (event.key === "ArrowUp") move(at - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(items.length - 1);
    else return;
    event.preventDefault();
  };

  const item = (key: string, role: string, content: ReactNode, onClick: () => void, extra: object = {}) => (
    <button key={key} type="button" role={role} className="share-menu-item" onClick={onClick} {...extra}>
      {content}
    </button>
  );

  return (
    <div className="share-menu" ref={root} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        className="share-menu-button"
        aria-label="Sharing options"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis size={15} aria-hidden />
      </button>
      {open ? (
        <div className="share-menu-list" role="menu" ref={menu} aria-label="Sharing options">
          {options.map((option) =>
            item(
              option.label,
              "menuitemcheckbox",
              <>
                <span className="share-menu-check">{option.checked ? <Check size={13} aria-hidden /> : null}</span>
                <span>
                  {option.label}
                  {option.detail ? <span className="share-menu-detail">{option.detail}</span> : null}
                </span>
              </>,
              () => option.onChange(!option.checked),
              { "aria-checked": option.checked },
            ),
          )}
          <div className="share-menu-separator" role="separator" />
          {actions.map((action) =>
            item(
              action.label,
              "menuitem",
              <>
                <span className="share-menu-check" />
                <span>{action.label}</span>
              </>,
              () => {
                close();
                action.onSelect();
              },
              action.danger ? { "data-danger": "" } : {},
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
