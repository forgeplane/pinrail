import type { Host } from "../../../api/runtime";
import { useHostAgents } from "./HostAgents";
import { installProgress, stateOf } from "./format";

/** A host in the list of Settings › Hosts: its name, a dot in the colour
 *  of its state, and a line under it with its destination, its direct
 *  route and how many agents it has, or what is wrong. Clicking it shows its page beside the
 *  list. */
export function HostRow({ host, selected, onSelect }: { host: Host; selected: boolean; onSelect: () => void }) {
  const local = host.kind === "local";
  const state = stateOf(host);
  const linked = host.link.connection?.state === "ready";
  const probe = host.link.probe;
  const agents = useHostAgents(host, !local && linked && host.link.install !== "uninstalling");
  const installing = host.link.state === "logged_in" && host.link.install === "installing";
  const count = agents.found?.length ?? (linked ? null : probe?.supported ? probe.agents.length : null);
  const where = local ? "Agents run here" : host.kind === "direct" ? "Paired with a code" : host.target;
  const good = state.tone === "ok" || state.tone === "neutral";
  const parts: { text: string; tone?: string }[] = installing
    ? [{ text: installProgress(host)?.text ?? "Installing Pinrail…" }]
    : [
        good ? { text: where ?? "" } : { text: state.label, tone: state.tone },
        ...(good && host.link.connection?.route === "direct" && state.detail ? [{ text: state.detail }] : []),
        ...(count === null
          ? []
          : [{ text: count === 0 ? "No agents" : `${count} ${count === 1 ? "agent" : "agents"}` }]),
      ];
  return (
    <button
      type="button"
      className={`host-item ${selected ? "is-selected" : ""}`}
      aria-label={host.name}
      aria-current={selected ? "page" : undefined}
      data-testid={`host-${host.id}`}
      onClick={onSelect}
    >
      <span className="host-item-name">{host.name}</span>
      <span className={`host-item-dot is-${state.tone}`} role="img" aria-label={state.label} />
      <span className="host-item-line" data-testid="host-item-line">
        {parts.map((part, i) => (
          <span key={i} className={part.tone ? `is-${part.tone}` : undefined}>
            {part.text}
          </span>
        ))}
      </span>
    </button>
  );
}
