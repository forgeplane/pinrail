// Sends the person's message with the batch of picks: the screenshot with
// numbered markers and each element's part of it are saved as session
// files, the picks are recorded for `pinrail browser picks`, and one
// message names them.

import { api } from "@pinrail/client";
import { send, type Batched } from "../shared/messages";
import type { SessionRef } from "../shared/originMemory";
import { annotated, cropped, feedbackMessage } from "./feedback";

/** What became of the screenshot: none when the person has not allowed capturing tabs. */
export type Shot = "taken" | "needs-permission" | "failed";

/** Asks once for the permission to capture tabs; from a click only. */
export function allowCapture(): Promise<boolean> {
  return chrome.permissions.request({ origins: ["<all_urls>"] });
}

const stamp = () => new Date().toISOString().replace(/\D/g, "").slice(0, 14);

export async function sendWithPicks(session: SessionRef, text: string, batch: Batched[]) {
  const { agent, id } = session;
  // without the markers of picks sent before, which this batch's replace
  const captured = await send({ type: "capture", withoutMarkers: true });
  let screenshot: string | null = null;
  const shots: Record<number, string> = {};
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
  const message = await api.sendMessage(agent, id, feedbackMessage(text, batch, screenshot), crypto.randomUUID());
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
  const shot: Shot = captured.ok ? "taken" : captured.needsPermission ? "needs-permission" : "failed";
  return { message, shot };
}
