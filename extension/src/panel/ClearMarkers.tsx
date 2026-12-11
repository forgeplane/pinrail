// The top bar's Clear markers button: it shows while the page beside the
// panel has the markers of sent picks, and removes them from the page.

import { Eraser } from "lucide-react";
import { useEffect, useState } from "react";
import { MARKERS, pageKey, type Marker } from "../shared/markers";
import { send } from "../shared/messages";
import { useActiveTab } from "./useTab";

/** How many markers the page at `url` shows, kept up to date. */
function useMarkerCount(url: string | undefined): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!url) {
      setCount(0);
      return;
    }
    const key = pageKey(url);
    const read = (all: Record<string, Marker[]> | undefined) => setCount(all?.[key]?.length ?? 0);
    void chrome.storage.session.get(MARKERS).then((got) => read(got[MARKERS] as Record<string, Marker[]> | undefined));
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "session" && MARKERS in changes)
        read(changes[MARKERS].newValue as Record<string, Marker[]> | undefined);
    };
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, [url]);
  return count;
}

export function ClearMarkersButton() {
  const tab = useActiveTab();
  const count = useMarkerCount(tab?.url);
  if (!tab || !count) return null;
  const label = count === 1 ? "Clear the marker of 1 sent pick" : `Clear the markers of ${count} sent picks`;
  return (
    <button
      type="button"
      className="icon-button clear-markers"
      aria-label="Clear markers"
      title={`${label} from this page`}
      onClick={() => void send({ type: "clear-markers", url: tab.url })}
    >
      <Eraser size={15} />
    </button>
  );
}
