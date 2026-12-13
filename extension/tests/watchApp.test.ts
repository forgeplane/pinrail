import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Probe } from "../src/shared/app";
import { WATCH_EVERY, watchApp } from "../src/shared/watchApp";

const up: Probe = { ok: true, url: "http://127.0.0.1:4747", info: { version: "0.9.0", port: 4747 } };
const down: Probe = { ok: false, url: "http://127.0.0.1:4747", error: "Pinrail is not running on port 4747." };

describe("watchApp", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A probe that answers from `answers` in turn, then keeps giving the last one. */
  const probing = (...answers: Probe[]) => vi.fn(async () => answers.shift() ?? up);

  it("says when the app stops answering", async () => {
    const changed = vi.fn();
    const probe = probing(up, down);
    watchApp({ up: true, port: async () => 4747, changed, probe });

    await vi.advanceTimersByTimeAsync(WATCH_EVERY);
    expect(changed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(WATCH_EVERY);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("says when the app answers again", async () => {
    const changed = vi.fn();
    watchApp({ up: false, port: async () => 4747, changed, probe: probing(down, up) });

    await vi.advanceTimersByTimeAsync(2 * WATCH_EVERY);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("says each change, and nothing while the app stays as it was", async () => {
    const changed = vi.fn();
    watchApp({ up: true, port: async () => 4747, changed, probe: probing(down, down, up, up) });

    await vi.advanceTimersByTimeAsync(4 * WATCH_EVERY);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("stops probing once stopped", async () => {
    const probe = probing(down);
    const stop = watchApp({ up: true, port: async () => 4747, changed: vi.fn(), probe });
    stop();
    await vi.advanceTimersByTimeAsync(5 * WATCH_EVERY);
    expect(probe).not.toHaveBeenCalled();
  });
});
