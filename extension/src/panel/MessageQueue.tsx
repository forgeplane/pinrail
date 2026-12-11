// The messages the agent has not received yet, a line each at the top of
// the message box, as the app shows them: what each says, when it goes to
// the agent, and Delete while it waits. A message joins the thread once
// the agent receives it.

import { api, errorMessage, messageState, waitsUntil, withoutAttachments, type SessionMessage } from "@pinrail/client";
import { PickText } from "@pinrail/thread";
import { SentPill } from "./SentPill";
import { Clock, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import type { SessionRef } from "../shared/originMemory";

export function MessageQueue({
  messages,
  session,
  onChanged,
  onError,
}: {
  messages: SessionMessage[];
  session: SessionRef;
  onChanged: () => void;
  onError: (error: unknown, failed: string) => void;
}) {
  const [deleting, setDeleting] = useState<Set<number>>(() => new Set());
  if (!messages.length) return null;
  const remove = (message: SessionMessage) => {
    if (deleting.has(message.id)) return;
    setDeleting((was) => new Set(was).add(message.id));
    api.deleteMessage(session.agent, session.id, message.id).then(onChanged, (e: unknown) => {
      setDeleting((was) => {
        const now = new Set(was);
        now.delete(message.id);
        return now;
      });
      onError(e, errorMessage(e, "The message was not deleted."));
    });
  };
  return (
    <ul className="message-queue" aria-label="Messages waiting for the agent">
      {messages.map((message) => {
        const state = message.state ?? "queued";
        const warn = state === "unconfirmed";
        const text = withoutAttachments(message.text).trim();
        return (
          <li
            key={message.id}
            className={`message-queue-line${warn ? " is-warning" : ""}`}
            data-testid="waiting-message"
            title={`${message.text}\n${messageState(message)}`}
          >
            {warn ? <TriangleAlert size={12} aria-hidden /> : <Clock size={12} aria-hidden />}
            <span className="message-queue-text">
              <PickText
                text={text}
                renderPick={(pick, key) => <SentPill key={key} message={message.id} text={text} pick={pick} />}
              />
            </span>
            <span className="message-queue-when">{waitsUntil(message)}</span>
            {state === "queued" || state === "unconfirmed" ? (
              <button
                type="button"
                className="message-queue-delete"
                aria-label="Delete the message"
                title="Delete it: the agent has not received it yet"
                disabled={deleting.has(message.id)}
                onClick={() => remove(message)}
              >
                <X size={12} />
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
