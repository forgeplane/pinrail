// Sends the person's message with the batch of picks: the screenshot with
// numbered markers and each element's part of it are saved as session
// files, the picks are recorded for `pinrail browser picks`, and one
// message names them.

import { api } from "@pinrail/client";
import { send, type Batched } from "../shared/messages";
import type { SessionRef } from "../shared/originMemory";
import { getPickScreenshot } from "../shared/preferences";
import { SHARES, sessionOf, type Shares } from "../shared/share";
import { annotated, cropped, feedbackMessage } from "./feedback";

/** What became of the screenshot: skipped when turned off in Settings, or needs-permission without tab capture. */
export type Shot = "taken" | "skipped" | "needs-permission" | "failed";

/** Asks once for the permission to capture tabs; from a click only. */
export function allowCapture(): Promise<boolean> {
  return chrome.permissions.request({ origins: ["<all_urls>"] });
}

const stamp = () => new Date().toISOString().replace(/\D/g, "").slice(0, 14);

async function sharedTabsFor(session: SessionRef): Promise<Set<number>> {
  const stored = await chrome.storage.session.get(SHARES);
  const shares = (stored[SHARES] as Shares | undefined) ?? {};
  const ids = new Set<number>();
  for (const share of Object.values(shares)) {
    if (sessionOf(share, session) && share.state === "shared") {
      ids.add(share.tabId);
    }
  }
  return ids;
}

export async function sendWithPicks(session: SessionRef, text: string, batch: Batched[], activeTabId?: number) {
  const { agent, id } = session;
  const includeScreenshot = await getPickScreenshot();
  let screenshot: string | null = null;
  const shots: Record<number, string> = {};
  let shot: Shot = "skipped";
  if (includeScreenshot) {
    // without the markers of picks sent before, which this batch's replace
    const captured = await send({ type: "capture", withoutMarkers: true });
    const when = stamp();
    if (captured.ok) {
      const file = (blob: Blob, name: string) => new File([blob], name, { type: "image/png" });
      const marked = await annotated(captured.dataUrl, batch);
      screenshot = (await api.saveSessionFile(agent, id, file(marked, `feedback-${when}.png`))).path;
      for (const { number, pick } of batch) {
        if (pick.kind !== "element") continue;
        const crop = await cropped(captured.dataUrl, pick);
        if (crop) shots[number] = (await api.saveSessionFile(agent, id, file(crop, `pick-${when}-${number}.png`))).path;
      }
    }
    shot = captured.ok ? "taken" : captured.needsPermission ? "needs-permission" : "failed";
  }
  await api.recordPicks(
    agent,
    id,
    batch.map(({ number, comment, pick }) => ({
      ...pick,
      comment,
      screenshot: shots[number] ?? null,
      page_screenshot: screenshot,
      number,
    })),
  );
  const sharedTabs = await sharedTabsFor(session);
  const pickedTabs = new Set(
    batch.map(({ pick }) => pick.tab_id).filter((tabId): tabId is number => typeof tabId === "number"),
  );
  const browserTab = pickedTabs.size === 1 ? [...pickedTabs][0] : activeTabId;
  const message = await api.sendMessage(
    agent,
    id,
    feedbackMessage(text, batch, screenshot, sharedTabs),
    crypto.randomUUID(),
    { browserTab },
  );
  // the markers stay on the page, for the person to check the picks again
  const url = batch[0]?.pick.page.url;
  if (url)
    await send({
      type: "show-markers",
      url,
      markers: batch
        .filter(({ pick }) => !pick.frame)
        .map(({ number, pick }) => ({
          number,
          selector: pick.kind === "element" ? pick.selector : null,
          rect: pick.rect,
        })),
    });
  return { message, shot };
}
