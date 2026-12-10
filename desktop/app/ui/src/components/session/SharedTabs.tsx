// The browser tabs the person shares with a session through the Pinrail
// extension: a chip for each, in the session's header, with a button that
// stops sharing it. A tab the session's agent opened is marked as the
// agent's, and its button closes it.

import { Bot, Globe } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../../api/client";
import type { SharedTab } from "../../api/types";
import { useNoticeCount } from "../../state/live";
import { useToast } from "../../state/toasts";

/** A page's address as the chip names it: its host and port. */
function host(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

export function SharedTabs({ agent, id }: { agent: string; id: string }) {
  const [tabs, setTabs] = useState<SharedTab[]>([]);
  const toast = useToast();
  // the tabs are read again when the extension shares, moves or stops one
  const changes = useNoticeCount(
    (notice) => notice.kind === "browser_tabs_changed" && notice.session?.agent === agent && notice.session.id === id,
  );
  useEffect(() => {
    let gone = false;
    api.sharedTabs(agent, id).then(
      ({ tabs }) => !gone && setTabs(tabs),
      () => !gone && setTabs([]),
    );
    return () => {
      gone = true;
    };
  }, [agent, id, changes]);

  const stop = (tab: SharedTab) => {
    const done = tab.own
      ? api.stopSharingTab(agent, id, tab.id, { close: true })
      : api.stopSharingTab(agent, id, tab.id);
    done.then(
      () => setTabs((shared) => shared.filter((t) => t.id !== tab.id)),
      (error: unknown) => toast(errorMessage(error, "The tab is still shared: Pinrail could not be reached.")),
    );
  };

  if (tabs.length === 0) return null;
  return (
    <span className="shared-tabs" data-testid="shared-tabs">
      {tabs.map((tab) => {
        const state =
          tab.state === "paused" ? "paused" : tab.connected ? "shared with the agent" : "the browser is closed";
        const what = tab.own ? "A tab the agent opened" : "A browser tab";
        return (
          <span key={tab.id} className="shared-tab" title={`${tab.title || tab.url}\n${tab.url}\n${what}, ${state}`}>
            {tab.own ? <Bot size={12} aria-hidden="true" /> : <Globe size={12} aria-hidden="true" />}
            <span className="shared-tab-host">{host(tab.url)}</span>
            {tab.state === "paused" ? <span className="shared-tab-state">paused</span> : null}
            <button
              type="button"
              className="shared-tab-stop"
              aria-label={tab.own ? `Close the agent's tab ${host(tab.url)}` : `Stop sharing ${host(tab.url)}`}
              onClick={() => stop(tab)}
            >
              {tab.own ? "Close" : "Stop sharing"}
            </button>
          </span>
        );
      })}
    </span>
  );
}
