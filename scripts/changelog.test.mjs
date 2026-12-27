import assert from "node:assert/strict";
import test from "node:test";
import { dateRelease } from "./changelog.mjs";

test("a release gets its date in the changelog", () => {
  const text = "# Changelog\n\n## [0.2.0]\n\n- New.\n\n## [0.1.0] - 2026-10-07\n";
  assert.equal(
    dateRelease(text, "0.2.0", "2026-10-12"),
    "# Changelog\n\n## [0.2.0] - 2026-10-12\n\n- New.\n\n## [0.1.0] - 2026-10-07\n",
  );
});

test("a release that has a date keeps it", () => {
  const text = "## [0.1.0] - 2026-10-07\n";
  assert.equal(dateRelease(text, "0.1.0", "2026-10-12"), text);
});
