// Sends what the person wrote in a message box to a session: the
// recordings it holds, then its picks with their screenshots, or else the
// text alone.

import { api, pickTag, splitPicks } from "@pinrail/client";
import { send as sendWorker, type Batched } from "../shared/messages";
import type { SessionRef } from "../shared/originMemory";
import { sendShare } from "../shared/share";
import { batchStore } from "./batch";
import { pickRef } from "./pills";
import { dropDrafts } from "./Record";
import { sendWithPicks, type Shot } from "./sendPicks";
import { withRecordings } from "./sendRecordings";

/** Sends `message`, the text with each pill as its tag, with the batch of
 *  picks, each numbered `shift` higher, as its pill showed it. Answers the
 *  message sent, and what became of the screenshot when picks went with it. */
export async function sendComposed(
  session: SessionRef,
  message: string,
  batch: Batched[],
  browserTab: number | undefined,
  shift = 0,
): Promise<{ sent: Awaited<ReturnType<typeof api.sendMessage>>; shot: Shot | null }> {
  // the recordings of the session's tabs are read up to this moment
  void sendShare({ type: "mark-sent", session }).catch(() => {});
  const recorded = await withRecordings(session, message);
  const flushed = await sendWorker({ type: "flush-picks" });
  const picks = (flushed ?? batch).map((b) => ({ ...b, number: b.number + shift }));
  let answer: { sent: Awaited<ReturnType<typeof api.sendMessage>>; shot: Shot | null };
  if (!picks.length) {
    const sent = await api.sendMessage(session.agent, session.id, recorded.message, crypto.randomUUID(), {
      browserTab,
    });
    answer = { sent, shot: null };
  } else {
    // a pick that finished capturing as Send was pressed goes too, though its pill was not drawn yet
    const present = new Set(
      splitPicks(recorded.message)
        .filter((part): part is Exclude<typeof part, string> => typeof part !== "string" && !part.recording)
        .map((part) => part.number),
    );
    const missing = picks.filter((b) => !present.has(b.number)).map((b) => pickTag(pickRef(b.number, b.pick)));
    const text = missing.length ? [missing.join(" "), recorded.message].filter(Boolean).join(" ") : recorded.message;
    const { message: sent, shot } = await sendWithPicks(session, text, picks, browserTab);
    void batchStore.clear();
    answer = { sent, shot };
  }
  if (recorded.sent.length) void dropDrafts(recorded.sent);
  return answer;
}
