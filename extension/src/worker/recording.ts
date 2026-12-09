// The recording of shared tabs whose recording the person turned on: the
// steps the recorder script sends, each with a screenshot of the tab
// after it, kept in the extension's IndexedDB for five minutes, and the
// moment the person last sent a message from the side panel. Nothing
// leaves the browser until the agent runs `pinrail browser replay`.

import { KEPT_FOR, REPLAYED, replayWindow, type Step } from "../shared/recording";
import { sitePattern } from "./light";
import { CommandError, type CommandResult } from "./link";

/** How long after a step its screenshot is taken, for the page to show what the step did. */
const SHOT_AFTER = 300;
/** The least time between two screenshots: Chrome takes two a second at most. */
const SHOT_EVERY = 550;
/** The widest a screenshot is kept, in pixels. */
const SHOT_WIDTH = 1280;
/** The most bytes of screenshots one replay sends, newest first. */
const MAX_SHOTS = 6 * 1024 * 1024;
/** The key in the extension's session storage: when the person last sent a message, by tab. */
const SENT = "recordingSent";

type Kept = Step & { id?: number; tabId: number; shot?: Blob };

let opened: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("pinrail-recording", 1);
    request.onupgradeneeded = () => {
      const steps = request.result.createObjectStore("steps", { keyPath: "id", autoIncrement: true });
      steps.createIndex("tab", ["tabId", "at"]);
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
    void shoot(tabId, ids);
  }, wait);
  waiting.set(tabId, { ids: [id], timer });
}

/** A screenshot of what the tab shows, scaled down, or null when the tab is not in front. */
async function capture(tabId: number): Promise<Blob | null> {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active) return null;
  lastShot = Date.now();
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const scale = Math.min(1, SHOT_WIDTH / bitmap.width);
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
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

/** Keeps a step of a recorded tab and takes its screenshot. */
export async function recordStep(tabId: number, step: Step) {
  const id = await keep({ ...step, tabId });
  shootLater(tabId, id);
  await drop(tabId, Date.now() - KEPT_FOR);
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
  const kept = await stepsOf(tabId, span.from, span.to);
  // the screenshots of the newest steps, while they fit
  let room = MAX_SHOTS;
  const shots = new Map<number, string>();
  for (const step of [...kept].reverse()) {
    if (!step.shot || step.shot.size > room) continue;
    room -= step.shot.size;
    shots.set(step.id!, base64(new Uint8Array(await step.shot.arrayBuffer())));
  }
  const steps = kept.map(({ id, tabId: _tab, shot: _shot, ...step }) => ({ ...step, shot: shots.get(id!) ?? null }));
  return { result: { ...span, steps } };
}
