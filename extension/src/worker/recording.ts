// The recording of shared tabs whose recording the person turned on: the
// steps the recorder script sends, each with a screenshot of the tab
// after it, kept in the extension's IndexedDB for five minutes, and the
// moment the person last sent a message from the side panel. Nothing
// leaves the browser until the agent runs `pinrail browser replay`.

import {
  KEPT_FOR,
  RECORDED,
  RECORDING_NOW,
  REPLAYED,
  replayWindow,
  type Draft,
  type DraftSteps,
  type RecordingNow,
  type Step,
} from "../shared/recording";
import { withoutDrawings } from "./cleanPage";
import { originOf } from "../shared/originMemory";
import { sitePattern } from "./light";
import { CommandError, type CommandResult } from "./link";
import { LeftTab, pictureOf } from "./visibleTab";

/** How long after a step its screenshot is taken, for the page to show what the step did. */
const SHOT_AFTER = 300;
/** The least time between two screenshots: Chrome takes two a second at most. */
const SHOT_EVERY = 550;
/** How long the page has to draw itself without Pinrail's drawings: a step's
 *  screenshot shows the page at that moment, so it does not wait longer. */
const CLEAN_WITHIN = 100;
/** The widest a screenshot is kept, in pixels. */
const SHOT_WIDTH = 1280;
/** The most bytes of screenshots one replay sends, newest first. */
const MAX_SHOTS = 6 * 1024 * 1024;
/** The key in the extension's session storage: when the person last sent a message, by tab. */
const SENT = "recordingSent";

/** A step as kept: its screenshot after it, and for a click on a link or a button the one before it. */
type Kept = Step & { id?: number; tabId: number; shot?: Blob; before?: Blob };

let opened: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("pinrail-recording", 2);
    request.onupgradeneeded = (event) => {
      if (event.oldVersion < 1) {
        const steps = request.result.createObjectStore("steps", { keyPath: "id", autoIncrement: true });
        steps.createIndex("tab", ["tabId", "at"]);
      }
      // the steps of the Record button's recordings not sent yet, by draft
      if (event.oldVersion < 2) request.result.createObjectStore("drafts", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      opened = null;
      reject(request.error);
    };
  });
  return opened;
}

const done = (transaction: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });

/** The steps of a tab between two times, oldest first. */
async function stepsOf(tabId: number, from: number, to: number): Promise<Kept[]> {
  const db = await database();
  const request = db
    .transaction("steps")
    .objectStore("steps")
    .index("tab")
    .getAll(IDBKeyRange.bound([tabId, from], [tabId, to]));
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as Kept[]);
    request.onerror = () => reject(request.error);
  });
}

/** Removes a tab's steps from before a time, or all of them. */
async function drop(tabId: number, before = Infinity) {
  const db = await database();
  const transaction = db.transaction("steps", "readwrite");
  const range = IDBKeyRange.bound([tabId, -Infinity], [tabId, before], false, true);
  const cursor = transaction.objectStore("steps").index("tab").openCursor(range);
  cursor.onsuccess = () => {
    if (!cursor.result) return;
    cursor.result.delete();
    cursor.result.continue();
  };
  await done(transaction);
}

async function keep(step: Kept): Promise<number> {
  const db = await database();
  const transaction = db.transaction("steps", "readwrite");
  const request = transaction.objectStore("steps").add(step);
  await done(transaction);
  return request.result as number;
}

async function attachShot(id: number, shot: Blob) {
  const db = await database();
  const transaction = db.transaction("steps", "readwrite");
  const store = transaction.objectStore("steps");
  const request = store.get(id);
  request.onsuccess = () => {
    if (request.result) store.put({ ...request.result, shot });
  };
  await done(transaction);
}

let lastShot = 0;
/** The last screenshot taken, of which tab and site. */
let latest: { tabId: number; site: string | null; shot: Blob } | null = null;

/** The sites that a tab is recorded on now. */
let recordedSites: (tabId: number) => string[] = () => [];

/** Tells the recording which sites a tab is recorded on: its screenshots show no other. */
export function limitScreenshots(sites: (tabId: number) => string[]) {
  recordedSites = sites;
}

const isRecordedSite = (tabId: number, site: string | null) => site !== null && recordedSites(tabId).includes(site);
/** The steps of each tab waiting for a screenshot, and the timer that takes it. */
const waiting = new Map<number, { ids: number[]; timer: ReturnType<typeof setTimeout> }>();

/** Takes a screenshot for a tab's step: the one after it, which the steps
 *  that follow it within the moment share. */
function shootLater(tabId: number, id: number) {
  const pending = waiting.get(tabId);
  if (pending) {
    pending.ids.push(id);
    return;
  }
  const wait = Math.max(SHOT_AFTER, lastShot + SHOT_EVERY - Date.now());
  const timer = setTimeout(() => {
    const ids = waiting.get(tabId)?.ids ?? [];
    waiting.delete(tabId);
    void track(tabId, shoot(tabId, ids)).catch(() => {});
  }, wait);
  waiting.set(tabId, { ids: [id], timer });
}

/** A screenshot of what the tab shows, scaled down, or null when the tab is
 *  not in front, or is on a site that is not recorded. It waits until Chrome
 *  takes another, unless `now`, when it is null if it cannot be taken at
 *  once. */
async function capture(tabId: number, now = false): Promise<Blob | null> {
  const wait = lastShot + SHOT_EVERY - Date.now();
  if (wait > 0) {
    if (now) return null;
    await new Promise((later) => setTimeout(later, wait));
  }
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active) return null;
  lastShot = Date.now();
  const take = () => pictureOf(tabId, (url) => isRecordedSite(tabId, originOf(url)));
  const picture = await withoutDrawings(tabId, take, CLEAN_WITHIN).catch((error) => {
    if (error instanceof LeftTab) return null;
    throw error;
  });
  if (!picture) return null;
  const { dataUrl, url } = picture;
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const scale = Math.min(1, SHOT_WIDTH / bitmap.width);
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const shot = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
  latest = { tabId, site: originOf(url), shot };
  return shot;
}

async function shoot(tabId: number, ids: number[]) {
  let shot: Blob | null;
  try {
    shot = await capture(tabId);
  } catch {
    // Chrome can refuse while the tab loads a page: once more, a moment later
    await new Promise((later) => setTimeout(later, SHOT_EVERY));
    shot = await capture(tabId).catch(() => null);
  }
  if (shot) for (const id of ids) await attachShot(id, shot);
}

/** The steps still being kept and the screenshots being taken for them, by tab. */
const working = new Map<number, Set<Promise<void>>>();

/** Keeps `work` in `working` until it ends. */
async function track(tabId: number, work: Promise<void>) {
  const tab = working.get(tabId) ?? new Set();
  working.set(tabId, tab.add(work));
  try {
    await work;
  } finally {
    tab.delete(work);
    if (!tab.size) working.delete(tabId);
  }
}

/** Waits until the steps a tab has sent are kept, each with its screenshot, which is taken now. */
async function settle(tabId: number) {
  await Promise.allSettled(working.get(tabId) ?? []);
  await shootNow(tabId).catch(() => {});
  // a screenshot whose timer ran out during the first wait
  await Promise.allSettled(working.get(tabId) ?? []);
}

/** Keeps a step of a recorded tab and takes its screenshot. The steps of
 *  the last five minutes are kept, and all those of a recording the Record
 *  button makes. */
export async function recordStep(tabId: number, step: Step, shootFirst = false) {
  await track(tabId, keepStep(tabId, step, shootFirst));
}

async function keepStep(tabId: number, step: Step, shootFirst: boolean) {
  // the page as it was, taken before a link or button can change it
  // too soon after the last screenshot, that one shows the page as it was
  const before = shootFirst
    ? ((await capture(tabId, true).catch(() => null)) ??
      (latest?.tabId === tabId && isRecordedSite(tabId, latest.site) ? latest.shot : null))
    : null;
  // it also shows the page after the steps still waiting for a screenshot
  const pending = waiting.get(tabId);
  if (before && pending) {
    clearTimeout(pending.timer);
    waiting.delete(tabId);
    for (const earlier of pending.ids) await attachShot(earlier, before);
  }
  const id = await keep({ ...step, tabId, ...(before ? { before } : {}) });
  shootLater(tabId, id);
  const now = (await recordingNow()) ?? stopping;
  const since = now?.tabId === tabId ? Math.min(now.startedAt, Date.now() - KEPT_FOR) : Date.now() - KEPT_FOR;
  await drop(tabId, since);
}

/** The tab the Record button records, if any. */
export async function recordingNow(): Promise<RecordingNow | null> {
  return ((await chrome.storage.session.get(RECORDING_NOW))[RECORDING_NOW] as RecordingNow | undefined) ?? null;
}

/** Takes the screenshot a tab's last steps wait for, now. */
async function shootNow(tabId: number) {
  const pending = waiting.get(tabId);
  if (!pending) return;
  clearTimeout(pending.timer);
  waiting.delete(tabId);
  await shoot(tabId, pending.ids);
}

/** Starts the Record button's recording of a tab. `started` is told the
 *  recording before the recorder is in the page, so that its first steps
 *  are kept. */
export async function startButtonRecording(tab: Omit<RecordingNow, "startedAt">, started: (now: RecordingNow) => void) {
  const now: RecordingNow = { ...tab, startedAt: Date.now() };
  await chrome.storage.session.set({ [RECORDING_NOW]: now });
  started(now);
  await startRecording(tab.tabId, tab.origin);
  await chrome.tabs.sendMessage(tab.tabId, { type: "recording-hint", shown: true }).catch(() => {});
}

/** The Record button's recording while it stops: its last steps can still be on their way. */
let stopping: RecordingNow | null = null;

/** Stops the Record button's recording and keeps its steps as a draft for
 *  the message box. The recorder stays while `stillRecorded`, as when the
 *  tab's Record what happens toggle is on. Answers the draft, or null when
 *  nothing was recorded. */
export async function stopButtonRecording(
  stillRecorded: (tabId: number) => boolean,
  siteRecordedBesides: (tabId: number, origin: string) => boolean,
): Promise<Draft | null> {
  const now = await recordingNow();
  if (!now) return null;
  const endedAt = Date.now();
  stopping = now;
  let steps: Kept[];
  try {
    await chrome.storage.session.remove(RECORDING_NOW);
    await chrome.tabs.sendMessage(now.tabId, { type: "recording-hint", shown: false }).catch(() => {});
    await settle(now.tabId);
    steps = await stepsOf(now.tabId, now.startedAt, endedAt);
  } finally {
    stopping = null;
  }
  if (!stillRecorded(now.tabId)) await stopRecording(now.tabId, now.origin, siteRecordedBesides(now.tabId, now.origin));
  if (!steps.length) return null;
  const tab = await chrome.tabs.get(now.tabId).catch(() => null);
  const draft: Draft = {
    id: crypto.randomUUID(),
    tabId: now.tabId,
    page: { url: tab?.url ?? now.url, title: tab?.title ?? now.title },
    startedAt: now.startedAt,
    endedAt,
    steps: steps.length,
  };
  const db = await database();
  const transaction = db.transaction("drafts", "readwrite");
  transaction.objectStore("drafts").put({
    id: draft.id,
    steps: steps.map(({ id: _id, tabId: _tab, ...step }) => step),
  });
  await done(transaction);
  const drafts = ((await chrome.storage.session.get(RECORDED))[RECORDED] as Draft[] | undefined) ?? [];
  await chrome.storage.session.set({ [RECORDED]: [...drafts, draft] });
  await pruneDrafts();
  return draft;
}

/** Removes the steps of drafts that are no longer listed, as after Chrome
 *  restarted: the list is gone with the browser's session, and IndexedDB
 *  keeps the steps. */
export async function pruneDrafts() {
  const listed = new Set(
    (((await chrome.storage.session.get(RECORDED))[RECORDED] as Draft[] | undefined) ?? []).map((d) => d.id),
  );
  const db = await database();
  const transaction = db.transaction("drafts", "readwrite");
  const keys = transaction.objectStore("drafts").getAllKeys();
  keys.onsuccess = () => {
    for (const key of keys.result) if (!listed.has(String(key))) transaction.objectStore("drafts").delete(key);
  };
  await done(transaction);
}

/** A draft's steps, each screenshot as base64, for the panel to send. */
export async function draftSteps(id: string): Promise<DraftSteps> {
  const db = await database();
  const request = db.transaction("drafts").objectStore("drafts").get(id);
  type Saved = Step & { shot?: Blob; before?: Blob };
  const kept = await new Promise<{ steps: Saved[] } | undefined>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as { steps: Saved[] } | undefined);
    request.onerror = () => reject(request.error);
  });
  const encoded = async (blob?: Blob) => (blob ? base64(new Uint8Array(await blob.arrayBuffer())) : null);
  const steps: DraftSteps = [];
  for (const { shot, before, ...step } of kept?.steps ?? [])
    steps.push({ ...step, shot: await encoded(shot), before: await encoded(before) });
  return steps;
}

/** Forgets drafts, once sent or removed from the message. */
export async function dropDrafts(ids: string[]) {
  const db = await database();
  const transaction = db.transaction("drafts", "readwrite");
  for (const id of ids) transaction.objectStore("drafts").delete(id);
  await done(transaction);
  const drafts = ((await chrome.storage.session.get(RECORDED))[RECORDED] as Draft[] | undefined) ?? [];
  await chrome.storage.session.set({ [RECORDED]: drafts.filter((d) => !ids.includes(d.id)) });
}

/** The match pattern's id of the recorder script of a site. */
const scriptId = (origin: string) => `pinrail-recorder-${sitePattern(origin).replace(/[^a-z0-9]/gi, "_")}`;

/** Starts recording a tab: the recorder in the page now and in every page of the site it loads. */
export async function startRecording(tabId: number, origin: string) {
  const id = scriptId(origin);
  const known = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  if (!known.length)
    await chrome.scripting.registerContentScripts([
      {
        id,
        matches: [sitePattern(origin)],
        js: ["recorder.js"],
        runAt: "document_start",
        persistAcrossSessions: false,
      },
    ]);
  await chrome.scripting.executeScript({ target: { tabId }, files: ["recorder.js"] }).catch(() => {});
}

/** Stops recording a tab and forgets what it recorded. The site's recorder
 *  script goes when no other recorded tab is of the same site. */
export async function stopRecording(tabId: number, origin: string, siteStillRecorded: boolean) {
  if (!siteStillRecorded) await chrome.scripting.unregisterContentScripts({ ids: [scriptId(origin)] }).catch(() => {});
  await chrome.tabs.sendMessage(tabId, { type: "stop-recording" }).catch(() => {});
  const pending = waiting.get(tabId);
  if (pending) clearTimeout(pending.timer);
  waiting.delete(tabId);
  await drop(tabId);
  const stored = (await chrome.storage.session.get(SENT))[SENT] as Record<number, number> | undefined;
  if (stored?.[tabId] !== undefined) {
    const { [tabId]: _gone, ...left } = stored;
    await chrome.storage.session.set({ [SENT]: left });
  }
}

/** Marks the moment the person sent a message about these tabs. */
export async function markSent(tabIds: number[], at = Date.now()) {
  if (!tabIds.length) return;
  const stored = ((await chrome.storage.session.get(SENT))[SENT] as Record<number, number> | undefined) ?? {};
  for (const tabId of tabIds) stored[tabId] = at;
  await chrome.storage.session.set({ [SENT]: stored });
}

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Answers `pinrail browser replay`: the steps of the window it asks for, with their screenshots. */
export async function runReplayCommand(
  tabId: number,
  recording: boolean,
  params: { last_ms?: unknown },
): Promise<CommandResult> {
  if (!recording)
    throw new CommandError(
      "invalid",
      "This tab is not recorded: the person turns recording on for it in the Pinrail side panel.",
    );
  const last = Math.min(Number(params.last_ms) || REPLAYED, KEPT_FOR);
  const sent = ((await chrome.storage.session.get(SENT))[SENT] as Record<number, number> | undefined)?.[tabId] ?? null;
  const span = replayWindow(Date.now(), last, sent);
  // the newest steps may still be on their way to the store
  await settle(tabId);
  const kept = await stepsOf(tabId, span.from, span.to);
  // the screenshots of the newest steps, while they fit
  let room = MAX_SHOTS;
  const shots = new Map<number, string>();
  const befores = new Map<number, string>();
  for (const step of [...kept].reverse()) {
    for (const [blob, into] of [
      [step.shot, shots],
      [step.before, befores],
    ] as const) {
      if (!blob || blob.size > room) continue;
      room -= blob.size;
      into.set(step.id!, base64(new Uint8Array(await blob.arrayBuffer())));
    }
  }
  const steps = kept.map(({ id, tabId: _tab, shot: _shot, before: _before, ...step }) => ({
    ...step,
    shot: shots.get(id!) ?? null,
    before: befores.get(id!) ?? null,
  }));
  return { result: { ...span, steps } };
}
