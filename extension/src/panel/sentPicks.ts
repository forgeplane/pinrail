// The picks sent from a session, as the Picks tab and the pills of the
// thread show them: every pick the app keeps, grouped by the batch it went
// in, with the message that carried it. Check again takes each element's
// part of a new screenshot, compares it with the one sent, and keeps what
// it found on the pick.

import { api, serverUrl, splitPicks, type PickRef, type SentPick, type SessionMessage } from "@pinrail/client";
import { createContext, useCallback, useEffect, useRef, useState } from "react";
import { pageKey } from "../shared/markers";
import { send } from "../shared/messages";
import type { SessionRef } from "../shared/originMemory";
import { croppedRect } from "./feedback";

/** What a check found: the element changed, looks the same, is gone from
 *  the page, or was not checked, as without a screenshot. */
export type PickStatus = "changed" | "same" | "gone" | "unchecked";

export const STATUS_LABEL: Record<PickStatus, string> = {
  changed: "Changed",
  same: "Same",
  gone: "Gone",
  unchecked: "Not checked",
};

/** The last check of a pick, with whether its element looked different. */
type Checked = { at: string; screenshot: string | null; lost: boolean; changed?: boolean };

export function statusOf(pick: SentPick): PickStatus {
  const checked = pick.checked as Checked | undefined;
  if (!checked) return "unchecked";
  if (checked.lost) return "gone";
  if (typeof checked.changed !== "boolean") return "unchecked";
  return checked.changed ? "changed" : "same";
}

/** A batch of picks sent together, and the message that carried them. */
export type PickBatch = { batch: number; at: string; picks: SentPick[]; message: SessionMessage | null };

/** The batches, newest first, each with the message that carried them: the
 *  first one sent after the batch was recorded that names its picks, as the
 *  extension records a batch, then sends its message. */
export function batchesOf(picks: SentPick[], messages: SessionMessage[]): PickBatch[] {
  const grouped = new Map<number, SentPick[]>();
  for (const pick of picks) grouped.set(pick.batch, [...(grouped.get(pick.batch) ?? []), pick]);
  const batches = [...grouped.entries()]
    .map(([batch, picks]) => ({ batch, at: picks[0].at, picks: picks.sort((a, b) => a.number - b.number) }))
    .sort((a, b) => a.batch - b.batch);
  const numbersIn = (text: string) =>
    new Set(
      splitPicks(text)
        .filter((part): part is PickRef => typeof part !== "string" && !part.recording)
        .map((part) => part.number),
    );
  const sorted = messages
    .map((m) => ({ message: m, numbers: numbersIn(m.text) }))
    .filter((m) => m.numbers.size)
    .sort((a, b) => a.message.sent_at.localeCompare(b.message.sent_at));
  // a reply names picks sent before too, but after their own message
  const out: PickBatch[] = batches.map((b) => {
    const found = sorted.find((m) => m.message.sent_at >= b.at && m.numbers.has(b.picks[0].number));
    return { ...b, message: found?.message ?? null };
  });
  return out.reverse();
}

/** A session file's address, from its path, for an image to show. */
export function fileUrl(base: string, session: SessionRef, path: string | null | undefined): string | null {
  if (!path || !base) return null;
  const name = path.split(/[\\/]/).pop()!;
  return `${base}/api/v1/sessions/${encodeURIComponent(session.agent)}/${encodeURIComponent(session.id)}/files/${encodeURIComponent(name)}`;
}

/** The side of the square both pictures are scaled to before they are compared. */
const COMPARE_SIZE = 24;
/** How far apart, on average, two pictures' pixels may be and still look the same, out of 255. */
const SAME_WITHIN = 8;

/** The pixels of a picture, scaled to a small square. */
async function pixels(blob: Blob): Promise<{ data: Uint8ClampedArray; ratio: number }> {
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(COMPARE_SIZE, COMPARE_SIZE);
  const context = canvas.getContext("2d")!;
  context.drawImage(bitmap, 0, 0, COMPARE_SIZE, COMPARE_SIZE);
  return { data: context.getImageData(0, 0, COMPARE_SIZE, COMPARE_SIZE).data, ratio: bitmap.width / bitmap.height };
}

/** Whether two pictures of an element look different: another shape, or
 *  pixels that differ more than a re-render would make them. */
export async function looksDifferent(before: Blob, after: Blob): Promise<boolean> {
  const [a, b] = await Promise.all([pixels(before), pixels(after)]);
  if (Math.abs(a.ratio - b.ratio) / a.ratio > 0.1) return true;
  let total = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    total +=
      Math.abs(a.data[i] - b.data[i]) +
      Math.abs(a.data[i + 1] - b.data[i + 1]) +
      Math.abs(a.data[i + 2] - b.data[i + 2]);
  }
  return total / ((a.data.length / 4) * 3) > SAME_WITHIN;
}

const stamp = () => new Date().toISOString().replace(/\D/g, "").slice(0, 14);

/** How long after a check another runs by itself, when the Picks tab or a
 *  pill's tooltip opens. */
const AUTO_EVERY_MS = 60_000;

export type Note = { text: string; permission?: boolean };

/** The session's sent picks, and Check again. */
export function useSentPicks(session: SessionRef, changes: number) {
  const [picks, setPicks] = useState<SentPick[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [base, setBase] = useState("");
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [loaded, setLoaded] = useState(0);
  const lastCheck = useRef(0);
  const latest = useRef(picks);
  latest.current = picks;

  useEffect(() => {
    void serverUrl().then(setBase);
    let gone = false;
    api.picks(session.agent, session.id, true).then(
      ({ picks, next }) => {
        if (gone) return;
        setPicks(picks);
        setNext(next);
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [session.agent, session.id, changes, loaded]);

  /** Checks the picks of the page beside the panel: those of the last batch
   *  sent from it, whose markers it shows. `quiet` says nothing when it
   *  cannot check, as when it runs by itself. */
  const checkAgain = useCallback(
    async (quiet = false) => {
      lastCheck.current = Date.now();
      setChecking(true);
      if (!quiet) setNote(null);
      try {
        const located = await send({ type: "locate-markers" });
        if (!located) {
          if (!quiet) setNote({ text: "Open the page the picks were sent from, then check again." });
          return;
        }
        const captured = await send({ type: "capture", withoutMarkers: true });
        const at = new Date().toISOString();
        const when = stamp();
        const page = captured.ok && captured.tabUrl ? pageKey(captured.tabUrl) : null;
        // the markers on the page are those of the last batch sent from it
        const fromPage = latest.current.filter((p) => !page || (p.page?.url && pageKey(p.page.url) === page));
        const last = Math.max(...fromPage.map((p) => p.batch));
        for (const pick of fromPage.filter((p) => p.batch === last)) {
          const where = located.picks.find((p) => p.number === pick.number);
          if (!where) continue;
          let screenshot: string | null = null;
          let changed: boolean | undefined;
          if (captured.ok && where.rect) {
            const crop = await croppedRect(captured.dataUrl, where.rect, located.viewport);
            if (crop) {
              const file = new File([crop], `pick-${when}-${pick.number}-again.png`, { type: "image/png" });
              screenshot = (await api.saveSessionFile(session.agent, session.id, file)).path;
              const sent = fileUrl(base || (await serverUrl()), session, pick.screenshot);
              if (sent) {
                const before = await fetch(sent)
                  .then((r) => (r.ok ? r.blob() : null))
                  .catch(() => null);
                if (before) changed = await looksDifferent(before, crop).catch(() => undefined);
              }
            }
          }
          const checked: Checked = { at, screenshot, lost: where.lost, ...(changed === undefined ? {} : { changed }) };
          await api.updatePick(session.agent, session.id, pick.id, { checked });
        }
        if (!captured.ok && !quiet)
          setNote({
            text: captured.needsPermission
              ? "Pinrail checked where each element is, without a screenshot: Chrome lets it capture a tab only with your permission."
              : captured.error,
            permission: captured.needsPermission,
          });
        setLoaded((n) => n + 1);
      } finally {
        setChecking(false);
      }
    },
    [session, base],
  );

  /** Checks again by itself, at most once a minute. */
  const checkSoon = useCallback(() => {
    if (checking || Date.now() - lastCheck.current < AUTO_EVERY_MS || !latest.current.length) return;
    void checkAgain(true);
  }, [checking, checkAgain]);

  return { picks, next, base, checking, note, setNote, checkAgain, checkSoon };
}

/** What the thread's pills need: the pick each stands for, and opening it in the Picks tab. */
export type PillContext = {
  /** the sent pick a pill numbers, as a number names one pick of the session */
  pickOf: (number: number) => SentPick | undefined;
  base: string;
  session: SessionRef;
  open: (pick: SentPick) => void;
  checkSoon: () => void;
};

export const SentPillContext = createContext<PillContext | null>(null);
