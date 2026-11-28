// The extension's connection to the Pinrail app: the port it listens on and
// the browser token that pairing gave. Both live in the extension's local
// storage, so the pairing lasts across browser restarts until the person
// removes the browser in the app's settings.

import { setServerSource } from "@pinrail/client";
import { appUrl, savedPort } from "./app";

const TOKEN = "token";

export type Connection = { port: number; token: string | null };

/** The saved port and token. */
export async function savedConnection(): Promise<Connection> {
  const [port, stored] = await Promise.all([savedPort(), chrome.storage.local.get(TOKEN)]);
  const token = stored[TOKEN];
  return { port, token: typeof token === "string" && token ? token : null };
}

/** Saves the browser token, or forgets it with `null`. */
export async function saveToken(token: string | null): Promise<void> {
  if (token) await chrome.storage.local.set({ [TOKEN]: token });
  else await chrome.storage.local.remove(TOKEN);
}

/** Points the shared API client at the app, with the browser token. */
export function connectClient({ port, token }: Connection) {
  setServerSource(async () => ({ url: appUrl(port), token: token ?? "" }));
}
