// A work item or a review named in a message, shown as a pill: a work item
// by its status, key and title, a review by its icon and title. The pill
// looks the item or the review up once, and a card on hover says more.

import { useEffect, useSyncExternalStore, type MouseEvent } from "react";
import { api } from "../api/client";
import type { Review, WorkItem } from "../api/types";
import { age } from "../lib/format";
import { useItemPrefixes } from "../lib/markdown";
import { refParts, type Ref } from "../lib/refText";
import { agentName } from "../lib/reviewPicker";
import { useOpenItem } from "./ItemChip";
import { ItemStatusIcon, STATUS_LABEL } from "./ItemStatusIcon";
import { ReviewIcon } from "./ReviewIcon";
import { useOpenReview } from "./ReviewOpener";
import { Tooltip } from "./Tooltip";
import { noticeItem, useNotice } from "../state/live";

type ItemInfo = Pick<WorkItem, "key" | "title" | "status" | "repo">;
type ReviewInfo = Pick<Review, "id" | "kind" | "plugin" | "title" | "requested_by" | "status" | "created_at">;
/** What a pill knows: the item or the review, null when there is none,
 *  and undefined while it is looked up. */
type Info = { item: ItemInfo } | { review: ReviewInfo } | null;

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

function lookUp(ref: Ref) {
  if (known.has(ref.token) || asked.has(ref.token)) return;
  asked.add(ref.token);
  const found: Promise<Info> =
    ref.kind === "item"
      ? api.item(ref.token).then((item) => ({ item }))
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
    const changed = kind === "item" ? noticeItem(notice)?.key : notice.review_id;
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
  return <span className="ref-pill-key">{of.token}</span>;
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
  return <>{of.token}</>;
}

/** A reference in a sent message: a pill that opens its item or review.
 *  One that names nothing stays plain text. */
export function RefPill({ of }: { of: Ref }) {
  const info = useRefInfo(of);
  const openItem = useOpenItem();
  const openReview = useOpenReview();
  if (info === null) return <>{of.token}</>;
  const open = (event: MouseEvent) => {
    event.preventDefault();
    if (of.kind === "item") openItem(of.token);
    else openReview(of.token);
  };
  return (
    <Tooltip label={<RefCard of={of} />} card side="top" hoverOnly>
      <a
        href="#"
        className="pill ref-pill"
        data-ref={of.token}
        aria-label={
          info && "item" in info ? `${info.item.key} ${info.item.title}` : info ? info.review.title : of.token
        }
        onClick={open}
      >
        <RefPillBody of={of} />
      </a>
    </Tooltip>
  );
}

/** Plain text with the work items and reviews it names as pills. */
export function RefText({ text }: { text: string }) {
  // the keys of a repository the app learns of later become pills then
  useItemPrefixes();
  return (
    <>
      {refParts(text).map((part, i) =>
        typeof part === "string" ? part : <RefPill key={`${part.token}-${i}`} of={part} />,
      )}
    </>
  );
}
