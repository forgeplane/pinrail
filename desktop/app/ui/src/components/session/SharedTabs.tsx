// The browser tabs the person shares with a session through the Pinrail
// extension: one chip in the session's header, which names the tab or
// counts the tabs, and opens a menu of them. Each tab's entry stops sharing
// it, or closes a tab the session's agent opened.

import { Bot, ChevronDown, Globe } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../../api/client";
import type { SharedTab } from "../../api/types";
import { useNoticeCount } from "../../state/live";
import { useToast } from "../../state/toasts";
import { PopoverMenu } from "../PopoverMenu";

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
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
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
  const one = tabs.length === 1 ? tabs[0] : null;
  const Icon = one?.own ? Bot : Globe;
  return (
    <span className="shared-tabs" data-testid="shared-tabs">
      <button
        type="button"
        className="shared-tabs-button"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title={one ? `${one.title || one.url}\n${one.url}\n${describe(one)}` : undefined}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        <Icon size={12} aria-hidden="true" />
        {one ? host(one.url) : `${tabs.length} browser tabs`}
        {one?.state === "paused" ? <span className="shared-tabs-state">paused</span> : null}
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {anchor ? (
        <PopoverMenu
          anchor={anchor}
          label="Shared browser tabs"
          onClose={() => setAnchor(null)}
          entries={[
            { kind: "heading", label: "Browser tabs shared with this session" },
            ...tabs.map((tab) => ({
              label: host(tab.url),
              detail: tab.title || tab.url,
              mark: tab.own ? <Bot size={14} /> : <Globe size={14} />,
              hint: tab.state === "paused" ? "paused" : tab.connected ? undefined : "browser closed",
              action: tab.own ? "Close" : "Stop sharing",
              onPick: () => stop(tab),
            })),
          ]}
        />
      ) : null}
    </span>
  );
}

/** What a tab is and where its sharing stands, for its tooltip. */
function describe(tab: SharedTab): string {
  const state = tab.state === "paused" ? "paused" : tab.connected ? "shared with the agent" : "the browser is closed";
  return `${tab.own ? "A tab the agent opened" : "A browser tab"}, ${state}`;
}
