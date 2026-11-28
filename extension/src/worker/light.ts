// Light capture of a shared tab, without the browser's debugger, so Chrome
// shows no debugging bar: the page's console from the capture scripts the
// worker registers for the shared site, and its requests from
// chrome.webRequest. What needs the debugger, such as the DOM or a
// screenshot, attaches it for the moment a command runs.

import { redactHeaders, type NetworkUpdate } from "../shared/capture";

/** The match pattern of a site's pages: any port, which patterns cannot name. */
export function sitePattern(origin: string): string {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
}

const scriptId = (pattern: string, part: string) => `pinrail-${part}-${pattern.replace(/[^a-z0-9]/gi, "_")}`;

/** Registers the capture scripts for a site's pages, from their first line on. */
export async function registerCapture(origin: string) {
  const pattern = sitePattern(origin);
  const ids = [scriptId(pattern, "page"), scriptId(pattern, "relay")];
  const known = await chrome.scripting.getRegisteredContentScripts({ ids });
  if (known.length === ids.length) return;
  if (known.length) await chrome.scripting.unregisterContentScripts({ ids: known.map((s) => s.id) });
  await chrome.scripting.registerContentScripts([
    {
      id: ids[0],
      matches: [pattern],
      js: ["capture-page.js"],
      world: "MAIN",
      runAt: "document_start",
      persistAcrossSessions: false,
    },
    { id: ids[1], matches: [pattern], js: ["capture-relay.js"], runAt: "document_start", persistAcrossSessions: false },
  ]);
}

/** Unregisters a site's capture scripts, once no shared tab uses them. */
export async function unregisterCapture(origin: string) {
  const pattern = sitePattern(origin);
  const ids = [scriptId(pattern, "page"), scriptId(pattern, "relay")];
  await chrome.scripting.unregisterContentScripts({ ids }).catch(() => {});
}

/** Starts the capture scripts in a tab that is already loaded, for what it logs from now on. */
export async function injectCapture(tabId: number) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["capture-page.js"], world: "MAIN" });
  await chrome.scripting.executeScript({ target: { tabId }, files: ["capture-relay.js"] });
}

/** The type of a request as the debugger names it, from webRequest's. */
const TYPES: Record<string, string> = {
  main_frame: "document",
  sub_frame: "document",
  xmlhttprequest: "fetch",
  csp_report: "other",
  object: "other",
};

type Headers = chrome.webRequest.HttpHeader[] | undefined;

function headers(list: Headers, redact: boolean): Record<string, string> | undefined {
  if (!list) return undefined;
  return redactHeaders(Object.fromEntries(list.map((h) => [h.name, h.value ?? ""])), redact);
}

/** The reason in a status line such as `HTTP/1.1 404 Not Found`. */
function reason(statusLine: string | undefined): string | undefined {
  return statusLine?.replace(/^\S+\s+\d+\s*/, "") || undefined;
}

/** Where a request goes, decided for each tab: whether to keep it, and whether to hide credentials. */
export type RequestTaker = (tabId: number, details: { url: string; type: string }) => { redact: boolean } | null;

/**
 * Listens to the requests of the tabs that `take` keeps, and gives each
 * change as the network update the app keeps. Requests are keyed apart
 * from the debugger's, which full capture uses.
 */
export function watchRequests(take: RequestTaker, give: (tabId: number, update: NetworkUpdate) => void) {
  const filter = { urls: ["<all_urls>"] };
  const key = (id: string) => `w${id}`;
  chrome.webRequest.onBeforeRequest.addListener((d): undefined => {
    if (!take(d.tabId, d)) return;
    give(d.tabId, {
      key: key(d.requestId),
      url: d.url,
      method: d.method,
      type: TYPES[d.type] ?? d.type,
      at: Math.round(d.timeStamp),
      started: d.timeStamp / 1000,
      ...(d.requestBody ? { has_body: true } : {}),
    });
  }, filter);
  chrome.webRequest.onSendHeaders.addListener(
    (d) => {
      const kept = take(d.tabId, d);
      if (kept) give(d.tabId, { key: key(d.requestId), request_headers: headers(d.requestHeaders, kept.redact) });
    },
    filter,
    ["requestHeaders"],
  );
  chrome.webRequest.onHeadersReceived.addListener(
    (d): undefined => {
      const kept = take(d.tabId, d);
      if (!kept) return;
      const contentType = d.responseHeaders?.find((h) => h.name.toLowerCase() === "content-type")?.value;
      const length = d.responseHeaders?.find((h) => h.name.toLowerCase() === "content-length")?.value;
      give(d.tabId, {
        key: key(d.requestId),
        status: d.statusCode,
        status_text: reason(d.statusLine),
        ...(contentType ? { mime: contentType.split(";")[0].trim() } : {}),
        ...(length && /^\d+$/.test(length) ? { size: Number(length) } : {}),
        response_headers: headers(d.responseHeaders, kept.redact),
      });
    },
    filter,
    ["responseHeaders"],
  );
  chrome.webRequest.onCompleted.addListener((d) => {
    if (!take(d.tabId, d)) return;
    give(d.tabId, { key: key(d.requestId), ended: d.timeStamp / 1000, ...(d.fromCache ? { from_cache: true } : {}) });
  }, filter);
  chrome.webRequest.onErrorOccurred.addListener((d) => {
    if (!take(d.tabId, d)) return;
    give(d.tabId, { key: key(d.requestId), failed: d.error, ended: d.timeStamp / 1000 });
  }, filter);
}
