// The batch of picks not sent yet, which the worker fills as the person
// picks and the panel edits: removing one, clearing them all once sent.
// Whether a message box is open, which shows the picks as pills, decides
// whether the bar over the panel lists them.

import { useEffect, useState, useSyncExternalStore } from "react";
import { BATCH, PICK_PAGE_SHOT, type Batched } from "../shared/messages";

async function read(): Promise<Batched[]> {
  return ((await chrome.storage.session.get(BATCH))[BATCH] as Batched[] | undefined) ?? [];
}

async function write(batch: Batched[]) {
  await chrome.storage.session.set({ [BATCH]: batch });
}

export const batchStore = {
  comment: async (number: number, comment: string) =>
    write((await read()).map((b) => (b.number === number ? { ...b, comment } : b))),
  remove: async (number: number) => {
    const current = await read();
    const removed = current.filter((b) => b.number === number);
    const kept = current.filter((b) => b.number !== number);
    await write(kept);
    const drop = removed.map((b) => b.cropKey).filter((k): k is string => !!k);
    if (kept.length === 0) drop.push(PICK_PAGE_SHOT);
    if (drop.length) await chrome.storage.session.remove(drop);
  },
  clear: async () => {
    const current = await read();
    await write([]);
    const drop = current.map((b) => b.cropKey).filter((k): k is string => !!k);
    drop.push(PICK_PAGE_SHOT);
    await chrome.storage.session.remove(drop);
  },
};

/** The batch, as it changes. */
export function useBatch(): Batched[] {
  const [batch, setBatch] = useState<Batched[]>([]);
  useEffect(() => {
    const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes[BATCH]) setBatch((changes[BATCH].newValue as Batched[] | undefined) ?? []);
    };
    chrome.storage.session.onChanged.addListener(changed);
    void read().then(setBatch);
    return () => chrome.storage.session.onChanged.removeListener(changed);
  }, []);
  return batch;
}

/** How many message boxes are open, and who listens. */
let boxes = 0;
const listeners = new Set<() => void>();

/** Counts an open message box while the calling component is mounted. */
export function useMessageBox() {
  useEffect(() => {
    boxes += 1;
    listeners.forEach((listen) => listen());
    return () => {
      boxes -= 1;
      listeners.forEach((listen) => listen());
    };
  }, []);
}

/** Whether a message box is open, which shows the picks itself. */
export function useMessageBoxOpen(): boolean {
  return useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    () => boxes > 0,
  );
}
