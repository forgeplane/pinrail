import { Segmented } from "../controls";

/** How a host is added: with SSH, or by pairing with a code. */
export type AddMode = "ssh" | "code";

/** The head of Add a host, with the choice of how. */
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
    <div className="dialog-head add-host-head">
      <h2 id="add-host-title">Add a host</h2>
      <Segmented
        label="How Pinrail reaches the host"
        value={mode}
        options={[
          { value: "ssh", label: "With SSH" },
          { value: "code", label: "Pair with a code" },
        ]}
        disabled={disabled}
        onChange={onMode}
      />
    </div>
  );
}
