import type { AgentUsage, UsageLimit } from "@pinrail/client";
import { describe, expect, test } from "vitest";
import { labelOf, left, lowest, shown, until } from "./agentUsage";

const NOW = Date.parse("2026-12-19T10:00:00Z");
const limit = (used_percent: number, fields: Partial<UsageLimit> = {}): UsageLimit => ({
  id: "weekly",
  label: "Weekly",
  scope: null,
  window_minutes: 10080,
  used_percent,
  resets_at: "2026-12-20T10:00:00Z",
  ...fields,
});
const agent = (...limits: UsageLimit[]): AgentUsage => ({
  agent: "codex",
  name: "Codex",
  status: "ok",
  plan: null,
  checked_at: "2026-12-19T09:58:00Z",
  limits,
  message: null,
});

test("a limit reads 0% only when nothing is left", () => {
  expect([0, 54.4, 99.8, 100, 120].map((used) => left(limit(used)))).toEqual([100, 46, 1, 0, 0]);
});

describe("the lowest limit", () => {
  test("decides the level over every agent", () => {
    expect(lowest([], NOW)).toBe("ok");
    expect(lowest([agent(limit(10)), agent(limit(79))], NOW)).toBe("ok");
    expect(lowest([agent(limit(10)), agent(limit(80))], NOW)).toBe("low");
    expect(lowest([agent(limit(100)), agent(limit(80))], NOW)).toBe("out");
  });

  test("leaves out a limit that has started again since it was read", () => {
    expect(lowest([agent(limit(100, { resets_at: "2026-12-19T09:59:00Z" }))], NOW)).toBe("ok");
  });
});

test("limits of some models show once they are in use, or when there are no others", () => {
  const gemini = limit(0, { scope: "Gemini" });
  const other = limit(0, { scope: "Claude and GPT", resets_at: null });
  expect(shown([gemini, other])).toEqual([gemini]);
  expect(shown([other])).toEqual([other]);
  expect(labelOf(gemini)).toBe("Gemini, weekly");
});

test("the time until a reset is in its two largest units", () => {
  const at = (ms: number) => until(new Date(NOW + ms).toISOString(), NOW);
  const minute = 60_000;
  expect(at(48 * minute)).toBe("48m");
  expect(at(130 * minute)).toBe("2h 10m");
  expect(at(300 * minute)).toBe("5h");
  expect(at((4 * 1440 + 23 * 60 + 5) * minute)).toBe("4d 23h");
  expect(at(-minute)).toBe("");
  expect(until(null, NOW)).toBe("");
});
