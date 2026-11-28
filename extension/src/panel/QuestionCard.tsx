// A question an agent asks, answered in the side panel: each question by
// its kind, a choice, several choices, yes or no, or text, with the agent's
// context. A question left blank is sent as unanswered, so silence never
// reads as an answer. Reviews with plugin views open in the app.

import { api, errorMessage, type Review } from "@pinrail/client";
import { ExternalLink, MessageCircleQuestion } from "lucide-react";
import { useEffect, useState } from "react";
import { AppLink } from "./AppLink";

type Question = {
  id: string;
  question: string;
  answer: "text" | "choice" | "choices" | "yes-no";
  choices?: string[];
  recommended?: string;
  context?: string;
};

type Answer = { text?: string; choice?: string; choices?: string[]; yes?: boolean };

/** The answers to send: what the person gave, or unanswered. */
export function answersOf(questions: Question[], given: Record<string, Answer>) {
  return questions.map((q) => {
    const a = given[q.id] ?? {};
    if (q.answer === "text" && a.text?.trim()) return { id: q.id, text: a.text.trim() };
    if (q.answer === "choice" && a.choice) return { id: q.id, choice: a.choice };
    if (q.answer === "choices" && a.choices?.length) return { id: q.id, choices: a.choices };
    if (q.answer === "yes-no" && a.yes !== undefined) return { id: q.id, yes: a.yes };
    return { id: q.id, unanswered: true as const };
  });
}

export function QuestionCard({ review, onAnswered }: { review: Review; onAnswered: () => void }) {
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [given, setGiven] = useState<Record<string, Answer>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    api.getReview(review.id).then(
      (full) => {
        if (gone) return;
        const qs = ((full.payload as { questions?: Question[] } | undefined)?.questions ?? []) as Question[];
        setQuestions(qs);
        // the agent's recommendation is the answer until the person picks another
        const recommended: Record<string, Answer> = {};
        for (const q of qs) if (q.recommended && q.answer === "choice") recommended[q.id] = { choice: q.recommended };
        setGiven(recommended);
      },
      (e: unknown) => {
        if (!gone) setError(errorMessage(e, "The question could not be loaded."));
      },
    );
    return () => {
      gone = true;
    };
  }, [review.id]);

  const set = (id: string, answer: Answer) => setGiven((g) => ({ ...g, [id]: { ...g[id], ...answer } }));
  const answer = () => {
    if (!questions) return;
    setSending(true);
    api.decide(review.id, { answers: answersOf(questions, given) }, "").then(onAnswered, (e: unknown) => {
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
                        ? given[q.id]?.choice === choice
                        : (given[q.id]?.choices ?? []).includes(choice)
                    }
                    onChange={(event) =>
                      q.answer === "choice"
                        ? set(q.id, { choice })
                        : set(q.id, {
                            choices: event.target.checked
                              ? [...(given[q.id]?.choices ?? []), choice]
                              : (given[q.id]?.choices ?? []).filter((c) => c !== choice),
                          })
                    }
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
                    checked={given[q.id]?.yes === yes}
                    onChange={() => set(q.id, { yes })}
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
              value={given[q.id]?.text ?? ""}
              onChange={(event) => set(q.id, { text: event.target.value })}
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
          {sending ? "Sending…" : "Answer"}
        </button>
      ) : null}
    </form>
  );
}
