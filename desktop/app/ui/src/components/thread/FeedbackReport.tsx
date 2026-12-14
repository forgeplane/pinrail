// A feedback report an agent sent with `pinrail feedback`, as the agent's
// message in its session's thread. While it waits, the person can edit the
// subject and the message, remove files, include the diagnostics and give a
// reply address, then send it to the Pinrail team or not. Once it has ended,
// it shows what was sent, or that it was not.

import { AgentIcon } from "@pinrail/agent-icons";
import { MessageSquareWarning, X } from "lucide-react";
import { memo, useState } from "react";
import { api } from "../../api/client";
import type { Review } from "../../api/types";
import { age, size, stamp } from "../../lib/format";
import { useConnected } from "../../state/live";
import { useToast } from "../../state/toasts";
import { gatherDiagnostics, rememberFeedbackEmail, remembered } from "../FeedbackDialog";
import { NoteFiles, useReviewFileUrl, useSaveReviewFile } from "../NoteFiles";

type Report = { subject?: string; message?: string; kind?: "problem" | "idea"; cli_version?: string };
type Sent = { subject?: string; message?: string; files?: string[]; email?: string; automatic?: boolean };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const FeedbackReport = memo(function FeedbackReport({ review, onDone }: { review: Review; onDone: () => void }) {
  const report = (review.payload ?? {}) as Report;
  const pending = review.status === "pending";
  const agent = review.requested_by ?? "The agent";
  return (
    <section
      id={`set-${review.id}`}
      className={`feedback-report msg ${pending ? "is-pending" : ""}`}
      aria-label={review.title}
      data-testid="feedback-report"
    >
      <span className="msg-avatar">
        <AgentIcon requestedBy={review.requested_by} size={14} />
      </span>
      <div className="msg-col">
        <div className="msg-meta">
          <span className="text">{agent}</span> {pending ? "has" : "had"}{" "}
          {report.kind === "idea" ? "an idea" : "a problem"} to report to the Pinrail team ·{" "}
          <span className="thread-age" title={stamp(review.created_at)}>
            {age(review.created_at)} ago
          </span>
          {pending ? <span className="msg-waiting">waiting for you</span> : null}
        </div>
        {pending ? <ReportForm review={review} report={report} onDone={onDone} /> : <Ended review={review} />}
      </div>
    </section>
  );
});

function ReportForm({ review, report, onDone }: { review: Review; report: Report; onDone: () => void }) {
  const connected = useConnected();
  const toast = useToast();
  const [subject, setSubject] = useState(report.subject ?? "");
  const [message, setMessage] = useState(report.message ?? "");
  const [files, setFiles] = useState(() => (review.attachments ?? []).map((file) => file.name));
  const [includeDiagnostics, setIncludeDiagnostics] = useState(false);
  const [email, setEmail] = useState(remembered);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const kept = (review.attachments ?? []).filter((file) => files.includes(file.name));
  const ready = subject.trim() !== "" && message.trim() !== "" && (!email.trim() || EMAIL.test(email.trim()));

  const send = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setProblem(null);
    try {
      const data: Record<string, unknown> = { subject: subject.trim(), message: message.trim(), files };
      if (email.trim()) data.email = email.trim();
      if (includeDiagnostics) data.diagnostics = await gatherDiagnostics();
      await api.decide(review.id, data, "");
      if (email.trim()) rememberFeedbackEmail(email.trim());
      toast("Feedback sent to the Pinrail team");
      onDone();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "The feedback was not sent.");
    } finally {
      setBusy(false);
    }
  };

  const skip = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.discard(review.id, "Not sent to the Pinrail team");
      onDone();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "The report could not be closed.");
    } finally {
      setBusy(false);
    }
  };

  const added = [
    review.requested_by,
    report.cli_version ? `pinrail CLI ${report.cli_version}` : null,
    "the app's version and your operating system",
  ].filter(Boolean);
  return (
    <div className="msg-body feedback-report-form">
      <label className="feedback-field">
        <span>Subject</span>
        <input
          type="text"
          className="feedback-input"
          maxLength={200}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
        />
      </label>
      <label className="feedback-field">
        <span>Message</span>
        <textarea
          className="feedback-input feedback-message"
          rows={6}
          maxLength={10_000}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>
      {kept.length ? (
        <ul className="feedback-files" aria-label="Files">
          {kept.map((file) => (
            <li key={file.name} className="feedback-file">
              <span className="feedback-file-name truncate" title={file.name}>
                {file.name}
              </span>
              <span className="dim">{size(file.size)}</span>
              <button
                type="button"
                className="feedback-file-remove"
                aria-label={`Remove ${file.name}`}
                onClick={() => setFiles((current) => current.filter((name) => name !== file.name))}
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <label className="feedback-field">
        <span>Reply address</span>
        <input
          type="email"
          className="feedback-input"
          placeholder="Optional: where the Pinrail team can reply"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <label className="feedback-check">
        <input type="checkbox" checked={includeDiagnostics} onChange={(e) => setIncludeDiagnostics(e.target.checked)} />
        Include diagnostics: how Pinrail is installed, its plugins and its settings
      </label>
      <p className="dim feedback-report-added">
        Pinrail adds {added.join(", ")}. You can have reports sent without asking, or turn them off, in Settings ›
        Privacy.
      </p>
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      <div className="feedback-report-actions">
        <button type="button" className="chrome-button" onClick={skip} disabled={busy}>
          Don't send
        </button>
        <button
          type="button"
          className="chrome-button button-primary"
          onClick={send}
          disabled={busy || !ready || !connected}
        >
          <MessageSquareWarning size={13} /> {busy ? "Sending…" : "Send to the Pinrail team"}
        </button>
      </div>
    </div>
  );
}

/** What was sent, or that the report was not. */
function Ended({ review }: { review: Review }) {
  const url = useReviewFileUrl(review.id);
  const save = useSaveReviewFile(review.id, url);
  if (review.status !== "decided") {
    const said =
      review.status === "withdrawn"
        ? `${review.withdrawn_by ?? "The agent"} withdrew it ${age(review.withdrawn_at)} ago`
        : review.status === "discarded"
          ? `${review.discarded_by ?? "You"} chose not to send it ${age(review.discarded_at)} ago`
          : "It expired before it was sent";
    return (
      <p className="set-ended">
        <span className="status-badge status-discarded">Not sent</span>
        <span className="dim">
          <span className="text">{review.title}</span>. {said}.
        </span>
      </p>
    );
  }
  const sent = (review.decision?.data ?? {}) as Sent;
  const files = (review.attachments ?? []).filter((file) => sent.files?.includes(file.name));
  return (
    <>
      <div className="msg-body feedback-report-sent">
        <strong>{sent.subject}</strong>
        <p>{sent.message}</p>
      </div>
      <NoteFiles files={files} url={url} onSave={(name) => void save(name)} />
      <p className="set-ended">
        <span className="status-badge status-decided">Sent</span>
        <span className="dim">
          {sent.automatic
            ? `Sent to the Pinrail team automatically ${age(review.decision?.decided_at)} ago, as Settings › Privacy says.`
            : `${review.decision?.decided_by ?? "You"} sent it to the Pinrail team ${age(review.decision?.decided_at)} ago.`}
        </span>
      </p>
    </>
  );
}
