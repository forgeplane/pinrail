import { KeyRound, QrCode } from "lucide-react";

/** How a server is added: with SSH, or by pairing with a code. */
export type AddMode = "ssh" | "code";

const WAYS = [
  { mode: "ssh", icon: KeyRound, label: "With SSH", text: "You can log in to the host with ssh." },
  { mode: "code", icon: QrCode, label: "Pair with a code", text: "Without SSH, such as over Tailscale." },
] as const;

/** The head of Add a remote host, with the choice of how. */
export function AddHostHead({
  mode,
  onMode,
  disabled,
}: {
  mode: AddMode;
  onMode: (mode: AddMode) => void;
  disabled?: boolean;
}) {
  return (
    <>
      <div className="dialog-head">
        <h2 id="add-host-title">Add a remote host</h2>
      </div>
      <div className="add-host-ways" role="radiogroup" aria-label="How Pinrail reaches the host">
        {WAYS.map(({ mode: way, icon: Icon, label, text }) => (
          <label key={way} className="add-host-way">
            <input
              type="radio"
              name="add-host-way"
              aria-label={label}
              aria-description={text}
              checked={mode === way}
              disabled={disabled}
              onChange={() => onMode(way)}
            />
            <Icon size={16} aria-hidden="true" />
            <span>
              <b>{label}</b>
              <span>{text}</span>
            </span>
          </label>
        ))}
      </div>
    </>
  );
}
