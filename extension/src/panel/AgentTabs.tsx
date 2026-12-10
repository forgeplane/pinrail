// The tabs the open session's agent opened with `pinrail browser open`,
// under the shared tab's row: each shows its page, goes to the tab on a
// click, and closes with its button.

import { X } from "lucide-react";
import type { SessionRef } from "../shared/originMemory";
import { SHARES, sessionOf, type Share, type Shares } from "../shared/share";
import { useStored } from "../shared/stored";
import type { ActiveTab } from "./useTab";

/** Brings a tab to the front of its window, and the window to the front. */
async function show(tabId: number) {
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
}

export function AgentTabs({ session, tab }: { session: SessionRef; tab: ActiveTab | null }) {
  const shares = useStored<Shares>(SHARES);
  const own: Share[] = Object.values(shares ?? {}).filter((share) => sessionOf(share, session)?.own);
  if (own.length === 0) return null;
  return (
    <section className="share agent-tabs" aria-label="The agent's tabs">
      <p className="agent-tabs-caption">Tabs the agent opened</p>
      <ul>
        {own.map((share) => {
          const name = share.title || share.url;
          return (
            <li key={share.tabId} className="share-row">
              <span className="share-dot" aria-hidden />
              <button
                type="button"
                className="agent-tab"
                aria-current={tab?.id === share.tabId ? "page" : undefined}
                title={`Go to ${share.url}`}
                onClick={() => void show(share.tabId)}
              >
                {name}
              </button>
              <button
                type="button"
                className="share-stop"
                aria-label={`Close ${name}`}
                title="Close the tab"
                onClick={() => void chrome.tabs.remove(share.tabId).catch(() => {})}
              >
                <X size={15} aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
