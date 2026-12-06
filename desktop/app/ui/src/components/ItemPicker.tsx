// The work items a text field offers on `#`: Enter or Tab puts the item's
// key in place of what was typed. The app's Markdown shows a known key as a
// link to its item.

import { useRef, useState, type RefObject } from "react";
import { api } from "../api/client";
import type { WorkItem } from "../api/types";
import { offers, type Offer } from "../lib/itemPicker";
import { ItemStatusIcon } from "./ItemStatusIcon";
import { rememberItem } from "./RefPill";
import type { TextBox } from "./PillField";
import { Marked, useTextPicker } from "./TextPicker";

/** The picker for the text field `box`, whose text is `value`: render what
 *  it returns beside the field. `repo` is the repository whose items come
 *  first. */
export function useItemPicker({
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
  const [items, setItems] = useState<WorkItem[] | null>(null);
  // the open items, read when the list first opens
  const asked = useRef(false);
  const onQuery = (query: string | null) => {
    if (query === null || asked.current) return;
    asked.current = true;
    api
      .items({ status: "open,in_progress,on_hold" })
      .then((d) => setItems(d.items))
      .catch(() => setItems([]));
  };
  return useTextPicker<Offer>({
    box,
    value,
    onChange,
    trigger: "#",
    label: "Work items",
    empty: "No open work item matches",
    feature: "item_picker",
    onQuery,
    offers: (query) => (items ? offers(items, query, repo) : null),
    keyOf: (offer) => offer.item.key,
    textOf: (offer) => {
      rememberItem(offer.item);
      return offer.item.key;
    },
    row: (offer) => (
      <>
        <ItemStatusIcon status={offer.item.status} size={13} decorative />
        <span className="item-picker-key">
          <Marked text={offer.item.key} hits={offer.keyHits} />
        </span>
        <span className="item-picker-title truncate">
          <Marked text={offer.item.title} hits={offer.titleHits} />
        </span>
        {offer.item.repo !== repo ? <span className="item-picker-repo truncate">{offer.item.repo}</span> : null}
      </>
    ),
  });
}
