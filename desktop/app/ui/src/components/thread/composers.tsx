// The box under a thread while no question waits: a message to the agent,
// or a disabled box when there is nothing to answer.

import { Network, X } from "lucide-react";
import { useRef, useState } from "react";
import { api, errorMessage } from "../../api/client";
import { readStored, writeStored } from "../../lib/storage";
import { useConnected } from "../../state/live";
import { useToast } from "../../state/toasts";
import { listed } from "../../lib/format";
import { ComposeField } from "../ComposeField";
import type { TextBox } from "../PillField";
import { useItemPicker } from "../ItemPicker";
import { useMentionPicker } from "../MentionPicker";
import { withReviewHint } from "../../lib/reviewPicker";
import type { SessionMessage } from "../../api/types";
import { MessageQueue } from "./messages";
import { AttachButton } from "../AttachButton";
import { Tooltip } from "../Tooltip";
import { calledBy, useRunningUnder } from "./useRunningUnder";
import { MessageFileChips, sessionStore, useMessageFiles, withPaths } from "./messageFiles";
import { useMessageHistory } from "./messageHistory";

/** Where a message typed but not sent is kept, by session, while the
 *  window is open. */
const draftKey = (session: { agent: string; id: string }) => `pinrail:draft:message:${session.agent}:${session.id}`;

/** The box under the thread while no question waits: a message to the
 *  agent, typed into its terminal as a prompt when Pinrail runs it
 *  (`typed`), and otherwise received with its next status. `#` lists the
 *  work items, those of `repo` first, and `@` the other sessions and the reviews. The messages that still wait on the
 *  agent show at the top of the box, and Up and Down recall the messages
 *  sent before. While agents run under the session, a button sends the
 *  next message to them too. */
export function MessageComposer({
  session,
  repo,
  typed,
  waiting = [],
  sent = [],
  onSent,
}: {
  session: { agent: string; id: string };
  repo: string | null;
  typed: boolean;
  /** the messages the agent has not received yet, oldest first */
  waiting?: SessionMessage[];
  /** the texts of the messages sent to the session, oldest first */
  sent?: string[];
  onSent: () => void;
}) {
  const connected = useConnected();
  const toast = useToast();
  // what is typed stays with its session, through a visit to another page
  // or session, until it is sent
  const key = draftKey(session);
  const [draft, setDraft] = useState(() => ({ key, text: readStored(key, { session: true }) ?? "" }));
  if (draft.key !== key) setDraft({ key, text: readStored(key, { session: true }) ?? "" });
  const text = draft.key === key ? draft.text : "";
  const setText = (next: string) => {
    setDraft({ key, text: next });
    writeStored(key, next || null, { session: true });
  };
  const box = useRef<TextBox>(null);
  const picker = useItemPicker({ box, value: text, onChange: setText, repo });
  const mentionPicker = useMentionPicker({ box, value: text, onChange: setText, repo, session });
  const history = useMessageHistory({ box, key, sent, text, setText });
  const [busy, setBusy] = useState(false);
  const attached = useMessageFiles(sessionStore(session), (message) => toast(message));
  const under = useRunningUnder(session);
  // for the next message to this session only
  const [toUnder, setToUnder] = useState<string | null>(null);
  const all = toUnder === key && under.length > 0;
  const agents = under.length === 1 ? "1 agent" : `${under.length} agents`;
  const toggle = () => {
    setToUnder(all ? null : key);
    box.current?.focus();
  };
  const empty = !text.trim() && !attached.files.length;
  const send = async () => {
    if (empty || busy || attached.saving) return;
    setBusy(true);
    try {
      const answer = await api.sendMessage(
        session.agent,
        session.id,
        withPaths(withReviewHint(text), attached.files),
        crypto.randomUUID(),
        all ? { under: true } : undefined,
      );
      setToUnder(null);
      const missed = (answer?.copies ?? []).filter((copy) => copy.error);
      if (missed.length) toast(`The message was not sent to ${listed(missed.map(calledBy))}.`, "danger");
      // the box may show another session by now: only the sent one is cleared
      writeStored(key, null, { session: true });
      setDraft((d) => (d.key === key ? { key, text: "" } : d));
      attached.clear();
      history.reset();
      onSent();
    } catch (e) {
      toast(errorMessage(e, "The message was not sent."));
    } finally {
      setBusy(false);
    }
  };
  const queue = waiting.length ? <MessageQueue messages={waiting} session={session} onChanged={onSent} /> : null;
  const chips = <MessageFileChips files={attached.files} onRemove={attached.remove} />;
  return (
    <div className={`thread-composer ${busy ? "is-busy" : ""}`} {...attached.handlers}>
      <ComposeField
        value={text}
        onChange={setText}
        label="Message to the agent"
        placeholder="Message the agent"
        onSubmit={send}
        boxRef={box}
        pills
        onKeyDown={history.onKeyDown}
        above={
          queue || all || attached.files.length ? (
            <>
              {queue}
              {all ? (
                <div className="message-to-all" data-testid="message-to-all">
                  <Network size={13} aria-hidden />
                  <span className="truncate" title={under.map(calledBy).join(", ")}>
                    To this session and {agents}: <strong>{under.map(calledBy).join(", ")}</strong>
                  </span>
                  <Tooltip label="Send only to this session" side="top">
                    <button type="button" aria-label="Send only to this session" onClick={toggle}>
                      <X size={12} />
                    </button>
                  </Tooltip>
                </div>
              ) : null}
              {chips}
            </>
          ) : null
        }
        lead={
          under.length ? (
            <Tooltip
              label={
                under.length === 1
                  ? "Also send to the running agent under it"
                  : `Also send to the ${agents} running under it`
              }
              side="top"
            >
              <button
                type="button"
                className={`compose-icon compose-to-all ${all ? "is-on" : ""}`}
                aria-label={`Also send to the ${agents} running under it`}
                aria-pressed={all}
                disabled={busy}
                data-testid="send-to-all"
                onClick={toggle}
              >
                <Network size={14} aria-hidden />
                {under.length}
              </button>
            </Tooltip>
          ) : null
        }
        tools={<AttachButton label="Attach files" onFiles={attached.attach} disabled={busy} className="compose-icon" />}
        keys="Enter to send · Shift+Enter for a new line"
        send={{
          label: connected ? "Send the message to the agent" : "Reconnect to send",
          name: "Send the message",
          keys: ["Enter"],
          disabled: busy || !connected || empty || attached.saving,
          testId: "send-message",
        }}
      />
      {picker}
      {mentionPicker}
      <p className="thread-composer-hint faint">
        {all
          ? "Each agent receives it as your prompt, or with its next status. Paste or drop files to attach them."
          : typed
            ? "Sends to the agent's terminal as your prompt. Paste or drop files to attach them."
            : "The agent receives your message the next time it reports a status. Paste or drop files to attach them."}
      </p>
    </div>
  );
}

export function IdleComposer() {
  return (
    <div className="thread-composer is-idle">
      <ComposeField
        value=""
        onChange={() => {}}
        label="Comment to the agent"
        placeholder="No question is waiting for an answer"
        disabled
      />
    </div>
  );
}
