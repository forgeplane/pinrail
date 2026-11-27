import { describe, expect, it } from "vitest";
import { parsePort, probe } from "../src/shared/app";

describe("parsePort", () => {
  it("takes a port with spaces around it", () => {
    expect(parsePort(" 4747 ")).toBe(4747);
  });

  it("refuses text, zero, fractions and ports past 65535", () => {
    for (const text of ["", "abc", "0", "47.5", "65536"]) expect(parsePort(text)).toBeUndefined();
  });
});

describe("probe", () => {
  const answering = (status: number, body: unknown): typeof fetch =>
    (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

  it("gives the app's version", async () => {
    const result = await probe(4747, answering(200, { version: "0.6.0", port: 4747 }));
    expect(result).toEqual({ ok: true, url: "http://127.0.0.1:4747", info: { version: "0.6.0", port: 4747 } });
  });

  it("says when something else answers on the port", async () => {
    const result = await probe(4747, answering(200, { hello: "world" }));
    expect(result).toMatchObject({ ok: false, error: "The answer is not Pinrail's." });
  });

  it("says when the app answers with an error", async () => {
    const result = await probe(4747, answering(503, {}));
    expect(result).toMatchObject({ ok: false, error: "The app answered with HTTP 503." });
  });

  it("says when nothing answers", async () => {
    const refusing = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    expect(await probe(9, refusing)).toMatchObject({ ok: false, error: "Pinrail is not running on port 9." });
  });
});
