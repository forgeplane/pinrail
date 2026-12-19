// What the sidebar shows of the agents' subscription limits: how much is
// left of each, when it starts again, and whether one is nearly used up.

import type { AgentUsage, UsageLimit } from "@pinrail/client";

/** At this percentage left or below, a limit is marked as low. */
const LOW = 20;

export type Level = "ok" | "low" | "out";

/** The percentage left of a limit, whole. What is nearly used up is 1%:
 *  0% means that nothing is left. */
export function left(limit: UsageLimit): number {
  const rest = Math.min(100, Math.max(0, 100 - limit.used_percent));
  return rest > 0 ? Math.max(1, Math.round(rest)) : 0;
}

export function levelOf(percent: number): Level {
  return percent <= 0 ? "out" : percent <= LOW ? "low" : "ok";
}

/** Whether the limit started again since it was read, so that what it says
 *  is no longer so. */
export const isPast = (limit: UsageLimit, now: number) => !!limit.resets_at && Date.parse(limit.resets_at) <= now;

/** The level of the limit with the least left, over every agent. */
export function lowest(agents: AgentUsage[], now: number): Level {
  const all = agents.flatMap((a) => a.limits.filter((l) => !isPast(l, now)).map(left));
  return levelOf(Math.min(100, ...all));
}

/** The limits to show of an agent: without those that apply to some models
 *  only and that are not in use, unless it has no others. */
export function shown(limits: UsageLimit[]): UsageLimit[] {
  const used = limits.filter((l) => !l.scope || l.used_percent > 0 || l.resets_at);
  return used.length ? used : limits;
}

/** A limit's label, with the models it is for. */
export const labelOf = (limit: UsageLimit) =>
  limit.scope ? `${limit.scope}, ${limit.label.toLowerCase()}` : limit.label;

/** The time until a limit starts again, in its two largest units: `2h 10m`
 *  or `4d 23h`. Empty when it is not known or has passed. */
export function until(iso: string | null, now: number): string {
  const minutes = iso ? Math.ceil((Date.parse(iso) - now) / 60_000) : 0;
  if (!(minutes > 0)) return "";
  const parts: [number, string][] =
    minutes >= 1440
      ? [
          [Math.floor(minutes / 1440), "d"],
          [Math.floor((minutes % 1440) / 60), "h"],
        ]
      : [
          [Math.floor(minutes / 60), "h"],
          [minutes % 60, "m"],
        ];
  return parts
    .filter(([n]) => n > 0)
    .map(([n, unit]) => `${n}${unit}`)
    .join(" ");
}
