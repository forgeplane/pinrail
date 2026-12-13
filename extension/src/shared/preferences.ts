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

/** Whether the panel warns that an agent's actions on a production site change real data. */
export const PRODUCTION_WARNING = "productionWarning";

/** The sites whose production warning the person dismissed. */
export const DISMISSED_WARNINGS = "dismissedProductionWarnings";

/**
 * Persists whether the panel warns about production sites. Turning the
 * warnings on again shows the ones the person dismissed, too.
 */
export async function saveProductionWarning(enabled: boolean): Promise<void> {
  await chrome.storage.local.set({ [PRODUCTION_WARNING]: enabled });
  if (enabled) await chrome.storage.local.remove(DISMISSED_WARNINGS);
}

/** Hides the production warning of `origin` from now on. */
export async function dismissProductionWarning(origin: string): Promise<void> {
  const stored = await chrome.storage.local.get(DISMISSED_WARNINGS);
  const dismissed = (stored[DISMISSED_WARNINGS] as string[] | undefined) ?? [];
  if (!dismissed.includes(origin)) await chrome.storage.local.set({ [DISMISSED_WARNINGS]: [...dismissed, origin] });
}
