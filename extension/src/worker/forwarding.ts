// Forwarding the events of shared tabs to the Pinrail app. The events of a
// tenth of a second go together, and wait while the link is down. The app
// keeps them, since the browser can stop the worker at any time.

import { capture, type ConsoleEntry, type NetworkUpdate } from "../shared/capture";
import { originOf } from "../shared/originMemory";
import { redacts, type Share } from "../shared/share";
import type { Params } from "./debuggee";

/** How long events wait to be sent together, in milliseconds. */
const BATCH_FOR = 100;
/** How many events of a tab wait while the link is down. */
const MAX_WAITING = 2_000;

type Events = { console: ConsoleEntry[]; network: NetworkUpdate[] };

/** Forwards events with `sendEvents`, which answers whether the link took them. */
export function createForwarder(sendEvents: (tabId: number, events: Events) => boolean) {
  /** the events of each tab that wait to be sent */
  const waiting = new Map<number, Events>();
  /** the requests of each tab that are not forwarded */
  const withheld = new Map<number, Set<string>>();
  let batch: ReturnType<typeof setTimeout> | undefined;

  /** Sends the events that wait, when the link is open. */
  function flush() {
    clearTimeout(batch);
    batch = undefined;
    for (const [tabId, events] of waiting) {
      if (sendEvents(tabId, events)) waiting.delete(tabId);
    }
  }

  return {
    flush,
    /** Takes an event of a shared tab's debugger, and forwards what the app keeps of it. */
    take(share: Share, method: string, params: Params) {
      // the request for the next page, when it is of another site, is that site's
      const held = withheld.get(share.tabId) ?? new Set<string>();
      if (
        method === "Network.requestWillBeSent" &&
        params.requestId === params.loaderId &&
        params.frameId === share.frameId &&
        originOf(params.request?.url) !== share.origin
      ) {
        held.add(params.requestId);
        withheld.set(share.tabId, held);
      }
      if (params.requestId && held.has(params.requestId)) return;

      const captured = capture(method, params, redacts(share));
      if (!captured) return;
      const events = waiting.get(share.tabId) ?? { console: [], network: [] };
      events.console.push(...(captured.console ?? []));
      events.network.push(...(captured.network ?? []));
      // while the link is down, the oldest go first
      events.console.splice(0, events.console.length - MAX_WAITING);
      events.network.splice(0, events.network.length - MAX_WAITING);
      waiting.set(share.tabId, events);
      batch ??= setTimeout(flush, BATCH_FOR);
    },
    /** Takes what the light capture caught of a shared tab, as the app keeps it. */
    push(share: Share, captured: { console?: ConsoleEntry[]; network?: NetworkUpdate[] }) {
      const events = waiting.get(share.tabId) ?? { console: [], network: [] };
      events.console.push(...(captured.console ?? []));
      events.network.push(...(captured.network ?? []));
      events.console.splice(0, events.console.length - MAX_WAITING);
      events.network.splice(0, events.network.length - MAX_WAITING);
      waiting.set(share.tabId, events);
      batch ??= setTimeout(flush, BATCH_FOR);
    },
    /** Drops what waits of a tab whose sharing paused. */
    drop(tabId: number) {
      waiting.delete(tabId);
    },
    /** Forgets a tab that is no longer shared. */
    forget(tabId: number) {
      waiting.delete(tabId);
      withheld.delete(tabId);
    },
  };
}
