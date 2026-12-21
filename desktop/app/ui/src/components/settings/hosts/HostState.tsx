import type { Tone } from "./format";

/** A state as a coloured dot and its name, with a detail after it. */
export function HostState({ label, tone, detail }: { label: string; tone: Tone | "off"; detail?: string }) {
  return (
    <span className={`host-state is-${tone}`}>
      <i aria-hidden />
      <span>{label}</span>
      {detail ? <small>{detail}</small> : null}
    </span>
  );
}
