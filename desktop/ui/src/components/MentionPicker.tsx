// What a text field offers on `@`: the sessions, then the reviews. Enter or
// Tab puts the session's or the review's id in place of what was typed. The
// app shows an id as a pill, the message tells the agent how to read a
// review, and the pinrail skill how to address a session.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { api, sessionLabel } from "../api/client";
import type { Review, Session } from "../api/types";
import { age } from "../lib/format";
import { agentName, reviewOffers, type ReviewOffer } from "../lib/reviewPicker";
import { isActive, sessionOffers, type SessionOffer } from "../lib/sessionPicker";
import { STATE_LABEL, stateOf } from "../lib/sidebarSessions";
import { AgentIcon } from "@pinrail/agent-icons";
import { rememberReview, rememberSession } from "./RefPill";
import type { TextBox } from "./PillField";
import { Marked, useTextPicker } from "./TextPicker";

/** The newest reviews read when the list opens; a query reaches older
 *  ones through the search. */
const RECENT = 500;

/** The states of the sessions read when the list opens: all but stopped,
 *  wherever their agent was started. An agent without hooks reports no
 *  state, and one that has worked a long time without a report has none
 *  known: both may still run. */
const ACTIVE = "needs_you,finished,working,idle,unknown";

type Offer = ({ kind: "session" } & SessionOffer) | ({ kind: "review" } & ReviewOffer);

/** Known things by id, with what a search found added. */
function useFound<T extends { id: string }>() {
  const [found, setFound] = useState<Map<string, T> | null>(null);
  const add = (more: T[]) =>
    setFound((known) => {
      const next = new Map(known ?? []);
      for (const x of more) next.set(x.id, x);
      return next;
    });
  return [found, add] as const;
}

/** Reads `first` once the list opens, then `search` for each query typed,
 *  once the typing pauses, and gives what they find to `add`. */
function useLoad<T>(
  query: string | null,
  first: () => Promise<T[]>,
  search: (q: string) => Promise<T[]>,
  add: (found: T[]) => void,
) {
  // the effects call the functions of the latest render
  const calls = useRef({ first, search, add });
  useLayoutEffect(() => {
    calls.current = { first, search, add };
  });
  const asked = useRef(false);
  useEffect(() => {
    if (query === null || asked.current) return;
    asked.current = true;
    const { first, add } = calls.current;
    first()
      .then(add)
      .catch(() => add([]));
  }, [query]);
  const searched = useRef(new Set<string>());
  useEffect(() => {
    const q = query?.trim();
    if (!q || q.length < 2 || searched.current.has(q)) return;
    const timer = setTimeout(() => {
      searched.current.add(q);
      const { search, add } = calls.current;
      search(q)
        .then(add)
        .catch(() => {});
    }, 200);
    return () => clearTimeout(timer);
  }, [query]);
}

/** The picker for the text field `box`, whose text is `value`: render what
 *  it returns beside the field. `repo` is the repository whose reviews come
 *  first, after the Markdown ones, and `session` the session the message
 *  goes to, which the list leaves out. */
export function useMentionPicker({
  box,
  value,
  onChange,
  repo,
  session = null,
}: {
  box: RefObject<TextBox | null>;
  value: string;
  onChange: (text: string) => void;
  repo: string | null;
  session?: { agent: string; id: string } | null;
}) {
  const [reviews, addReviews] = useFound<Review>();
  const [sessions, addSessions] = useFound<Session>();
  const [query, setQuery] = useState<string | null>(null);

  useLoad(
    query,
    () => api.listReviews({ kind: "review", limit: String(RECENT) }).then((d) => d.reviews),
    (q) => api.listReviews({ kind: "review", q, limit: "100" }).then((d) => d.reviews),
    addReviews,
  );
  useLoad(
    query,
    () => api.sessions({ attention: ACTIVE, limit: "100" }).then((d) => d.sessions),
    (q) => api.sessions({ q, limit: "20" }).then((d) => d.sessions),
    addSessions,
  );

  return useTextPicker<Offer>({
    box,
    value,
    onChange,
    trigger: "@",
    label: "Sessions and reviews",
    empty: "No session or review matches",
    feature: (offer) => (offer.kind === "session" ? "session_picker" : "review_picker"),
    spaces: true,
    onQuery: setQuery,
    groupOf: (offer) => (offer.kind === "session" ? "Sessions" : "Reviews"),
    offers: (q) =>
      reviews && sessions
        ? [
            ...sessionOffers([...sessions.values()], q, session).map((o) => ({ kind: "session" as const, ...o })),
            ...reviewOffers([...reviews.values()], q, repo).map((o) => ({ kind: "review" as const, ...o })),
          ]
        : null,
    keyOf: (offer) => (offer.kind === "session" ? offer.session.id : offer.review.id),
    textOf: (offer) => {
      if (offer.kind === "session") {
        rememberSession(offer.session);
        return offer.session.id;
      }
      rememberReview(offer.review);
      return offer.review.id;
    },
    row: (offer) =>
      offer.kind === "session" ? <SessionRow offer={offer} repo={repo} /> : <ReviewRow offer={offer} repo={repo} />,
  });
}

function SessionRow({ offer: { session: s, nameHits }, repo }: { offer: SessionOffer; repo: string | null }) {
  const state = stateOf(s);
  const name = sessionLabel(s);
  return (
    <>
      <span className="review-picker-agent" title={agentName(s.agent)}>
        <AgentIcon requestedBy={s.agent} size={13} />
      </span>
      <span className="item-picker-title truncate">
        <Marked text={name} hits={nameHits} />
        {s.title && s.title !== name && <span className="session-picker-stage"> · {s.title}</span>}
      </span>
      <span className="session-picker-state">
        <span className={`state-mark is-${isActive(s) ? state : "stopped"}`} aria-hidden />
        {isActive(s) ? STATE_LABEL[state] : STATE_LABEL.stopped}
      </span>
      {s.repo && s.repo !== repo && <span className="item-picker-repo truncate">{s.repo}</span>}
    </>
  );
}

function ReviewRow({ offer: { review, titleHits }, repo }: { offer: ReviewOffer; repo: string | null }) {
  return (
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
  );
}
