// The work items a text field offers on `#`, the open ones first: Enter or Tab puts the item's
// key in place of what was typed. The app's Markdown shows a known key as a
// link to its item.

import { useRef, useState, type RefObject } from "react";
import { anItem, useNotice } from "../state/live";
import { api, EVERY_ITEM_STATUS } from "../api/client";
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
  // every item, a done or cancelled one too, read again each time the list
  // opens and, while it is open, as items change; the last list shows until
  // the new one arrives
  const isOpen = useRef(false);
  const load = () =>
    api
      .items({ status: EVERY_ITEM_STATUS })
      .then((d) => setItems(d.items))
      .catch(() => setItems((last) => last ?? []));
  const onQuery = (query: string | null) => {
    const opening = query !== null && !isOpen.current;
    isOpen.current = query !== null;
    if (opening) void load();
  };
  useNotice((notice) => {
    if (isOpen.current && anItem(notice)) void load();
  });
  return useTextPicker<Offer>({
    box,
    value,
    onChange,
    trigger: "#",
    label: "Work items",
    empty: "No work item matches",
    feature: "item_picker",
    spaces: true,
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
