// Sends the recordings a message holds: each screenshot is saved as a
// session file, the recording is recorded for `pinrail browser recording`,
// and its placeholder in the message becomes its tag.

import { api, recordingTag } from "@pinrail/client";
import type { SessionRef } from "../shared/originMemory";
import { draftLabel, RECORDED, sendRecord, type Draft } from "../shared/recording";
import { SHARES, sessionOf, type Shares } from "../shared/share";
import { draftPlaceholder } from "./Composer";

const PLACEHOLDER = /<pinrail-recording draft="([^"]+)"><\/pinrail-recording>/g;

const stamp = () => new Date().toISOString().replace(/\D/g, "").slice(0, 14);

function fromBase64(text: string): Blob {
  return new Blob([Uint8Array.from(atob(text), (c) => c.charCodeAt(0))], { type: "image/jpeg" });
}

/** The message with its recordings sent and tagged, and the ids of the drafts it sent. */
export async function withRecordings(
  session: SessionRef,
  message: string,
): Promise<{ message: string; sent: string[] }> {
  const ids = [...message.matchAll(PLACEHOLDER)].map((match) => match[1]);
  if (!ids.length) return { message, sent: [] };
  const stored = await chrome.storage.session.get([RECORDED, SHARES]);
  const drafts = (stored[RECORDED] as Draft[] | undefined) ?? [];
  const shares = (stored[SHARES] as Shares | undefined) ?? {};
  let out = message;
  for (const id of ids) {
    const draft = drafts.find((d) => d.id === id);
    if (!draft) {
      out = out.replace(draftPlaceholder(id), "");
      continue;
    }
    const when = stamp();
    const steps = await sendRecord({ type: "draft-steps", id });
    const saved = [];
    const save = async (encoded: string | null, name: string) =>
      encoded
        ? (await api.saveSessionFile(session.agent, session.id, new File([fromBase64(encoded)], name))).path
        : null;
    for (const [i, step] of steps.entries()) {
      const name = `recording-${when}-${String(i + 1).padStart(2, "0")}-${step.kind}`;
      saved.push({
        ...step,
        shot: await save(step.shot, `${name}.jpg`),
        before: await save(step.before, `${name}-before.jpg`),
      });
    }
    const { number } = await api.recordRecording(session.agent, session.id, {
      tab_id: draft.tabId,
      page: draft.page,
      started_at: draft.startedAt,
      ended_at: draft.endedAt,
      steps: saved,
    });
    const share = Object.values(shares).find((s) => s.tabId === draft.tabId);
    const shared = share?.state === "shared" && sessionOf(share, session) ? draft.tabId : undefined;
    out = out.replace(
      draftPlaceholder(id),
      recordingTag({ number, label: draftLabel(draft), url: draft.page.url, tab: shared }),
    );
  }
  return { message: out.trim(), sent: ids };
}
