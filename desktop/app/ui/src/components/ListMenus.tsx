// A list page's Filter and Display buttons, their menus, and the row of
// chips that names each filter that is on, with a button to remove it: the
// Work items page, the inbox and the Sessions page use them.

import { FolderGit2, LayoutGrid, List, ListFilter, SlidersHorizontal, X, type LucideIcon } from "lucide-react";
import type { Layout } from "../lib/grouping";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useOptionsMenu, type MenuOption } from "./OptionsMenu";
import { Tooltip } from "./Tooltip";
import { countFeature } from "../lib/usage";

/** A choice of a filter: its value, label and picture. */
export type FilterChoice = { value: string; label: string; mark?: ReactNode };

/** A filter of the page: what it is called, its value, its choices, and
 *  the value that means it is off. */
export type Filter = {
  key: string;
  label: string;
  value: string;
  choices: FilterChoice[];
  /** the value that filters nothing */
  off: string;
  searchable?: boolean;
  /** several values at once, as a comma-separated `value`: a pick adds or
   *  removes one and leaves the menu open, and the `off` choice clears them */
  multi?: boolean;
  onChange: (value: string) => void;
  /** a command at the end of the filter's choices, such as Manage projects… */
  action?: { label: string; onPick: () => void };
};

/** A filter's values: one, or with `multi` each of its list. */
export const valuesOf = (f: Pick<Filter, "value" | "off" | "multi">): string[] =>
  f.value === f.off ? [] : f.multi ? f.value.split(",").filter(Boolean) : [f.value];

/** The label of a filter's values, as its submenu and its chip show them. */
const labelOf = (f: Filter) =>
  valuesOf(f)
    .map((v) => f.choices.find((c) => c.value === v)?.label ?? v)
    .join(", ");

/** A filter that is on or off, such as Waiting on you: in the Filter menu,
 *  or, with `under`, in that filter's submenu, in a section headed `section`
 *  after its choices. */
export type Toggle = {
  key: string;
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
  under?: string;
  section?: string;
};

/** A choice of how the list is shown, such as its grouping. */
export type Display = {
  key: string;
  label: string;
  value: string;
  choices: { value: string; label: string; icon?: LucideIcon }[];
  onChange: (value: string) => void;
};

const filtersOn = (filters: Filter[], toggles: Toggle[]) =>
  filters.filter((f) => f.value !== f.off).length + toggles.filter((t) => t.on).length;

/** The Filter and Display buttons, each opening its menu; no Display
 *  button without a choice of how to show the list. */
export function ListMenuButtons({
  label,
  filters,
  toggles,
  onReset,
  displays = [],
  displayToggles = [],
}: {
  /** what the list holds, such as "work items", for the menus' names */
  label: string;
  filters: Filter[];
  toggles: Toggle[];
  onReset: () => void;
  displays?: Display[];
  /** what the Display menu turns on or off, after its choices */
  displayToggles?: Toggle[];
}) {
  // the menu open, and the button it opened from
  const [menu, setMenu] = useState<{ kind: "filter" | "display"; anchor: HTMLElement } | null>(null);
  const open = menu?.kind ?? null;
  const toggle = (kind: "filter" | "display", anchor: HTMLElement) =>
    setMenu((m) => (m?.kind === kind ? null : { kind, anchor }));
  const on = filtersOn(filters, toggles);
  return (
    <>
      <Tooltip label="Filter" side="bottom">
        <button
          type="button"
          className={`bar-button item-menu-button ${open === "filter" ? "is-on" : ""} ${on ? "has-value" : ""}`}
          aria-label="Filter"
          aria-haspopup="menu"
          aria-expanded={open === "filter"}
          onClick={(e) => toggle("filter", e.currentTarget)}
        >
          <ListFilter size={15} />
        </button>
      </Tooltip>
      {displays.length ? (
        <Tooltip label="Display options" side="bottom">
          <button
            type="button"
            className={`bar-button item-menu-button ${open === "display" ? "is-on" : ""}`}
            aria-label="Display options"
            aria-haspopup="menu"
            aria-expanded={open === "display"}
            onClick={(e) => toggle("display", e.currentTarget)}
          >
            <SlidersHorizontal size={15} />
          </button>
        </Tooltip>
      ) : null}
      {menu?.kind === "filter" ? (
        <FilterMenu
          label={label}
          anchor={menu.anchor}
          filters={filters}
          toggles={toggles}
          onReset={onReset}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {menu?.kind === "display" ? (
        <DisplayMenu anchor={menu.anchor} displays={displays} toggles={displayToggles} onClose={() => setMenu(null)} />
      ) : null}
    </>
  );
}

function FilterMenu({
  label,
  anchor,
  filters,
  toggles,
  onReset,
  onClose,
}: {
  label: string;
  anchor: HTMLElement;
  filters: Filter[];
  toggles: Toggle[];
  onReset: () => void;
  onClose: () => void;
}) {
  const { menu, pos, hover, submenu, toggle } = useOptionsMenu(anchor, onClose);
  if (!pos) return null;
  return createPortal(
    <div
      ref={menu}
      className="menu-popup item-menu opens-left"
      role="menu"
      aria-label={`Filter ${label}`}
      style={{ top: pos.top, right: window.innerWidth - pos.right }}
      data-testid="filter-menu"
    >
      <div className="menu-heading" onMouseEnter={() => hover(null)}>
        Filters
        <button type="button" className="menu-reset" disabled={filtersOn(filters, toggles) === 0} onClick={onReset}>
          Reset
        </button>
      </div>
      {filters.map((f) =>
        submenu(
          f.key,
          f.label,
          f.multi ? labelOf(f) : (f.choices.find((c) => c.value === f.value)?.label ?? ""),
          [
            ...f.choices.map<MenuOption>((c) =>
              f.multi
                ? {
                    value: c.value,
                    label: c.label,
                    // the off choice, such as All kinds, is checked with none
                    checked: c.value === f.off ? valuesOf(f).length === 0 : valuesOf(f).includes(c.value),
                    mark: c.mark,
                    // several are picked in a row: the menu stays open
                    onPick: () => {
                      const now = valuesOf(f);
                      const next =
                        c.value === f.off
                          ? []
                          : now.includes(c.value)
                            ? now.filter((v) => v !== c.value)
                            : [...now, c.value];
                      f.onChange(next.length ? next.join(",") : f.off);
                      if (c.value !== f.off) countFeature("list_filter");
                    },
                  }
                : {
                    value: c.value,
                    label: c.label,
                    checked: c.value === f.value,
                    radio: true,
                    mark: c.mark,
                    // a pick is the whole point of opening the menu: it closes
                    onPick: () => {
                      f.onChange(c.value);
                      if (c.value !== f.off) countFeature("list_filter");
                      onClose();
                    },
                  },
            ),
            ...toggles
              .filter((t) => t.under === f.key)
              .map<MenuOption>((t, i) => ({
                value: `toggle:${t.key}`,
                label: t.label,
                checked: t.on,
                section: i === 0 ? t.section : undefined,
                onPick: () => {
                  t.onChange(!t.on);
                  if (!t.on) countFeature("list_filter");
                  onClose();
                },
              })),
            ...(f.action
              ? [
                  {
                    value: `action:${f.key}`,
                    label: f.action.label,
                    checked: false,
                    action: true,
                    onPick: () => {
                      onClose();
                      f.action!.onPick();
                    },
                  } satisfies MenuOption,
                ]
              : []),
          ],
          f.searchable,
        ),
      )}
      {toggles
        .filter((t) => !t.under)
        .map((t) => (
          <span key={t.key}>
            {toggle(t.label, t.on, () => {
              t.onChange(!t.on);
              if (!t.on) countFeature("list_filter");
              onClose();
            })}
          </span>
        ))}
    </div>,
    document.body,
  );
}

function DisplayMenu({
  anchor,
  displays,
  toggles,
  onClose,
}: {
  anchor: HTMLElement;
  displays: Display[];
  toggles: Toggle[];
  onClose: () => void;
}) {
  const { menu, pos, submenu, toggle } = useOptionsMenu(anchor, onClose);
  if (!pos) return null;
  return createPortal(
    <div
      ref={menu}
      className="menu-popup item-menu opens-left"
      role="menu"
      aria-label="Display options"
      style={{ top: pos.top, right: window.innerWidth - pos.right }}
      data-testid="display-menu"
    >
      {displays.map((d) =>
        submenu(
          d.key,
          d.label,
          d.choices.find((c) => c.value === d.value)?.label ?? "",
          d.choices.map<MenuOption>((c) => ({
            value: c.value,
            label: c.label,
            checked: c.value === d.value,
            radio: true,
            icon: c.icon,
            onPick: () => {
              d.onChange(c.value);
              onClose();
            },
          })),
        ),
      )}
      {toggles.map((t) => (
        <span key={t.key}>
          {toggle(t.label, t.on, () => {
            t.onChange(!t.on);
            onClose();
          })}
        </span>
      ))}
    </div>,
    document.body,
  );
}

/** A chip for each filter that is on, which removes it, and a button that
 *  removes them all; nothing when no filter is on. */
export function FilterChips({
  filters,
  toggles,
  onReset,
}: {
  filters: Filter[];
  toggles: Toggle[];
  onReset: () => void;
}) {
  const chips = [
    ...filters
      .filter((f) => f.value !== f.off)
      .map((f) => {
        const values = valuesOf(f);
        // one chip for a filter, naming each of its values
        const choice = values.length === 1 ? f.choices.find((c) => c.value === values[0]) : undefined;
        return {
          key: f.key,
          label: f.label,
          value: f.multi ? labelOf(f) : (choice?.label ?? f.value),
          mark: choice?.mark,
          remove: () => f.onChange(f.off),
        };
      }),
    ...toggles
      .filter((t) => t.on)
      .map((t) => ({ key: t.key, label: t.label, value: "", mark: undefined, remove: () => t.onChange(false) })),
  ];
  if (!chips.length) return null;
  return (
    <div className="filter-chips" data-testid="filter-chips">
      {chips.map((c) => (
        <span key={c.key} className="filter-chip pill pill-outline" data-testid="filter-chip">
          {c.mark ? <span className="filter-chip-mark">{c.mark}</span> : null}
          <span className="filter-chip-label">{c.value ? `${c.label}: ` : c.label}</span>
          {c.value ? <span className="filter-chip-value">{c.value}</span> : null}
          <button
            type="button"
            className="filter-chip-remove"
            aria-label={`Remove the ${c.label} filter`}
            onClick={c.remove}
          >
            <X size={12} />
          </button>
        </span>
      ))}
      {chips.length > 1 ? (
        <button type="button" className="filter-chips-clear" onClick={onReset}>
          Clear filters
        </button>
      ) : null}
    </div>
  );
}

/** The choice of grouping a list by project, by repository, or none. */
export function groupingDisplay(value: Layout, onChange: (layout: Layout) => void): Display {
  return {
    key: "grouping",
    label: "Grouping",
    value,
    choices: [
      { value: "project", label: "Project", icon: LayoutGrid },
      { value: "repository", label: "Repository", icon: FolderGit2 },
      { value: "list", label: "None", icon: List },
    ],
    onChange: (next) => onChange(next as Layout),
  };
}
