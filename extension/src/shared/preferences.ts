// Side panel preferences persisted in `chrome.storage.local`.

/** Whether sending picks automatically captures and attaches a screenshot of the tab. */
export const PICK_SCREENSHOT = "pickScreenshot";

/** Reads whether sending picks captures a screenshot (defaults to `true`). */
export async function getPickScreenshot(): Promise<boolean> {
  const stored = await chrome.storage.local.get(PICK_SCREENSHOT);
  return stored[PICK_SCREENSHOT] !== false;
}

/** Persists whether sending picks captures a screenshot. */
export function savePickScreenshot(enabled: boolean): Promise<void> {
  return chrome.storage.local.set({ [PICK_SCREENSHOT]: enabled });
}
