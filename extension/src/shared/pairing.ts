// Pairing the extension with the Pinrail app. The extension asks with a
// digest of a secret it keeps, and shows the code the app answers with.
// The person compares the code in the app and approves; the extension then
// collects its browser token, which only the holder of the secret can do.

import { appUrl } from "./app";

/** What the extension asks for: the base access, and what acts for the
 *  person, which the person grants one by one: the terminal, answering
 *  questions, starting agents and adding work items. */
export const REQUESTED_SCOPES = [
  "sessions:read",
  "sessions:message",
  "sessions:files",
  "browser:link",
  "terminals:attach",
  "questions:answer",
  "runs:control",
  "items:write",
];

/** A pairing that waits for the person. */
export type Pairing = { id: string; code: string; expiresAt: string; secret: string };

/** How a pairing ended. */
export type Paired = { state: "approved"; token: string } | { state: "denied" } | { state: "expired" };

type WithBrands = Navigator & { userAgentData?: { brands: { brand: string }[]; platform: string } };

/** The browser alone, such as Firefox, as an agent reads it. */
export function browserAlone(nav: Navigator = navigator): string {
  const data = (nav as WithBrands).userAgentData;
  const brands = data?.brands.map((b) => b.brand) ?? [];
  const browser =
    (/ Firefox\//.test(nav.userAgent) ? "Firefox" : undefined) ??
    ["Microsoft Edge", "Brave", "Opera", "Vivaldi", "Arc", "Google Chrome", "Chromium"].find((name) =>
      brands.includes(name),
    ) ??
    "Chrome";
  return browser === "Google Chrome" ? "Chrome" : browser === "Microsoft Edge" ? "Edge" : browser;
}

/** The browser and system, as the app's dialog and settings name them. */
export function browserName(nav: Navigator = navigator): string {
  const data = (nav as WithBrands).userAgentData;
  const shown = browserAlone(nav);
  const platform = data?.platform || nav.platform;
  const system = /mac/i.test(platform)
    ? "macOS"
    : /win/i.test(platform)
      ? "Windows"
      : /linux|x11/i.test(platform)
        ? "Linux"
        : platform;
  return system ? `${shown} on ${system}` : shown;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** The SHA-256 digest of `text`, in hex. */
export async function sha256(text: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

/** Why the app refused, as its answer says, or a sentence of our own. */
async function refusal(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  return body?.message ?? fallback;
}

/** Asks the app on `port` to pair this extension. Rejects with a sentence to show. */
export async function startPairing(port: number, fetcher: typeof fetch = fetch): Promise<Pairing> {
  const secret = hex(crypto.getRandomValues(new Uint8Array(32)));
  let response: Response;
  try {
    response = await fetcher(`${appUrl(port)}/api/v1/browser/pairings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Pinrail",
        browser: browserName(),
        scopes: REQUESTED_SCOPES,
        secret_digest: await sha256(secret),
      }),
    });
  } catch {
    throw new Error(`Pinrail is not running on port ${port}.`);
  }
  if (response.status !== 201) throw new Error(await refusal(response, "Pinrail refused to pair."));
  const body = (await response.json()) as { id: string; code: string; expires_at: string };
  return { id: body.id, code: body.code, expiresAt: body.expires_at, secret };
}

/** Waits until the person answers `pairing` in the app, or it expires. */
export async function waitForPairing(
  port: number,
  pairing: Pairing,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<Paired> {
  for (;;) {
    let response: Response;
    try {
      response = await fetcher(`${appUrl(port)}/api/v1/browser/pairings/${pairing.id}/wait?timeout=25`, {
        headers: { authorization: `Bearer ${pairing.secret}` },
        signal,
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      // the app restarted or is slow: the pairing may still be waiting
      await new Promise((resolve) => setTimeout(resolve, 1000));
      continue;
    }
    if (response.status === 204) continue;
    if (response.status === 404) return { state: "expired" };
    if (!response.ok) throw new Error(await refusal(response, "Pinrail refused to pair."));
    const body = (await response.json()) as { state: "approved"; token: string } | { state: "denied" };
    return body.state === "approved" ? { state: "approved", token: body.token } : { state: "denied" };
  }
}
