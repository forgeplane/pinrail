// Sends the person's message with the batch of picks: the screenshot with
// numbered markers and each element's part of it are saved as session
// files, the picks are recorded for `pinrail browser picks`, and one
// message names them.

import { api } from "@pinrail/client";
import { pageKey, type Marker } from "../shared/markers";
import { PICK_PAGE_SHOT, send, type Batched, type PickPageShot, type StoredPickCrop } from "../shared/messages";
import type { SessionRef } from "../shared/originMemory";
import { dataUrlToBlob } from "../shared/pickShot";
import { getPickScreenshot } from "../shared/preferences";
import { SHARES, sessionOf, type Shares } from "../shared/share";
import { annotatedMarks, canReusePageShot, croppedRect, feedbackMessage, marksForPageShot } from "./feedback";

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
    const when = stamp();
    const file = (blob: Blob, name: string) => new File([blob], name, { type: "image/png" });

    // Locate live positions on the active tab first; this also awaits any in-flight pick-time capture
    // so stored crops and the fallback viewport screenshot are guaranteed to be flushed.
    const located = await send({
      type: "locate-batch",
      picks: batch.map(({ number, pick }) => ({
        number,
        kind: pick.kind,
        selector: pick.kind === "element" ? pick.selector : null,
        rect: pick.rect,
        viewportWidth: pick.viewport.width,
        frame: Boolean(pick.frame),
        tabId: pick.tab_id,
        url: pick.page.url,
      })),
    });

    const cropKeys = batch.map((b) => b.cropKey).filter((k): k is string => !!k);
    const stored = await chrome.storage.session.get([...cropKeys, PICK_PAGE_SHOT]);
    const pageShot = stored[PICK_PAGE_SHOT] as PickPageShot | undefined;
    const cropErrors = new Set<"needs-permission" | "failed">();

    // Upload per-pick crops captured at pick time so later scrolling, panel resizing, or tab switches cannot shift them.
    for (const { number, cropKey } of batch) {
      const value = cropKey ? (stored[cropKey] as StoredPickCrop | undefined) : undefined;
      if (!value) continue;
      if (typeof value !== "string") {
        cropErrors.add(value.error);
        continue;
      }
      const blob = await dataUrlToBlob(value);
      shots[number] = (await api.saveSessionFile(agent, id, file(blob, `pick-${when}-${number}.png`))).path;
    }

    if (located && located.picks.length > 0) {
      let dataUrl: string | null = null;
      let needsPermission = false;
      if (pageShot && canReusePageShot(pageShot, located)) {
        dataUrl = pageShot.dataUrl;
      } else {
        // without the markers of picks sent before, which this batch's replace
        const captured = await send({ type: "capture", withoutMarkers: true });
        if (captured.ok) dataUrl = captured.dataUrl;
        else needsPermission = captured.needsPermission;
      }
      if (dataUrl) {
        const marked = await annotatedMarks(dataUrl, located.viewport, located.picks);
        screenshot = (await api.saveSessionFile(agent, id, file(marked, `feedback-${when}.png`))).path;
        for (const entry of located.picks) {
          if (shots[entry.number]) continue;
          const crop = await croppedRect(dataUrl, entry.rect, located.viewport);
          if (crop) {
            shots[entry.number] = (
              await api.saveSessionFile(agent, id, file(crop, `pick-${when}-${entry.number}.png`))
            ).path;
          }
        }
        shot = "taken";
      } else {
        shot = needsPermission ? "needs-permission" : "failed";
      }
    } else if (pageShot) {
      // No picks are visible on the active tab (scrolled away, reflowed, or switched tabs): use the pick-time shot.
      const marks = marksForPageShot(batch, pageShot);
      if (marks.length > 0) {
        const marked = await annotatedMarks(pageShot.dataUrl, pageShot.viewport, marks);
        screenshot = (await api.saveSessionFile(agent, id, file(marked, `feedback-${when}.png`))).path;
      }
      shot = screenshot || Object.keys(shots).length > 0 ? "taken" : "failed";
    } else if (Object.keys(shots).length > 0) {
      shot = "taken";
    } else if (cropErrors.has("needs-permission")) {
      shot = "needs-permission";
    } else if (cropErrors.has("failed")) {
      shot = "failed";
    } else if (batch.some((b) => b.pick.frame || activeTabId === undefined || b.pick.tab_id === activeTabId)) {
      const captured = await send({ type: "capture", withoutMarkers: true });
      if (captured.ok) {
        const marked = await annotatedMarks(captured.dataUrl, batch[0]?.pick.viewport ?? { width: 1, height: 1 }, []);
        screenshot = (await api.saveSessionFile(agent, id, file(marked, `feedback-${when}.png`))).path;
        shot = "taken";
      } else {
        shot = captured.needsPermission ? "needs-permission" : "failed";
      }
    }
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
  // Put each page's markers on that page, so picks from several tabs stay on their own pages
  const byPage = new Map<string, { url: string; markers: Marker[] }>();
  for (const { number, pick } of batch) {
    if (pick.frame || !pick.page.url) continue;
    const key = pageKey(pick.page.url);
    let group = byPage.get(key);
    if (!group) {
      group = { url: pick.page.url, markers: [] };
      byPage.set(key, group);
    }
    group.markers.push({
      number,
      selector: pick.kind === "element" ? pick.selector : null,
      rect: pick.rect,
    });
  }
  for (const { url, markers } of byPage.values()) {
    await send({ type: "show-markers", url, markers });
  }
  return { message, shot };
}
