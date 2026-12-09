// The Markdown renderer the app shares with the browser extension, and the
// hook that renders again when the work item key prefixes change.

import { itemPrefixesVersion, onItemPrefixes } from "@pinrail/markdown";
import { useSyncExternalStore } from "react";

export * from "@pinrail/markdown";

/** A number that changes when the known key prefixes do, for a rendering
 *  to depend on. */
export function useItemPrefixes(): number {
  return useSyncExternalStore(onItemPrefixes, itemPrefixesVersion);
}
