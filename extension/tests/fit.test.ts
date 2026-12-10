import { describe, expect, it } from "vitest";

import { fit, MAX_SAVED, MAX_SHOWN } from "../src/worker/fit";

describe("fit", () => {
  it("cuts a printed text at 64 KB", () => {
    expect(fit("a".repeat(MAX_SHOWN + 10), false)).toHaveLength(MAX_SHOWN);
  });

  it("keeps a saved text whole when it fits one message of the link", () => {
    const html = "<p>Ünïcode</p>".repeat(100_000);
    expect(fit(html, true)).toBe(html);
  });

  it("cuts a saved text so that its JSON fits one message of the link", () => {
    // quotes double in JSON, and each "ü" is two bytes
    const html = '<p class="ü">'.repeat(600_000);
    const kept = fit(html, true);
    expect(kept.length).toBeLessThan(html.length);
    expect(html.startsWith(kept)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(kept)).length).toBeLessThanOrEqual(MAX_SAVED);
  });
});
