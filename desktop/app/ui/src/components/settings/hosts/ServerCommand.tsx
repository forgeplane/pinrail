import { CopyButton } from "../../CopyButton";

/** A command to run on the server, with a button that copies it. */
export function ServerCommand({ command }: { command: string }) {
  return (
    <span className="server-command">
      <code className="mono">{command}</code>
      <CopyButton text={command} label="Copy the command" ariaLabel={`Copy ${command}`} />
    </span>
  );
}
