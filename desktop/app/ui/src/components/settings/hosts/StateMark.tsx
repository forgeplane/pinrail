import type { Tone } from "./format";

/** The dot of a host's state: green when it can be used, yellow for a
 *  warning, red for an error, and grey while Pinrail works on it. */
export function StateMark({ tone, title }: { tone: Tone; title?: string }) {
  return <span className={`host-state-mark is-${tone}`} title={title} data-testid="host-state-mark" />;
}
