// Reads cookies, localStorage, sessionStorage and IndexedDB stores of a
// shared tab. Runs in the page's MAIN world without attaching Chrome's
// debugger in light capture; in full capture, also reads HttpOnly cookies
// and cookie flags through the already-attached debugger.

import {
  formatStorageResult,
  parseDocumentCookies,
  parseKinds,
  type RawCookie,
  type RawDatabase,
  type RawEntry,
  type RawPageStorage,
} from "../shared/storage";
import { debuggerMessage, send, type Params } from "./debuggee";
import { CommandError, type CommandResult } from "./link";

type PageDump = {
  origin: string;
  cookieString?: string;
  cookiesError?: string;
  local?: RawEntry[];
  localError?: string;
  session?: RawEntry[];
  sessionError?: string;
  indexeddb?: RawDatabase[];
  indexeddbError?: string;
};

/** Runs in the page's MAIN world: must stay self-contained with no outer imports. */
async function readPageStorage(
  wantCookies: boolean,
  wantLocal: boolean,
  wantSession: boolean,
  wantIndexedDb: boolean,
): Promise<PageDump> {
  const dump: PageDump = { origin: location.origin };

  if (wantCookies) {
    try {
      dump.cookieString = document.cookie;
    } catch (error) {
      dump.cookiesError = error instanceof Error ? error.message : String(error);
    }
  }

  const readWebStorage = (area: () => Storage): { entries?: RawEntry[]; error?: string } => {
    try {
      const store = area();
      const entries: RawEntry[] = [];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key !== null) entries.push({ key, value: store.getItem(key) ?? "" });
      }
      return { entries };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  };

  if (wantLocal) {
    const read = readWebStorage(() => window.localStorage);
    dump.local = read.entries;
    dump.localError = read.error;
  }

  if (wantSession) {
    const read = readWebStorage(() => window.sessionStorage);
    dump.session = read.entries;
    dump.sessionError = read.error;
  }

  if (wantIndexedDb) {
    try {
      if (!window.indexedDB || typeof window.indexedDB.databases !== "function") {
        dump.indexeddb = [];
      } else {
        const listed = await window.indexedDB.databases();
        const databases: RawDatabase[] = [];
        for (const info of listed) {
          if (!info.name) continue;
          const dbInfo: RawDatabase = {
            name: info.name,
            ...(info.version !== undefined ? { version: info.version } : {}),
            stores: [],
          };
          const stores = await new Promise<{ name: string; count?: number }[]>((resolve) => {
            let settled = false;
            const finish = (value: { name: string; count?: number }[]) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              resolve(value);
            };
            const timer = setTimeout(() => finish([]), 1_500);
            try {
              const req = window.indexedDB.open(info.name!);
              req.onupgradeneeded = () => {
                req.transaction?.abort();
                finish([]);
              };
              req.onerror = () => finish([]);
              req.onblocked = () => finish([]);
              req.onsuccess = () => {
                const db = req.result;
                const names = Array.from(db.objectStoreNames);
                if (names.length === 0) {
                  db.close();
                  return finish([]);
                }
                try {
                  const tx = db.transaction(names, "readonly");
                  const out: { name: string; count?: number }[] = names.map((name) => ({ name }));
                  let left = names.length;
                  names.forEach((name, idx) => {
                    const countReq = tx.objectStore(name).count();
                    countReq.onsuccess = () => {
                      out[idx].count = countReq.result;
                      if (--left === 0) {
                        db.close();
                        finish(out);
                      }
                    };
                    countReq.onerror = () => {
                      if (--left === 0) {
                        db.close();
                        finish(out);
                      }
                    };
                  });
                } catch {
                  db.close();
                  finish(names.map((name) => ({ name })));
                }
              };
            } catch {
              finish([]);
            }
          });
          dbInfo.stores = stores;
          databases.push(dbInfo);
        }
        dump.indexeddb = databases;
      }
    } catch (error) {
      dump.indexeddbError = error instanceof Error ? error.message : String(error);
    }
  }

  return dump;
}

type CdpCookie = {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
  expires?: number;
};

/** Runs `pinrail browser storage` on a shared tab, redacting per session before leaving Chrome. */
export async function runStorageCommand(
  tabId: number,
  url: string,
  params: Params,
  redact: boolean,
  full: boolean,
): Promise<CommandResult> {
  const parsed = parseKinds(params.kind);
  if (!parsed.ok) throw new CommandError("invalid", parsed.error);
  const { kinds } = parsed;

  const wantCookies = kinds.includes("cookies");
  const wantLocal = kinds.includes("local");
  const wantSession = kinds.includes("session");
  const wantIndexedDb = kinds.includes("indexeddb");

  const [ran] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    world: "MAIN",
    func: readPageStorage,
    args: [wantCookies && !full, wantLocal, wantSession, wantIndexedDb],
  });
  const dump = ran?.result as PageDump | undefined;
  if (!dump) throw new CommandError("browser_failed", "The page did not answer.");

  let cookies: RawCookie[] | undefined;
  let cookiesError = dump.cookiesError;
  let httpOnlyIncluded = false;
  if (wantCookies) {
    if (full) {
      try {
        const answer = await send(tabId)("Network.getCookies", { urls: [url] });
        const list = (answer?.cookies ?? []) as CdpCookie[];
        cookies = list.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          http_only: c.httpOnly,
          secure: c.secure,
          same_site: c.sameSite,
          expires: c.expires,
        }));
        httpOnlyIncluded = true;
      } catch (error) {
        cookiesError = debuggerMessage(error);
      }
    } else {
      cookies = dump.cookieString !== undefined ? parseDocumentCookies(dump.cookieString) : [];
    }
  }

  const raw: RawPageStorage = {
    origin: dump.origin,
    cookies,
    cookiesError,
    local: dump.local,
    localError: dump.localError,
    session: dump.session,
    sessionError: dump.sessionError,
    indexeddb: dump.indexeddb,
    indexeddbError: dump.indexeddbError,
  };

  const result = formatStorageResult(raw, {
    kinds,
    grep: typeof params.grep === "string" ? params.grep : undefined,
    limit: params.limit,
    redact,
    capture: full ? "full" : "light",
    httpOnlyIncluded,
  });

  return { result };
}
