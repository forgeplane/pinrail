import { ChevronRight, Laptop, MoreHorizontal, Pencil, Server, Trash2 } from "lucide-react";
import { useState, type MouseEvent } from "react";
import type { Host } from "../../../api/runtime";
import { PopoverMenu } from "../../PopoverMenu";
import { useHostAgents } from "./HostAgents";
import { HostLogin } from "./HostLogin";
import { stateOf, installProgress } from "./format";
import { HostState } from "./HostState";
import { useHostsEvery } from "./polling";
import { HostProblem, localProblems, problems, useTryAgain, type HostActions, type Problem } from "./problems";

/** Whether a click landed on a control of the row, which handles it. */
const onControl = (event: MouseEvent) => !!(event.target as HTMLElement).closest("button, a, input, details, pre");

/** A host's row: its name and destination, how many agents it has, its
 *  state and its menu, then its most pressing problem with the button that
 *  fixes it. Clicking a server's row opens its page. */
export function HostRow({
  host,
  loggingIn,
  actions,
  onOpen,
}: {
  host: Host;
  /** whether its login is open, in place of the problem it fixes */
  loggingIn: boolean;
  actions: HostActions;
  /** opens the server's page; this computer has none */
  onOpen?: () => void;
}) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [more, setMore] = useState(false);
  const { trying, tried, tryAgain } = useTryAgain(host, actions.onTryAgain);
  const local = host.kind === "local";
  const state = trying ? { label: "Checking…", tone: "neutral" as const } : stateOf(host);
  const probe = host.link.probe;
  const linked = host.link.connection?.state === "ready";
  const agents = useHostAgents(host, !local && linked && host.link.install !== "uninstalling");
  const installing = host.link.state === "logged_in" && host.link.install === "installing";
  // the install reports where it is through the host's state
  useHostsEvery(installing ? 500 : null);
  const progress = installing ? installProgress(host) : null;
  const count = agents.found?.length ?? (linked ? null : probe?.supported ? probe.agents.length : null);
  const list: Problem[] = local
    ? localProblems(host, actions.onTakeOver)
    : loggingIn || installing
      ? []
      : problems(host, { ...actions, onTryAgain: tryAgain, trying, tried }, agents);
  const shown = more ? list : list.slice(0, 1);
  return (
    <div
      className={`host-row ${onOpen ? "is-openable" : ""}`}
      data-testid={`host-${host.id}`}
      onClick={(event) => {
        if (onOpen && !onControl(event)) onOpen();
      }}
    >
      <span className="settings-row-icon">{local ? <Laptop size={15} /> : <Server size={15} />}</span>
      <div className="host-row-text">
        <div className="settings-label">{host.name}</div>
        <div className="settings-desc">
          {local ? (
            "Agents run here."
          ) : host.kind === "direct" ? (
            "Paired with a code"
          ) : (
            <span className="mono">{host.target}</span>
          )}
        </div>
      </div>
      <span className="host-row-count" data-testid="host-agent-count">
        {count === null ? null : count === 0 ? "No agents" : `${count} ${count === 1 ? "agent" : "agents"}`}
      </span>
      <HostState {...state} />
      <div className="host-row-actions">
        {local ? null : (
          <>
            <button
              type="button"
              className="bar-button"
              aria-label={`Actions for ${host.name}`}
              aria-haspopup="menu"
              onClick={(event) => setMenu(event.currentTarget)}
            >
              <MoreHorizontal size={15} />
            </button>
            <button
              type="button"
              className="bar-button host-row-open"
              aria-label={`Open ${host.name}`}
              onClick={onOpen}
            >
              <ChevronRight size={15} />
            </button>
          </>
        )}
      </div>
      {progress ? (
        <div className="host-install-progress host-row-progress" role="status">
          <span>{progress.text}</span>
          <progress
            aria-label={progress.text}
            max={1}
            {...(progress.share === null ? {} : { value: progress.share })}
          />
        </div>
      ) : null}
      {loggingIn ? <HostLogin host={host} onDone={actions.onLoginDone} /> : null}
      {shown.map((problem, i) => (
        <HostProblem
          key={i}
          problem={problem}
          more={
            !more && i === 0 && list.length > 1 ? { count: list.length - 1, onClick: () => setMore(true) } : undefined
          }
        />
      ))}
      {menu ? (
        <PopoverMenu
          anchor={menu}
          label={`Actions for ${host.name}`}
          entries={[
            { label: "Rename", icon: Pencil, onPick: actions.onRename },
            { label: "Remove", icon: Trash2, onPick: actions.onRemove, danger: true },
          ]}
          align="right"
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}
