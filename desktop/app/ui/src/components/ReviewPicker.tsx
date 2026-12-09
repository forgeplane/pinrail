// The reviews a text field offers on `@`: Enter or Tab puts the review's id
// in place of what was typed. The app's Markdown shows an id as a link to
// its review, and the message tells the agent how to read it.

import { useEffect, useRef, useState, type RefObject } from "react";
import { api } from "../api/client";
import type { Review } from "../api/types";
import { age } from "../lib/format";
import { agentName, reviewOffers, type ReviewOffer } from "../lib/reviewPicker";
import { AgentIcon } from "@pinrail/agent-icons";
import { rememberReview } from "./RefPill";
import type { TextBox } from "./PillField";
import { Marked, useTextPicker } from "./TextPicker";

/** The newest reviews read when the list opens; a query reaches older
 *  ones through the search. */
const RECENT = 500;

/** The picker for the text field `box`, whose text is `value`: render what
 *  it returns beside the field. `repo` is the repository whose reviews come
 *  first, after the Markdown ones. */
export function useReviewPicker({
  box,
  value,
  onChange,
  repo,
}: {
  box: RefObject<TextBox | null>;
  value: string;
  onChange: (text: string) => void;
  repo: string | null;
}) {
  const [reviews, setReviews] = useState<Map<string, Review> | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const add = (found: Review[]) =>
    setReviews((known) => {
      const next = new Map(known ?? []);
      for (const r of found) next.set(r.id, r);
      return next;
    });

  // the newest reviews, read when the list first opens
  const asked = useRef(false);
  useEffect(() => {
    if (query === null || asked.current) return;
    asked.current = true;
    api
      .listReviews({ kind: "review", limit: String(RECENT) })
      .then((d) => add(d.reviews))
      .catch(() => add([]));
  }, [query]);

  // older reviews that match what is typed, once the typing pauses
  const searched = useRef(new Set<string>());
  useEffect(() => {
    const q = query?.trim();
    if (!q || q.length < 2 || searched.current.has(q)) return;
    const timer = setTimeout(() => {
      searched.current.add(q);
      api
        .listReviews({ kind: "review", q, limit: "100" })
        .then((d) => add(d.reviews))
        .catch(() => {});
    }, 200);
    return () => clearTimeout(timer);
  }, [query]);

  return useTextPicker<ReviewOffer>({
    box,
    value,
    onChange,
    trigger: "@",
    label: "Reviews",
    empty: "No review matches",
    feature: "review_picker",
    spaces: true,
    onQuery: setQuery,
    offers: (q) => (reviews ? reviewOffers([...reviews.values()], q, repo) : null),
    keyOf: (offer) => offer.review.id,
    textOf: (offer) => {
      rememberReview(offer.review);
      return offer.review.id;
    },
    row: ({ review, titleHits }) => (
      <>
        <span className="review-picker-agent" title={agentName(review.requested_by)}>
          <AgentIcon requestedBy={review.requested_by} size={13} />
        </span>
        <span className="item-picker-title truncate">
          <Marked text={review.title} hits={titleHits} />
        </span>
        <span className="item-picker-repo truncate">
          {review.origin.repo && review.origin.repo !== repo ? `${review.origin.repo} · ` : ""}
          {review.plugin}
        </span>
        <span className="item-picker-key">{age(review.created_at)}</span>
      </>
    ),
  });
}
