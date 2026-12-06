// The reviews a person can name in a message to an agent: typed `@` opens
// them, and the text after it narrows them. Choosing one puts its id in the
// message, and the message tells the agent how to read it.

import type { Review } from "../api/types";
import { agentOf } from "../components/AgentIcon";
import { fuzzyMatch } from "./fuzzy";

/** A review offered, with where its title matched. */
export type ReviewOffer = { review: Review; titleHits: number[] };

/** The most reviews the picker lists. */
export const OFFERED_REVIEWS = 50;

/** The plugin of plans and specs, whose reviews come first. */
const SPECS = "markdown";

/** A review's id, as `pinrail show` takes it. */
export const REVIEW_ID = /\br_[0-9A-Z]{26}\b/g;

/** The reviews that match `query` in their title, or in their plugin's or
 *  agent's name: the Markdown reviews first, then those of `repo`, each
 *  group by how well they match, and the newest first among equals. */
export function reviewOffers(reviews: Review[], query: string, repo: string | null): ReviewOffer[] {
  const found: (ReviewOffer & { score: number })[] = [];
  for (const review of reviews) {
    if (review.kind !== "review") continue;
    const title = fuzzyMatch(query, review.title);
    // the plugin's or the agent's name narrows the list, without marks
    const by = title ? null : fuzzyMatch(query, `${review.plugin} ${agentName(review.requested_by)}`);
    if (!title && !by) continue;
    found.push({ review, titleHits: title?.indices ?? [], score: title ? title.score : by!.score - 20 });
  }
  const spec = (o: ReviewOffer) => (o.review.plugin === SPECS ? 0 : 1);
  const mine = (o: ReviewOffer) => (repo && o.review.origin.repo === repo ? 0 : 1);
  found.sort(
    (a, b) =>
      spec(a) - spec(b) ||
      mine(a) - mine(b) ||
      b.score - a.score ||
      b.review.created_at.localeCompare(a.review.created_at),
  );
  return found.slice(0, OFFERED_REVIEWS).map(({ review, titleHits }) => ({ review, titleHits }));
}

/** The agent's name as the app shows it, or the name it gave. */
export function agentName(requestedBy: string | null): string {
  return agentOf(requestedBy)?.label ?? requestedBy ?? "";
}

/** The message as the agent receives it: when it names a review, a line
 *  after it says how to read one. */
export function withReviewHint(text: string): string {
  if (!text.match(REVIEW_ID) || text.includes(HINT)) return text;
  return `${text.trimEnd()}\n\n${HINT}`;
}

const HINT = "To read a review named here, run `pinrail show <id>`.";
