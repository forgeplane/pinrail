// A tab under the browser's debugger: the commands of its protocol that the
// worker sends to the tab, and the events of the tab that a command waits
// for.

/** The version of the debugger protocol that the worker asks for. */
export const PROTOCOL = "1.3";

export type Params = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Sends a command of the debugger protocol to a tab, and gives its answer. */
export type Send = (method: string, params?: Params) => Promise<Params>;

/** A tab, for what runs commands on it. */
export type Target = {
  send: Send;
  /** Resolves when the tab's debugger says `method`, with whether it did within the time. */
  waitFor(method: string, within: number): Promise<boolean>;
  /** Collects the events `method` of the tab while `during` runs. */
  collect(method: string, during: () => Promise<unknown>): Promise<Params[]>;
  /** Subscribes to events `method` of the tab until the returned unsubscribe function is called. */
  on(method: string, handler: (params: Params) => void): () => void;
};

/** who waits for an event of a tab's debugger, or collects them */
const listeners = new Set<(tabId: number, method: string, params: Params) => void>();

export const send =
  (tabId: number): Send =>
  async (method, params) =>
    ((await chrome.debugger.sendCommand({ tabId }, method, params)) ?? {}) as Params;

/** Tells whoever waits for it that a tab's debugger said `method`. */
export function heard(tabId: number, method: string, params: Params) {
  for (const listener of [...listeners]) listener(tabId, method, params);
}

export function target(tabId: number): Target {
  return {
    send: send(tabId),
    waitFor: (method, within) =>
      new Promise((resolve) => {
        const listener = (tab: number, said: string) => {
          if (tab !== tabId || said !== method) return;
          clearTimeout(late);
          listeners.delete(listener);
          resolve(true);
        };
        const late = setTimeout(() => {
          listeners.delete(listener);
          resolve(false);
        }, within);
        listeners.add(listener);
      }),
    async collect(method, during) {
      const collected: Params[] = [];
      const listener = (tab: number, said: string, params: Params) => {
        if (tab === tabId && said === method) collected.push(params);
      };
      listeners.add(listener);
      try {
        await during();
      } finally {
        listeners.delete(listener);
      }
      return collected;
    },
    on(method, handler) {
      const listener = (tab: number, said: string, params: Params) => {
        if (tab === tabId && said === method) handler(params);
      };
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** What the debugger said went wrong: its errors are JSON with a `message`. */
export function debuggerMessage(error: unknown): string {
  const text = (error as Error)?.message ?? String(error);
  try {
    return (JSON.parse(text) as { message?: string }).message ?? text;
  } catch {
    return text;
  }
}
