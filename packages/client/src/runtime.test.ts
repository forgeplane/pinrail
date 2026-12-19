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
