// The reviews and questions of the open session that wait for the person,
// in a banner over the session. A review opens in the Pinrail app; a
// question the panel can answer leads to its card in the thread.

import type { Review } from "@pinrail/client";
import { ArrowDown, ExternalLink } from "lucide-react";
import { AppLink } from "./AppLink";

export function ReviewBanner({
  reviews,
  canAnswer,
  onAnswer,
}: {
  reviews: Review[];
  canAnswer: boolean;
  onAnswer: (review: Review) => void;
}) {
  const waiting = reviews.filter((review) => review.status === "pending");
  if (!waiting.length) return null;
  const one = waiting.length === 1;
  return (
    <section className="review-banner" aria-label="Waiting for you">
      <p className="review-banner-head">
        <span className="review-banner-dot" aria-hidden />
        {one
          ? waiting[0].kind === "question"
            ? "A question waits for you"
            : "Waiting for your review"
          : `${waiting.length} reviews wait for you`}
      </p>
      <ul>
        {waiting.map((review) => (
          <li key={review.id}>
            <span className="review-banner-title" title={review.title}>
              {review.title}
            </span>
            <span className="review-banner-kind">{review.kind}</span>
            {review.kind === "question" && canAnswer ? (
              <button type="button" className="button review-banner-open" onClick={() => onAnswer(review)}>
                Answer
                <ArrowDown size={13} />
              </button>
            ) : (
              <AppLink className="button button-warning review-banner-open" href={`pinrail://reviews/${review.id}`}>
                Open in Pinrail
                <ExternalLink size={13} />
              </AppLink>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
