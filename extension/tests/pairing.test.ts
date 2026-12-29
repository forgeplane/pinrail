import { describe, expect, it } from "vitest";
import { browserName, sha256, startPairing, waitForPairing } from "../src/shared/pairing";

const nav = (brands: string[], platform: string) =>
  ({ userAgentData: { brands: brands.map((brand) => ({ brand })), platform }, platform }) as unknown as Navigator;

describe("browserName", () => {
  it("names the browser and the system", () => {
    expect(browserName(nav(["Chromium", "Google Chrome"], "macOS"))).toBe("Chrome on macOS");
    expect(browserName(nav(["Chromium", "Microsoft Edge"], "Windows"))).toBe("Edge on Windows");
    expect(browserName(nav(["Chromium", "Brave"], "Linux"))).toBe("Brave on Linux");
    // Firefox lists no brands
    const userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0";
    expect(browserName({ userAgent, platform: "MacIntel" } as Navigator)).toBe("Firefox on macOS");
  });
});

describe("pairing", () => {
  it("asks with the digest of a secret it keeps", async () => {
    let sent: { url: string; body: { secret_digest: string; scopes: string[] } } | undefined;
    const fetcher = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(init.body as string) };
      return new Response(JSON.stringify({ id: "pair_1", code: "K7Q2MD", expires_at: "later" }), { status: 201 });
    }) as typeof fetch;
    const pairing = await startPairing(4747, fetcher);
    expect(sent?.url).toBe("http://127.0.0.1:4747/api/v1/browser/pairings");
    expect(sent?.body.secret_digest).toBe(await sha256(pairing.secret));
    expect(sent?.body.scopes).toContain("terminals:attach");
    expect(pairing).toMatchObject({ id: "pair_1", code: "K7Q2MD" });
  });

  it("gives the app's reason when it refuses", async () => {
    const fetcher = (async () =>
      new Response(JSON.stringify({ message: "Other pairings are waiting." }), { status: 429 })) as typeof fetch;
    await expect(startPairing(4747, fetcher)).rejects.toThrow("Other pairings are waiting.");
  });

  it("waits through timeouts until the person approves", async () => {
    const answers = [
      new Response(null, { status: 204 }),
      new Response(JSON.stringify({ state: "approved", token: "pr_tok" }), { status: 200 }),
    ];
    const seen: string[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      seen.push((init.headers as Record<string, string>).authorization);
      return answers.shift()!;
    }) as typeof fetch;
    const pairing = { id: "pair_1", code: "", expiresAt: "", secret: "s3cret" };
    expect(await waitForPairing(4747, pairing, undefined, fetcher)).toEqual({ state: "approved", token: "pr_tok" });
    expect(seen).toEqual(["Bearer s3cret", "Bearer s3cret"]);
  });

  it("says when the pairing expired", async () => {
    const fetcher = (async () => new Response(null, { status: 404 })) as typeof fetch;
    const pairing = { id: "pair_1", code: "", expiresAt: "", secret: "s" };
    expect(await waitForPairing(4747, pairing, undefined, fetcher)).toEqual({ state: "expired" });
  });
});
