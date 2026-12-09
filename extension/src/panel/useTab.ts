// The tab that the side panel sits beside, and reporting it to the
// service worker over a runtime port so the core knows which tab is
// active while the panel is open and clears it when the panel closes.

import { useEffect, useRef, useState } from "react";
import { originOf } from "../shared/originMemory";

export type ActiveTab = { id: number; url: string; origin: string | null };

/** The tab that the panel is beside, or the one `?tab=` names when the panel is open as a page. */
export function useActiveTab(): ActiveTab | null {
  const [tab, setTab] = useState<ActiveTab | null>(null);
  useEffect(() => {
    const named = Number(new URLSearchParams(location.search).get("tab"));
    const read = async () => {
      const found = named
        ? await chrome.tabs.get(named).catch(() => undefined)
        : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
      setTab(found?.id === undefined ? null : { id: found.id, url: found.url ?? "", origin: originOf(found.url) });
    };
    const changed = () => void read();
    void read();
    chrome.tabs.onActivated.addListener(changed);
    chrome.tabs.onUpdated.addListener(changed);
    chrome.windows.onFocusChanged.addListener(changed);
    return () => {
      chrome.tabs.onActivated.removeListener(changed);
      chrome.tabs.onUpdated.removeListener(changed);
      chrome.windows.onFocusChanged.removeListener(changed);
    };
  }, []);
  return tab;
}

/** Keeps a port open to the service worker while mounted and sends the
 *  active web tab's id whenever it changes. Closing the panel drops the
 *  port automatically. */
export function useReportActiveTab(tab: ActiveTab | null) {
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const tabId = tab?.origin ? tab.id : null;
  const tabIdRef = useRef<number | null>(tabId);
  tabIdRef.current = tabId;

  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      if (gone) return;
      try {
        const port = chrome.runtime.connect({ name: "panel" });
        portRef.current = port;
        port.postMessage({ type: "active-tab", tabId: tabIdRef.current });
        port.onDisconnect.addListener(() => {
          if (portRef.current === port) portRef.current = null;
          // the service worker may have restarted; reconnect while the panel stays open
          if (!gone) timer = setTimeout(connect, 1_000);
        });
      } catch {
        // extension context invalidated
      }
    };
    connect();
    return () => {
      gone = true;
      clearTimeout(timer);
      portRef.current?.disconnect();
      portRef.current = null;
    };
  }, []);

  useEffect(() => {
    try {
      portRef.current?.postMessage({ type: "active-tab", tabId });
    } catch {
      // port disconnected; reconnect handler sends the latest tabId
    }
  }, [tabId]);
}
