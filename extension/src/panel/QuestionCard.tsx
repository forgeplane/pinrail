// A question an agent asks, answered in the side panel: each question by
// its kind, a choice, several choices, yes or no, or text, with the agent's
// context. The answer is built as the app builds it: a question left blank
// is sent as unanswered, and the agent's recommendation is marked but not
// picked, so silence never reads as an answer. Reviews with plugin views
// open in the app.

import {
  api,
  decisionOf,
  errorMessage,
  pickAnswer,
  unanswered,
  type AnswerDraft,
  type Question,
  type Review,
} from "@pinrail/client";
import { ExternalLink, MessageCircleQuestion } from "lucide-react";
import { useEffect, useState } from "react";
import { AppLink } from "./AppLink";

export function QuestionCard({ review, onAnswered }: { review: Review; onAnswered: () => void }) {
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, AnswerDraft>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    api.getReview(review.id).then(
      (full) => {
        if (gone) return;
        setQuestions((full.payload as { questions?: Question[] } | undefined)?.questions ?? []);
      },
      (e: unknown) => {
        if (!gone) setError(errorMessage(e, "The question could not be loaded."));
      },
    );
    return () => {
      gone = true;
    };
  }, [review.id]);

  const choose = (q: Question, value: string) => setDrafts((d) => ({ ...d, [q.id]: pickAnswer(q, d[q.id], value) }));
  const write = (q: Question, text: string) => setDrafts((d) => ({ ...d, [q.id]: { ...d[q.id], text } }));
  const left = questions ? unanswered(questions, drafts) : 0;
  const answer = () => {
    if (!questions) return;
    setSending(true);
    api.decide(review.id, decisionOf(questions, drafts), "").then(onAnswered, (e: unknown) => {
      setSending(false);
      setError(errorMessage(e, "The answer could not be sent."));
    });
  };

  return (
    <form
      id={`question-${review.id}`}
      className="question-card"
      aria-label={`Question: ${review.title}`}
      onSubmit={(event) => {
        event.preventDefault();
        answer();
      }}
    >
      <div className="question-head">
        <span className="question-badge">
          <MessageCircleQuestion size={14} />
          Question
        </span>
        <AppLink className="button button-quiet" href={`pinrail://reviews/${review.id}`}>
          <ExternalLink size={13} />
          Open in Pinrail
        </AppLink>
      </div>
      {questions === null && !error ? <p className="muted">Loading…</p> : null}
      {questions?.map((q) => (
        <fieldset key={q.id} className="question">
          <legend>{q.question}</legend>
          {q.context ? <p className="question-context">{q.context}</p> : null}
          {q.answer === "choice" || q.answer === "choices"
            ? (q.choices ?? []).map((choice) => (
                <label key={choice} className="option">
                  <input
                    type={q.answer === "choice" ? "radio" : "checkbox"}
                    name={`${review.id}-${q.id}`}
                    checked={
                      q.answer === "choice"
                        ? drafts[q.id]?.choice === choice
                        : (drafts[q.id]?.choices ?? []).includes(choice)
                    }
                    onChange={() => choose(q, choice)}
                  />
                  {choice}
                  {q.recommended === choice ? <span className="recommended">Recommended</span> : null}
                </label>
              ))
            : null}
          {q.answer === "yes-no"
            ? ([true, false] as const).map((yes) => (
                <label key={String(yes)} className="option">
                  <input
                    type="radio"
                    name={`${review.id}-${q.id}`}
                    checked={drafts[q.id]?.yes === yes}
                    onChange={() => choose(q, yes ? "yes" : "no")}
                  />
                  {yes ? "Yes" : "No"}
                  {q.recommended?.toLowerCase() === (yes ? "yes" : "no") ? (
                    <span className="recommended">Recommended</span>
                  ) : null}
                </label>
              ))
            : null}
          {q.answer === "text" ? (
            <textarea
              aria-label={q.question}
              rows={2}
              value={drafts[q.id]?.text ?? ""}
              onChange={(event) => write(q, event.target.value)}
            />
          ) : null}
        </fieldset>
      ))}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {questions ? (
        <button type="submit" className="button button-primary" disabled={sending}>
          {sending ? "Sending…" : left > 0 ? `Answer, ${left} unanswered` : "Answer"}
        </button>
      ) : null}
    </form>
  );
}
