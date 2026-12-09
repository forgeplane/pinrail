import { beforeEach, describe, expect, it } from "vitest";
import { getPickScreenshot, PICK_SCREENSHOT, savePickScreenshot } from "../src/shared/preferences";

describe("pick screenshot preference", () => {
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
          },
        },
      },
    });
  });

  it("defaults to true when unset and persists toggles", async () => {
    expect(await getPickScreenshot()).toBe(true);
    await savePickScreenshot(false);
    expect(store.get(PICK_SCREENSHOT)).toBe(false);
    expect(await getPickScreenshot()).toBe(false);
    await savePickScreenshot(true);
    expect(await getPickScreenshot()).toBe(true);
  });
});
