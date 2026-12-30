import type { Host } from "../../../api/runtime";
import { runningState, type Running } from "../../../lib/useRunning";
import { HostIcon } from "../../HostIcon";
import { StateMark } from "./StateMark";
import { stateOf } from "./format";

type Part = { text: string; tone?: "warn" | "danger" };

/** What runs on a host, counted by state, those that need the person
 *  first. Only they have a colour. Idle sessions are counted when there is
 *  nothing else to say, as the line is short. */
function runningParts(running: Running[]): Part[] {
  if (!running.length) return [{ text: "Nothing running" }];
  const count = (...states: string[]) => running.filter((r) => states.includes(runningState(r))).length;
  const needs = count("needs_you");
  const others: [number, string][] = [
    [count("working"), "working"],
    [count("finished"), "finished"],
    [count("unknown"), "running"],
  ];
  const idle = count("idle", "stopped");
  if (idle === running.length) return [{ text: `${idle} idle` }];
  return [
    ...(needs ? [{ text: `${needs} ${needs === 1 ? "needs" : "need"} you`, tone: "warn" as const }] : []),
    ...others.filter(([n]) => n).map(([n, word]) => ({ text: `${n} ${word}` })),
  ];
}

/** A host in the list of Settings › Hosts: its name with a dot for
 *  its state, and under it what runs there, or what is wrong. Clicking it shows its page beside the
 *  list. */
export function HostRow({
  host,
  running,
  selected,
  onSelect,
}: {
  host: Host;
  /** what runs on it, or null until it is read */
  running: Running[] | null;
  selected: boolean;
  onSelect: () => void;
}) {
  const { label: state, tone, detail } = stateOf(host);
  // who uses it, where the route of a connected one is not shown
  const label = tone !== "ok" && detail ? `${state} ${detail}` : state;
  const parts: Part[] =
    tone === "ok"
      ? running
        ? runningParts(running)
        : [{ text: label }]
      : [{ text: label, tone: tone === "neutral" ? undefined : tone }];
  return (
    <button
      type="button"
      className={`host-item ${selected ? "is-selected" : ""}`}
      aria-label={host.name}
      aria-current={selected ? "page" : undefined}
      data-testid={`host-${host.id}`}
      onClick={onSelect}
    >
      <HostIcon host={host} />
      <span className="host-item-name">{host.name}</span>
      <StateMark tone={tone} title={label} />
      <span className="host-item-line" data-testid="host-item-line">
        {parts.map((part) => (
          <span key={part.text} className={part.tone ? `is-${part.tone}` : undefined}>
            {part.text}
          </span>
        ))}
      </span>
    </button>
  );
}
