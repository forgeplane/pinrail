// Whether the browser lets an extension use its debugger. Chromium browsers
// do; Firefox does not, so full capture and what only the debugger can do
// are left out there.

/** Whether this browser gives the extension its debugger. */
export const hasDebugger = (): boolean => (chrome.runtime.getManifest().permissions ?? []).includes("debugger");

/** What a person or an agent reads when something needs the debugger that this browser does not have. */
export const needsDebugger = (what: string) =>
  `${what} needs Chrome or another Chromium browser: Firefox does not give extensions its debugger.`;
