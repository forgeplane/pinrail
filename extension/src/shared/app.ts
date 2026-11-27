// Finding the Pinrail app: the port it listens on, which the person can
// change in the options, and whether the app answers there.

export const DEFAULT_PORT = 4747;

/** What the app says about itself at `/api/v1/info`. */
export type AppInfo = { version: string; port: number };

/** Whether the app answers, and what it said or why it did not. */
export type Probe = { ok: true; url: string; info: AppInfo } | { ok: false; url: string; error: string };

/** The app's base URL on `port`. */
export function appUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

/** A port as the person typed it, if it is one. */
export function parsePort(text: string): number | undefined {
  const port = Number(text.trim());
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}

/** The port the person chose, or the default. */
export async function savedPort(): Promise<number> {
  const { port } = await chrome.storage.local.get("port");
  return typeof port === "number" ? port : DEFAULT_PORT;
}

export async function savePort(port: number): Promise<void> {
  await chrome.storage.local.set({ port });
}

/** Asks the app on `port` for its info. */
export async function probe(port: number, fetcher: typeof fetch = fetch): Promise<Probe> {
  const url = appUrl(port);
  try {
    const response = await fetcher(`${url}/api/v1/info`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return { ok: false, url, error: `The app answered with HTTP ${response.status}.` };
    const body = (await response.json()) as Partial<AppInfo>;
    if (typeof body.version !== "string") return { ok: false, url, error: "The answer is not Pinrail's." };
    return { ok: true, url, info: { version: body.version, port: body.port ?? port } };
  } catch {
    return { ok: false, url, error: `Pinrail is not running on port ${port}.` };
  }
}
