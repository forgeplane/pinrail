// A work item in a side panel, such as beside a session's thread or in the
// inbox: the item panel of the Work items page, with every item for its
// pickers, read again as items change.

import { useCallback, useEffect, useState } from "react";
import { api, EVERY_ITEM_STATUS } from "../api/client";
import type { WorkItem } from "../api/types";
import { anItem, useNoticeCount } from "../state/live";
import { ItemPanel } from "./ItemPanel";

export function SessionItemPanel({
  itemKey,
  onOpen,
  onClose,
  onOpenReview,
  onOpenPage,
  repos,
}: {
  itemKey: string;
  onOpen: (key: string) => void;
  onClose: () => void;
  /** shows a review in the panel, in the item's place */
  onOpenReview?: (id: string) => void;
  /** opens the item on the Work items page */
  onOpenPage?: () => void;
  /** the repositories its pickers offer; by default those of the items */
  repos?: string[];
}) {
  const [items, setItems] = useState<WorkItem[]>([]);
  const load = useCallback(() => {
    api
      .items({ status: EVERY_ITEM_STATUS })
      .then((d) => setItems(d.items))
      .catch(() => {});
  }, []);
  const itemNotices = useNoticeCount(anItem);
  useEffect(load, [load, itemNotices]);
  return (
    <ItemPanel
      itemKey={itemKey}
      items={items}
      repos={repos ?? [...new Set(items.map((i) => i.repo))]}
      onOpen={onOpen}
      onClose={onClose}
      onChanged={load}
      onOpenReview={onOpenReview}
      onOpenPage={onOpenPage}
    />
  );
}
