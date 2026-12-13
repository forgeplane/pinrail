import { beforeEach, describe, expect, it } from "vitest";
import {
  DISMISSED_WARNINGS,
  dismissProductionWarning,
  getPickScreenshot,
  PICK_SCREENSHOT,
  PRODUCTION_WARNING,
  savePickScreenshot,
  saveProductionWarning,
} from "../src/shared/preferences";

const store = new Map<string, unknown>();

beforeEach(() => {
  store.clear();
  Object.assign(globalThis, {
    chrome: {
      storage: {
        local: {
          get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
          set: async (entries: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(entries)) store.set(k, v);
          },
          remove: async (key: string) => void store.delete(key),
        },
      },
    },
  });
});

describe("pick screenshot preference", () => {
  it("defaults to true when unset and persists toggles", async () => {
    expect(await getPickScreenshot()).toBe(true);
    await savePickScreenshot(false);
    expect(store.get(PICK_SCREENSHOT)).toBe(false);
    expect(await getPickScreenshot()).toBe(false);
    await savePickScreenshot(true);
    expect(await getPickScreenshot()).toBe(true);
  });
});

describe("production site warnings", () => {
  it("remembers each dismissed site once", async () => {
    await dismissProductionWarning("https://shop.acme.com");
    await dismissProductionWarning("https://admin.acme.com");
    await dismissProductionWarning("https://shop.acme.com");
    expect(store.get(DISMISSED_WARNINGS)).toEqual(["https://shop.acme.com", "https://admin.acme.com"]);
  });

  it("shows the dismissed warnings again once the warnings are turned back on", async () => {
    await dismissProductionWarning("https://shop.acme.com");
    await saveProductionWarning(false);
    expect(store.get(PRODUCTION_WARNING)).toBe(false);
    expect(store.get(DISMISSED_WARNINGS)).toEqual(["https://shop.acme.com"]);
    await saveProductionWarning(true);
    expect(store.get(PRODUCTION_WARNING)).toBe(true);
    expect(store.has(DISMISSED_WARNINGS)).toBe(false);
  });
});
