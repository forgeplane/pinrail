// A feedback report an agent sent with `pinrail feedback`, in its session's
// thread, drawn as a ticket: a stub that says what it is, who it is for and
// what Pinrail adds, beside the report itself. While it waits, the person
// can edit the subject and the message, remove files, give a reply address
// and include the diagnostics, then send it to the Pinrail team or not.
// Once sent, the stub is stamped and the report shows as it was sent; a
// report that was not sent shrinks to one line.

import { AgentIcon } from "@pinrail/agent-icons";
import { FileText, Lightbulb, MessageSquareWarning, Send, X } from "lucide-react";
import { memo, useState, type ReactNode } from "react";
import { api } from "../../api/client";
import type { Review } from "../../api/types";
import { age, size, stamp } from "../../lib/format";
import { useConnected } from "../../state/live";
import { useToast } from "../../state/toasts";
import { gatherDiagnostics, rememberFeedbackEmail, remembered } from "../FeedbackDialog";
import { useReviewFileUrl, useSaveReviewFile } from "../NoteFiles";

type Report = { subject?: string; message?: string; kind?: "problem" | "idea"; cli_version?: string };
type Sent = { subject?: string; message?: string; files?: string[]; email?: string; automatic?: boolean };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const FeedbackReport = memo(function FeedbackReport({ review, onDone }: { review: Review; onDone: () => void }) {
  const report = (review.payload ?? {}) as Report;
  if (review.status === "pending") return <Pending review={review} report={report} onDone={onDone} />;
  if (review.status === "decided") return <Sent review={review} report={report} />;
  return <NotSent review={review} report={report} />;
});

/** The ticket: its stub, then the report. */
function Ticket({
  review,
  report,
  className = "",
  stub,
  children,
}: {
  review: Review;
  report: Report;
  className?: string;
  stub: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={`set-${review.id}`}
      className={`feedback-ticket ${className}`}
      aria-label={`Feedback report: ${review.title}`}
      data-testid="feedback-report"
    >
      <aside className="feedback-ticket-stub">
        <span className="feedback-ticket-icon" aria-hidden>
          {report.kind === "idea" ? <Lightbulb size={15} /> : <MessageSquareWarning size={15} />}
        </span>
        <span className="feedback-ticket-kind">{report.kind === "idea" ? "Idea" : "Problem report"}</span>
        <span className="feedback-ticket-to">To the Pinrail team</span>
        <span className="feedback-ticket-from" title={stamp(review.created_at)}>
          <AgentIcon requestedBy={review.requested_by} size={12} />
          <span className="truncate">{review.requested_by ?? "An agent"}</span>
          <span className="faint">· {age(review.created_at)}</span>
        </span>
        {stub}
      </aside>
      <div className="feedback-ticket-main">{children}</div>
    </section>
  );
}

/** What Pinrail adds to the report, at the foot of the stub. */
function Adds({ review, report, sent }: { review: Review; report: Report; sent?: boolean }) {
  const added = [
    review.requested_by,
    report.cli_version ? `pinrail CLI ${report.cli_version}` : null,
    "app version",
    "your OS",
  ].filter(Boolean);
  return (
    <div className="feedback-ticket-adds">
      <span className="feedback-ticket-caption">{sent ? "Pinrail added" : "Pinrail adds"}</span>
      {added.map((what) => (
        <span key={what}>{what}</span>
      ))}
    </div>
  );
}

function Pending({ review, report, onDone }: { review: Review; report: Report; onDone: () => void }) {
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

  return (
    <Ticket
      review={review}
      report={report}
      className="is-pending"
      stub={
        <>
          <span className="msg-waiting feedback-ticket-state">waiting for you</span>
          <span className="feedback-ticket-note">
            Settings › Privacy can send reports without asking, or turn them off.
          </span>
          <Adds review={review} report={report} />
        </>
      }
    >
      <input
        type="text"
        className="feedback-ticket-subject"
        aria-label="Subject"
        placeholder="Subject"
        maxLength={200}
        value={subject}
        onChange={(e) => setSubject(e.target.value)}
      />
      <textarea
        className="feedback-ticket-message"
        aria-label="Message"
        placeholder="What happened"
        rows={6}
        maxLength={10_000}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
      />
      {kept.length ? (
        <ul className="feedback-ticket-files" aria-label="Files">
          {kept.map((file) => (
            <li key={file.name} className="feedback-ticket-file">
              <FileText size={12} aria-hidden />
              <span className="truncate" title={file.name}>
                {file.name}
              </span>
              <span className="faint">{size(file.size)}</span>
              <button
                type="button"
                className="feedback-ticket-file-remove"
                aria-label={`Remove ${file.name}`}
                onClick={() => setFiles((current) => current.filter((name) => name !== file.name))}
              >
                <X size={11} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="feedback-ticket-options">
        <input
          type="email"
          className="feedback-ticket-email"
          aria-label="Reply address"
          placeholder="Reply address (optional)"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <label className="feedback-check" title="How Pinrail is installed, its plugins and its settings">
          <input
            type="checkbox"
            checked={includeDiagnostics}
            onChange={(e) => setIncludeDiagnostics(e.target.checked)}
          />
          Include diagnostics
        </label>
      </div>
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      <div className="feedback-ticket-foot">
        <button type="button" className="chrome-button" onClick={skip} disabled={busy}>
          Don't send
        </button>
        <button
          type="button"
          className="chrome-button button-primary"
          onClick={send}
          disabled={busy || !ready || !connected}
        >
          <Send size={13} /> {busy ? "Sending…" : "Send to the Pinrail team"}
        </button>
      </div>
    </Ticket>
  );
}

function Sent({ review, report }: { review: Review; report: Report }) {
  const url = useReviewFileUrl(review.id);
  const save = useSaveReviewFile(review.id, url);
  const sent = (review.decision?.data ?? {}) as Sent;
  const files = (review.attachments ?? []).filter((file) => sent.files?.includes(file.name));
  const when = age(review.decision?.decided_at);
  return (
    <Ticket
      review={review}
      report={report}
      className="is-sent"
      stub={
        <>
          <span className="feedback-ticket-stamp">Sent</span>
          <span className="feedback-ticket-when">
            {sent.automatic
              ? `Sent to the Pinrail team automatically ${when} ago, as Settings › Privacy says.`
              : `${review.decision?.decided_by ?? "You"} sent it to the Pinrail team ${when} ago.`}
          </span>
          <Adds review={review} report={report} sent />
        </>
      }
    >
      <p className="feedback-ticket-sent-subject">{sent.subject}</p>
      <p className="feedback-ticket-sent-message">{sent.message}</p>
      {files.length ? (
        <ul className="feedback-ticket-files" aria-label="Files">
          {files.map((file) => (
            <li key={file.name} className="feedback-ticket-file">
              <FileText size={12} aria-hidden />
              <button type="button" className="feedback-ticket-file-open" onClick={() => void save(file.name)}>
                {file.name}
              </button>
              <span className="faint">{size(file.size)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Ticket>
  );
}

/** A report that was not sent: one line. */
function NotSent({ review, report }: { review: Review; report: Report }) {
  const said =
    review.status === "withdrawn"
      ? `${review.withdrawn_by ?? "The agent"} withdrew it ${age(review.withdrawn_at)} ago`
      : review.status === "discarded"
        ? `${review.discarded_by ?? "You"} chose not to send it ${age(review.discarded_at)} ago`
        : "It expired before it was sent";
  return (
    <section
      id={`set-${review.id}`}
      className="feedback-ticket is-not-sent"
      aria-label={`Feedback report: ${review.title}`}
      data-testid="feedback-report"
    >
      <aside className="feedback-ticket-stub">
        <span className="feedback-ticket-icon" aria-hidden>
          {report.kind === "idea" ? <Lightbulb size={13} /> : <MessageSquareWarning size={13} />}
        </span>
        <span className="feedback-ticket-kind">{report.kind === "idea" ? "Idea" : "Problem report"}</span>
      </aside>
      <div className="feedback-ticket-main">
        <span className="feedback-ticket-not-text dim">
          <span className="text">{review.title}</span>. {said}.
        </span>
        <span className="status-badge status-discarded">Not sent</span>
      </div>
    </section>
  );
}
