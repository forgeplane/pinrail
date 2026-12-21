import { afterEach, expect, test, vi } from "vitest";
import { setServerSource } from "./client";
import { runtime } from "./runtime";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("the agents' limits, which only the person reads, are asked for with the person token", async () => {
  setServerSource(() => Promise.resolve({ url: "http://core", token: "secret" }));
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(`{"agents":[]}`));
  vi.stubGlobal("fetch", fetch);
  await runtime.usage(true);
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("http://core/api/v1/agents/usage?fresh=true");
  expect(init.headers).toMatchObject({ authorization: "Bearer secret" });
});

/** What `call` sent: its method, path, body and whether it carried the
 *  person token. */
async function sent(call: () => Promise<unknown>, answer = "{}") {
  setServerSource(() => Promise.resolve({ url: "http://core", token: "secret" }));
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(answer));
  vi.stubGlobal("fetch", fetch);
  await call();
  const [url, init] = fetch.mock.calls[0];
  const headers = (init.headers ?? {}) as Record<string, string>;
  return {
    method: init.method,
    path: url.replace("http://core", ""),
    body: init.body === undefined ? undefined : JSON.parse(init.body as string),
    person: headers.authorization === "Bearer secret",
  };
}

test("the hosts' requests go to their routes, with the person token where only the person reads", async () => {
  const cases: [() => Promise<unknown>, { method: string; path: string; body?: unknown; person: boolean }][] = [
    [() => runtime.hosts(), { method: "GET", path: "/api/v1/hosts", person: true }],
    [
      () => runtime.addHost("p@box", "box"),
      { method: "POST", path: "/api/v1/hosts", body: { target: "p@box", name: "box" }, person: true },
    ],
    [
      () => runtime.startHostPairing("pinrail://pair?x", "pi"),
      { method: "POST", path: "/api/v1/hosts/pairings", body: { link: "pinrail://pair?x", name: "pi" }, person: true },
    ],
    [() => runtime.hostPairing("p/1"), { method: "GET", path: "/api/v1/hosts/pairings/p%2F1?wait=true", person: true }],
    [() => runtime.cancelHostPairing("p1"), { method: "DELETE", path: "/api/v1/hosts/pairings/p1", person: true }],
    [() => runtime.pairHostAgain("h1"), { method: "POST", path: "/api/v1/hosts/h1/pair-again", person: true }],
    [() => runtime.reconnectHost("h1"), { method: "POST", path: "/api/v1/hosts/h1/reconnect", person: true }],
    [() => runtime.takeOverHost("h1"), { method: "POST", path: "/api/v1/hosts/h1/take-over", person: true }],
    [() => runtime.hostDirect("h1"), { method: "GET", path: "/api/v1/hosts/h1/direct", person: true }],
    [
      () => runtime.setHostDirect("h1", ["100.64.0.1"], 4762),
      { method: "PUT", path: "/api/v1/hosts/h1/direct", body: { addresses: ["100.64.0.1"], port: 4762 }, person: true },
    ],
    [() => runtime.stopHostDirect("h1"), { method: "DELETE", path: "/api/v1/hosts/h1/direct", person: true }],
    [
      () => runtime.removeHostDevice("h1", "ab/cd"),
      { method: "DELETE", path: "/api/v1/hosts/h1/devices/ab%2Fcd", person: true },
    ],
    [
      () => runtime.hostFolders("h1", "/home/p"),
      { method: "GET", path: "/api/v1/hosts/h1/folders?path=%2Fhome%2Fp", person: true },
    ],
  ];
  for (const [call, expected] of cases) {
    expect(await sent(call), expected.path).toEqual({ body: undefined, ...expected });
  }
});

test("the lists of hosts and devices are read out of their answers", async () => {
  setServerSource(() => Promise.resolve({ url: "http://core", token: "secret" }));
  vi.stubGlobal("fetch", async () => new Response(`{"hosts":[{"id":"local"}]}`));
  expect(await runtime.hosts()).toEqual([{ id: "local" }]);
  vi.stubGlobal("fetch", async () => new Response(`{"devices":[{"key":"ab"}]}`));
  expect(await runtime.hostDevices("h1")).toEqual([{ key: "ab" }]);
  // a removal that the server took gives nothing back
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
  expect(await runtime.removeHost("h1")).toBeUndefined();
});
