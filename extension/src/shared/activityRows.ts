// What the side panel's list of an agent's commands says: a heading that
// counts the scripts and actions apart from the reads, and a row for each
// command with its title, the command under it, and the result's size and
// time.

import type { Activity } from "./share";

/** The commands that act on the page, which the person allows per session. */
export const ACTIONS = ["navigate", "eval", "click", "type", "press", "select", "upload", "drag", "dialog"];

/** Options the CLI sends at their default values, which say nothing. */
const DEFAULTS: Record<string, string[]> = { dom: ["--depth 4"] };

export type RowKind = "read" | "action" | "refused" | "failed";

export type ActivityRow = {
  kind: RowKind;
  /** the agent's title, or else the command */
  title: string;
  /** the command, under a title; null when the title is the command */
  command: string | null;
  /** why it was refused or failed */
  why: string | null;
  /** the result's size and how long it took, such as `9 items · 120 ms` */
  meta: string | null;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The heading's parts, such as `Ran 1 script`, `read 2×` and `1 refused`. */
export function activitySummary(entries: Activity[]): { text: string; warn?: boolean }[] {
  let scripts = 0;
  let actions = 0;
  let reads = 0;
  let refused = 0;
  let failed = 0;
  for (const entry of entries) {
    if (entry.refused) refused += entry.count;
    else if (entry.error) failed += entry.count;
    else if (entry.command === "eval") scripts += entry.count;
    else if (ACTIONS.includes(entry.command)) actions += entry.count;
    else reads += entry.count;
  }
  const parts: { text: string; warn?: boolean }[] = [];
  if (scripts) parts.push({ text: `ran ${plural(scripts, "script", "scripts")}` });
  if (actions) parts.push({ text: plural(actions, "action", "actions") });
  if (reads) parts.push({ text: `read ${reads}×` });
  if (refused) parts.push({ text: `${refused} refused`, warn: true });
  if (failed) parts.push({ text: `${failed} failed`, warn: true });
  if (parts.length) parts[0] = { ...parts[0], text: parts[0].text[0].toUpperCase() + parts[0].text.slice(1) };
  return parts;
}

/** The script of an eval entry, from its options. */
function scriptOf(entry: Activity): string | null {
  if (entry.command !== "eval") return null;
  return entry.detail.startsWith("--expression ") ? entry.detail.slice("--expression ".length) : entry.detail;
}

/** The entry's options, without those at their default values. */
function options(entry: Activity): string {
  let detail = ` ${entry.detail} `;
  for (const option of DEFAULTS[entry.command] ?? []) detail = detail.replace(` ${option} `, " ");
  return detail.trim();
}

const duration = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

export function activityRow(entry: Activity): ActivityRow {
  const kind: RowKind = entry.refused
    ? "refused"
    : entry.error
      ? "failed"
      : ACTIONS.includes(entry.command)
        ? "action"
        : "read";
  const script = scriptOf(entry);
  const command = script
    ? `eval · ${plural(script.split("\n").length, "line", "lines")}`
    : (entry.label ?? [entry.command, options(entry)].filter(Boolean).join(" "));
  const title = entry.title ?? (script ? script.split("\n")[0] : command);
  const meta = [entry.size, entry.ms === undefined ? undefined : duration(entry.ms)].filter(Boolean).join(" · ");
  return {
    kind,
    title,
    command: title === command ? null : command,
    why: entry.error ?? null,
    meta: meta || null,
  };
}

const bytes = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

/** How big a command's result was, in the unit it reads in; undefined when that says nothing. */
export function resultSize(command: string, result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const r = result as Record<string, unknown>;
  if (command === "screenshot" && typeof r.width === "number") return `${r.width} × ${r.height}`;
  if (Array.isArray(r.value)) return plural(r.value.length, "item", "items");
  for (const key of ["html", "markdown", "text"])
    if (typeof r[key] === "string") return bytes((r[key] as string).length);
  if (command === "eval" || command === "dom" || command === "styles" || command === "storage")
    return bytes(JSON.stringify(r).length);
  return undefined;
}
