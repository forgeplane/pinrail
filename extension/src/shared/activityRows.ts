// What the side panel's list of an agent's commands says: a heading that
// counts the scripts and actions apart from the reads, and a row for each
// command with its title, the command under it, and the result's size and
// time.

import type { Activity } from "./share";

/** The commands that act on the page, which the person allows per session. */
export const ACTIONS = [
  "navigate",
  "eval",
  "click",
  "hover",
  "type",
  "press",
  "select",
  "upload",
  "drag",
  "dialog",
  "throttle",
];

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
  /** the script of an eval, which the row opens into */
  script: string | null;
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
  if (entry.script !== undefined) return entry.script;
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
    script,
  };
}

const bytes = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

/** How big a command's result was, in the unit it reads in; undefined when that says nothing. */
export function resultSize(command: string, result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const r = result as Record<string, unknown>;
  if (command === "screenshot" && typeof r.width === "number") return `${r.width} × ${r.height}`;
  if (command === "a11y" && Array.isArray(r.problems)) return plural(r.problems.length, "problem", "problems");
  // an action answers what it acted on, which is no result to measure
  if (ACTIONS.includes(command) && command !== "eval") return undefined;
  if (Array.isArray(r.value)) return plural(r.value.length, "item", "items");
  for (const key of ["html", "markdown", "text"])
    if (typeof r[key] === "string") return bytes((r[key] as string).length);
  if (command === "eval" || command === "dom" || command === "styles" || command === "storage")
    return bytes(JSON.stringify(r).length);
  return undefined;
}

/** The most of a script's result the extension keeps for the person. */
export const RESULT_BYTES = 64 * 1024;
/** How many scripts' results the extension keeps, the newest first. */
export const RESULTS_KEPT = 40;
/** Where the kept results are stored, by the id their entry names. */
export const RESULTS = "results";

export type KeptResult = { text: string; cut: boolean; threw?: boolean };
export type Results = Record<string, KeptResult>;

/** What the person can read of a script's result: its value as JSON, or what it threw. */
export function keptResult(result: unknown): KeptResult {
  const r = (result ?? {}) as Record<string, unknown>;
  const threw = typeof r.threw === "string";
  const text = threw
    ? (r.threw as string)
    : "value" in r
      ? (JSON.stringify(r.value) ?? "undefined")
      : typeof r.json === "string"
        ? r.json
        : JSON.stringify(r);
  return { text: text.slice(0, RESULT_BYTES), cut: text.length > RESULT_BYTES, ...(threw ? { threw } : {}) };
}

/** Adds a result, and drops the oldest beyond those kept. */
export function withResult(results: Results, id: string, kept: KeptResult): Results {
  const ids = Object.keys(results).filter((known) => known !== id);
  const keep = ids.slice(Math.max(0, ids.length - RESULTS_KEPT + 1));
  return { ...Object.fromEntries(keep.map((known) => [known, results[known]])), [id]: kept };
}

/** The start of a result, on one line. */
export function resultPreview(kept: KeptResult): string {
  const line = kept.text.replace(/\s+/g, " ");
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}
