import { describe, expect, test, vi } from "vitest";
import { ApiError, errorMessage, request, setServerSource, subscribe } from "./client";
import { runtime } from "./runtime";
import eventsSource from "../../../../crates/core/src/events.rs?raw";

/** Stands in for the browser's EventSource: records the listeners the client adds. */
class FakeSource {
  static last: FakeSource;
  static all: FakeSource[] = [];
  listeners = new Map<string, (event: MessageEvent) => void>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeSource.last = this;
    FakeSource.all.push(this);
  }
  addEventListener(kind: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(kind, listener);
  }
  close() {
    this.closed = true;
  }
}

/** Every kind of event the core publishes, read from its source. */
const coreKinds = () => Array.from(eventsSource.matchAll(/pub const \w+: &str = "(\w+)";/g), (m) => m[1]);

describe("subscribe", () => {
  test("hands on every kind of event the core publishes", async () => {
    vi.stubGlobal("EventSource", FakeSource);
    const seen: string[] = [];
    subscribe({ onNotice: (notice) => seen.push(notice.kind) });
    await vi.waitFor(() => expect(FakeSource.last).toBeDefined());
    const kinds = coreKinds();
    expect(kinds).toContain("created");
    for (const kind of kinds) {
      FakeSource.last.listeners.get(kind)?.({ data: JSON.stringify({ kind }) } as MessageEvent);
    }
    expect(seen).toEqual(kinds);
    vi.unstubAllGlobals();
  });

  test("a new connection catches up from the last event seen, and each event arrives once", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    // the client waits with window.setTimeout, which the fake timers drive
    vi.stubGlobal("window", globalThis);
    FakeSource.all = [];
    const seen: number[] = [];
    const stop = subscribe({ onNotice: (notice) => seen.push(notice.event_id) });
    await vi.waitFor(() => expect(FakeSource.all).toHaveLength(1));
    const send = (source: FakeSource, id: number) =>
      source.listeners.get("created")!({
        data: JSON.stringify({ kind: "created", event_id: id }),
        lastEventId: String(id),
      } as MessageEvent);
    const first = FakeSource.all[0];
    expect(first.url).toMatch(/\/api\/v1\/events$/);
    send(first, 6);
    send(first, 7);

    // the connection drops; the client tries again after a short wait
    first.onerror!();
    expect(first.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(FakeSource.all).toHaveLength(2);
    const second = FakeSource.all[1];
    expect(second.url).toMatch(/\/api\/v1\/events\?after=7$/);
    // the core replays what came after 7, then goes on
    send(second, 8);
    send(second, 9);
    expect(seen).toEqual([6, 7, 8, 9]);

    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});

describe("a stream that goes silent", () => {
  test("while the client waits to retry after an error, is not opened a second time", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    vi.stubGlobal("window", globalThis);
    FakeSource.all = [];
    const stop = subscribe({ onNotice: () => {} });
    await vi.waitFor(() => expect(FakeSource.all).toHaveLength(1));
    // an error just before the silence would have reopened the stream
    await vi.advanceTimersByTimeAsync(44_900);
    FakeSource.all[0].onerror!();
    await vi.advanceTimersByTimeAsync(1_000);
    // one connection is open, and every other one is closed
    expect(FakeSource.all.filter((s) => !s.closed)).toHaveLength(1);

    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("is opened again, from the last event seen, unless the core's heartbeat keeps coming", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    vi.stubGlobal("window", globalThis);
    FakeSource.all = [];
    const stop = subscribe({ onNotice: () => {} });
    await vi.waitFor(() => expect(FakeSource.all).toHaveLength(1));
    const first = FakeSource.all[0];
    first.onopen!();
    first.listeners.get("created")!({
      data: JSON.stringify({ kind: "created", event_id: 7 }),
      lastEventId: "7",
    } as MessageEvent);

    // the heartbeat keeps it open
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      first.listeners.get("ping")!({ data: "1" } as MessageEvent);
    }
    expect(first.closed).toBe(false);
    expect(FakeSource.all).toHaveLength(1);

    // nothing for long enough: closed, and opened again from 7
    await vi.advanceTimersByTimeAsync(46_000);
    expect(first.closed).toBe(true);
    expect(FakeSource.all).toHaveLength(2);
    expect(FakeSource.all[1].url).toMatch(/\/api\/v1\/events\?after=7$/);

    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});

describe("errorMessage", () => {
  test("is what the core said, its first violation's when it refused a field", () => {
    expect(errorMessage(new ApiError(409, { error: "conflict", message: "PIN-1 is on hold" }))).toBe(
      "PIN-1 is on hold",
    );
    const refused = new ApiError(422, {
      error: "invalid",
      message: "validation failed",
      violations: [{ path: "/title", message: "is empty" }],
    });
    expect(errorMessage(refused)).toBe("is empty");
  });
  test("is the fallback for anything else", () => {
    expect(errorMessage(new TypeError("Failed to fetch"))).toBe("Pinrail could not be reached.");
    expect(errorMessage(null, "The item was not saved.")).toBe("The item was not saved.");
  });
});

describe("setServerSource", () => {
  test("sends requests to the server and with the token that the page gives", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response("{}", { status: 200 });
    });
    setServerSource(async () => ({ url: "http://127.0.0.1:5000", token: "first" }));
    await request("POST", "/api/v1/things", {});
    // a new source replaces the server read before
    setServerSource(async () => ({ url: "http://127.0.0.1:6000", token: "second" }));
    await request("POST", "/api/v1/things", {});
    expect(calls.map((c) => [c.url, (c.init.headers as Record<string, string>).authorization])).toEqual([
      ["http://127.0.0.1:5000/api/v1/things", "Bearer first"],
      ["http://127.0.0.1:6000/api/v1/things", "Bearer second"],
    ]);
    vi.unstubAllGlobals();
  });
});

describe("runtime", () => {
  test("reads the hosts with the person token, as only the person may", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{"hosts":[]}', { status: 200 });
    });
    setServerSource(async () => ({ url: "http://127.0.0.1:5000", token: "person" }));
    await runtime.host();
    await runtime.hosts();
    await runtime.sshConfigHosts();
    expect(calls.map((c) => [c.url, (c.init.headers as Record<string, string>).authorization])).toEqual([
      ["http://127.0.0.1:5000/api/v1/hosts/local", "Bearer person"],
      ["http://127.0.0.1:5000/api/v1/hosts", "Bearer person"],
      ["http://127.0.0.1:5000/api/v1/hosts/ssh-config", "Bearer person"],
    ]);
    vi.unstubAllGlobals();
  });
});
