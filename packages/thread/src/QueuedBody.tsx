// The text of a message that waits above the message box: one line, which a
// click opens whole.

import { Tooltip } from "@pinrail/terminal/ui/Tooltip";
import type { ReactNode } from "react";
import { Folded } from "./Folded";

export function QueuedBody({
  icon,
  state,
  warn = false,
  open,
  onToggle,
  line,
  start,
  whole,
}: {
  icon: ReactNode;
  /** what the message waits for, in its tooltip */
  state: string;
  warn?: boolean;
  open: boolean;
  onToggle: () => void;
  /** the message on one line, with nothing in it to click or focus */
  line: ReactNode;
  /** the message in its tooltip, which shows its start */
  start: ReactNode;
  /** the message once it is open */
  whole: ReactNode;
}) {
  return (
    <>
      <Tooltip
        side="top"
        label={
          <span className="message-queue-tip">
            {open ? null : <Folded button={false}>{start}</Folded>}
            <span className={`message-queue-tip-state ${warn ? "is-warning" : ""}`}>
              {icon}
              {state}
            </span>
          </span>
        }
      >
        <button
          type="button"
          className="message-queue-body"
          aria-expanded={open}
          aria-label={open ? "Close the message" : undefined}
          onClick={onToggle}
        >
          <span className="message-queue-icon" aria-hidden>
            {icon}
          </span>
          {open ? null : line}
          <span className="visually-hidden" data-testid="message-state">
            {state}
          </span>
        </button>
      </Tooltip>
      {open ? (
        // a click closes it, unless it follows a link, presses a button or
        // ends a selection
        <div
          className="message-queue-open"
          data-testid="waiting-message-open"
          onClick={(event) => {
            if ((event.target as HTMLElement).closest("a, button")) return;
            if (window.getSelection()?.isCollapsed === false) return;
            onToggle();
          }}
        >
          {whole}
        </div>
      ) : null}
    </>
  );
}
