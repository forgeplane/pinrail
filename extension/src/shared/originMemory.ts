// The session the person last used beside each site, such as
// http://localhost:5173, so the side panel opens it on the next visit.

const KEY = "sessionsByOrigin";

export type SessionRef = { agent: string; id: string };

/** The origin of `url` when it is a web page, such as `http://localhost:5173`. */
export function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const { protocol, origin } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? origin : null;
  } catch {
    return null;
  }
}

async function all(): Promise<Record<string, SessionRef>> {
  const stored = await chrome.storage.local.get(KEY);
  return (stored[KEY] as Record<string, SessionRef> | undefined) ?? {};
}

export async function rememberedSession(origin: string): Promise<SessionRef | null> {
  return (await all())[origin] ?? null;
}

export async function rememberSession(origin: string, session: SessionRef): Promise<void> {
  await chrome.storage.local.set({ [KEY]: { ...(await all()), [origin]: session } });
}

/** The origin of the tab the person is looking at, if it is a page the
 *  extension may read, as the pages of this computer are. */
export async function activeOrigin(): Promise<string | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return originOf(tab?.url);
}
