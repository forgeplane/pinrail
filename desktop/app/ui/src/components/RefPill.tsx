// A work item, a review or a session named in a message, shown as a pill: a
// work item by its status, key and title, a review by its icon and title,
// and a session by its agent's icon, its state while it runs, and its name.
// The pill looks the item, the review or the session up once, and a card on
// hover says more.

import { useCallback, useEffect, useSyncExternalStore, type MouseEvent } from "react";
import { useNavigate } from "react-router";
import { AgentIcon } from "@pinrail/agent-icons";
import { api, sessionLabel } from "../api/client";
import type { Review, Session, WorkItem } from "../api/types";
import { age } from "../lib/format";
import { useItemPrefixes } from "../lib/markdown";
import { refParts, type Ref } from "../lib/refText";
import { agentName } from "../lib/reviewPicker";
import { STATE_LABEL, stateOf } from "../lib/sidebarSessions";
import { sessionPath } from "../lib/url";
import { useOpenItem } from "./ItemChip";
import { ItemStatusIcon, STATUS_LABEL } from "./ItemStatusIcon";
import { ReviewIcon } from "./ReviewIcon";
import { useOpenReview } from "./ReviewOpener";
import { Tooltip } from "./Tooltip";
import { noticeItem, useNotice } from "../state/live";

type ItemInfo = Pick<WorkItem, "key" | "title" | "status" | "repo">;
type ReviewInfo = Pick<Review, "id" | "kind" | "plugin" | "title" | "requested_by" | "status" | "created_at">;
/** What a pill knows: the item, the review or the session, null when there
 *  is none, and undefined while it is looked up. */
type Info = { item: ItemInfo } | { review: ReviewInfo } | { session: Session } | null;

const known = new Map<string, Info>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function announce() {
  version++;
  for (const listen of listeners) listen();
}

/** Keeps what a picker already has, so its pill shows at once. */
export function rememberItem(item: ItemInfo) {
  known.set(item.key, { item });
  announce();
}

export function rememberReview(review: ReviewInfo) {
  known.set(review.id, { review });
  announce();
}

export function rememberSession(session: Session) {
  known.set(session.id, { session });
  announce();
}

/** The session whose Pinrail id is `id`, found through the sessions search,
 *  which also matches parts of ids, so only the exact one is kept. */
async function findSession(id: string): Promise<Session | null> {
  const found = await api.sessions({ q: id, limit: "5" });
  return found.sessions.find((s) => s.id === id) ?? null;
}

function lookUp(ref: Ref) {
  if (known.has(ref.token) || asked.has(ref.token)) return;
  asked.add(ref.token);
  const found: Promise<Info> =
    ref.kind === "item"
      ? api.item(ref.token).then((item) => ({ item }))
      : ref.kind === "session"
        ? findSession(ref.token).then((session) => (session ? { session } : null))
        : api.getReview(ref.token).then((review) => ({ review }));
  found
    .catch(() => null)
    .then((info) => {
      known.set(ref.token, info);
      announce();
    });
}

/** Forgets what is known of `token`, so that its pills look it up again. */
function forget(token: string) {
  if (!known.has(token) && !asked.has(token)) return;
  known.delete(token);
  asked.delete(token);
  announce();
}

/** What is known of the item or the review `ref` names; undefined while
 *  it is looked up. A change to the item or the review looks it up again. */
export function useRefInfo(ref: Ref): Info | undefined {
  const seen = useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    () => version,
  );
  const { kind, token } = ref;
  useNotice((notice) => {
    const changed =
      kind === "item" ? noticeItem(notice)?.key : kind === "session" ? notice.session?.id : notice.review_id;
    if (changed === token || notice.kind === "resync") forget(token);
  });
  useEffect(() => lookUp({ kind, token }), [kind, token, seen]);
  return known.get(token);
}

/** The pill's icon and label. */
export function RefPillBody({ of }: { of: Ref }) {
  const info = useRefInfo(of);
  if (info && "item" in info)
    return (
      <>
        <ItemStatusIcon status={info.item.status} size={12} decorative />
        <span className="ref-pill-key">{info.item.key}</span>
        <span className="ref-pill-title">{info.item.title}</span>
      </>
    );
  if (info && "review" in info)
    return (
      <>
        <ReviewIcon review={info.review} size={12} />
        <span className="ref-pill-title">{info.review.title}</span>
      </>
    );
  if (info && "session" in info) {
    const state = runningState(info.session);
    return (
      <>
        <AgentIcon requestedBy={info.session.agent} size={12} />
        {state && <span className={`state-mark is-${state}`} aria-hidden />}
        <span className="ref-pill-title">{sessionLabel(info.session)}</span>
      </>
    );
  }
  return <span className="ref-pill-key">{of.token}</span>;
}

/** The state a pill shows for a session: none once it stopped or was
 *  archived, so that old messages name it without a stale state. */
function runningState(session: Session) {
  if (session.archived_at) return null;
  const state = stateOf(session);
  return state === "stopped" || state === "unknown" ? null : state;
}

/** The card a pill shows on hover. */
function RefCard({ of }: { of: Ref }) {
  const info = useRefInfo(of);
  if (info && "item" in info)
    return (
      <>
        <strong>
          {info.item.key} {info.item.title}
        </strong>
        <div className="faint">
          {STATUS_LABEL[info.item.status]} · {info.item.repo}
        </div>
      </>
    );
  if (info && "review" in info)
    return (
      <>
        <strong>{info.review.title}</strong>
        <div className="faint">
          {[
            info.review.plugin,
            agentName(info.review.requested_by),
            info.review.status,
            `${age(info.review.created_at)} ago`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
        <div className="faint mono">{info.review.id}</div>
      </>
    );
  if (info && "session" in info) {
    const s = info.session;
    const state = stateOf(s);
    return (
      <>
        <strong>{sessionLabel(s)}</strong>
        <div className="faint">
          {[agentName(s.agent), s.repo && (s.ref ? `${s.repo} @ ${s.ref}` : s.repo)].filter(Boolean).join(" · ")}
        </div>
        {s.title && s.title !== sessionLabel(s) && <div>{s.title}</div>}
        <div className="faint">
          {STATE_LABEL[state]} · last report {age(s.status?.at ?? s.last_at)} ago
        </div>
        <div className="faint mono">{s.id}</div>
      </>
    );
  }
  return <>{of.token}</>;
}

/** Opens the session whose Pinrail id is `id`: its page names its agent
 *  too, which is looked up when no pill has it yet. */
export function useOpenSession() {
  const navigate = useNavigate();
  return useCallback(
    (id: string) => {
      const info = known.get(id);
      const go = (session: Session | null) => session && navigate(sessionPath(session));
      if (info && "session" in info) go(info.session);
      else findSession(id).then(go, () => {});
    },
    [navigate],
  );
}

/** A reference in a sent message: a pill that opens its item or review.
 *  One that names nothing stays plain text. */
export function RefPill({ of }: { of: Ref }) {
  const info = useRefInfo(of);
  const openItem = useOpenItem();
  const openReview = useOpenReview();
  const openSession = useOpenSession();
  if (info === null) return <>{of.token}</>;
  const open = (event: MouseEvent) => {
    event.preventDefault();
    if (of.kind === "item") openItem(of.token);
    else if (of.kind === "session") openSession(of.token);
    else openReview(of.token);
  };
  return (
    <Tooltip label={<RefCard of={of} />} card side="top" hoverOnly>
      <a
        href="#"
        className="pill ref-pill"
        data-ref={of.token}
        aria-label={
          !info
            ? of.token
            : "item" in info
              ? `${info.item.key} ${info.item.title}`
              : "session" in info
                ? sessionLabel(info.session)
                : info.review.title
        }
        onClick={open}
      >
        <RefPillBody of={of} />
      </a>
    </Tooltip>
  );
}

/** Plain text with the work items, reviews and sessions it names as pills.
 *  Inside a link, `inLink` shows the pills without a link of their own. */
export function RefText({ text, inLink = false }: { text: string; inLink?: boolean }) {
  // the keys of a repository the app learns of later become pills then
  useItemPrefixes();
  return (
    <>
      {refParts(text).map((part, i) =>
        typeof part === "string" ? (
          part
        ) : inLink ? (
          <span key={`${part.token}-${i}`} className="pill ref-pill" data-ref={part.token}>
            <RefPillBody of={part} />
          </span>
        ) : (
          <RefPill key={`${part.token}-${i}`} of={part} />
        ),
      )}
    </>
  );
}
