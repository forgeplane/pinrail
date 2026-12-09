import { describe, expect, it } from "vitest";
import {
  formatStorageResult,
  isSecretKey,
  isSecretValue,
  MAX_STORAGE_VALUE,
  parseDocumentCookies,
  parseKinds,
  REDACTED,
  STORAGE_KINDS,
} from "../src/shared/storage";

describe("parseKinds", () => {
  it("defaults to all four kinds when omitted or blank", () => {
    expect(parseKinds(undefined)).toEqual({ ok: true, kinds: [...STORAGE_KINDS] });
    expect(parseKinds(null)).toEqual({ ok: true, kinds: [...STORAGE_KINDS] });
    expect(parseKinds("")).toEqual({ ok: true, kinds: [...STORAGE_KINDS] });
  });

  it("splits comma-separated strings and arrays, normalizing case and duplicates", () => {
    expect(parseKinds("cookies, Local, cookies")).toEqual({ ok: true, kinds: ["cookies", "local"] });
    expect(parseKinds(["session,indexeddb", "LOCAL"])).toEqual({
      ok: true,
      kinds: ["session", "indexeddb", "local"],
    });
  });

  it("refuses unknown kinds with a helpful error", () => {
    expect(parseKinds("cookies,cache")).toEqual({
      ok: false,
      error: 'Unknown storage kind "cache": use cookies, local, session or indexeddb.',
    });
  });
});

describe("parseDocumentCookies", () => {
  it("parses empty, single and multiple cookies including values containing equals signs", () => {
    expect(parseDocumentCookies("")).toEqual([]);
    expect(parseDocumentCookies("   ")).toEqual([]);
    expect(parseDocumentCookies("theme=dark; token=abc=def==; bare")).toEqual([
      { name: "theme", value: "dark" },
      { name: "token", value: "abc=def==" },
      { name: "bare", value: "" },
    ]);
  });
});

describe("secret detection", () => {
  it("flags secret key names while leaving ordinary UI keys visible", () => {
    for (const key of [
      "auth_token",
      "csrfToken",
      "supabase.auth.token",
      "session_id",
      "sessionId",
      "apiKey",
      "api-key",
      "user_password",
      "xsrf",
      "refresh",
      "sid",
    ]) {
      expect(isSecretKey(key), key).toBe(true);
    }
    for (const key of ["theme", "sidebar_open", "last_visited_page", "cart_count", "currency", "author_name"]) {
      expect(isSecretKey(key), key).toBe(false);
    }
  });

  it("flags bearer tokens, JWTs and JSON blobs containing secret fields", () => {
    expect(isSecretValue("Bearer eyJhbGciOiJIUzI1NiJ9.abc")).toBe(true);
    expect(isSecretValue("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6y")).toBe(true);
    expect(isSecretValue('{"user":"alex","access_token":"tok_123"}')).toBe(true);
    expect(isSecretValue('{"theme":"dark","collapsed":false}')).toBe(false);
    expect(isSecretValue("dark")).toBe(false);
  });
});

describe("formatStorageResult", () => {
  const sample = {
    origin: "http://localhost:5173",
    cookies: [
      { name: "theme", value: "dark", domain: "localhost", path: "/", http_only: false, secure: false },
      {
        name: "sid",
        value: "secret-cookie",
        domain: "localhost",
        path: "/",
        http_only: true,
        secure: true,
        same_site: "Lax",
      },
    ],
    local: [
      { key: "theme", value: "dark" },
      { key: "auth_token", value: "tok_abc" },
      { key: "profile", value: '{"name":"Sam","access_token":"hidden"}' },
    ],
    session: [{ key: "step", value: "2" }],
    indexeddb: [
      {
        name: "shop-db",
        version: 3,
        stores: [
          { name: "products", count: 12 },
          { name: "cart", count: 2 },
        ],
      },
    ],
  };

  it("redacts all cookies and secret storage entries when redact is true", () => {
    const result = formatStorageResult(sample, {
      kinds: [...STORAGE_KINDS],
      redact: true,
      capture: "full",
      httpOnlyIncluded: true,
    });
    expect(result).toEqual({
      origin: "http://localhost:5173",
      capture: "full",
      redacted: true,
      http_only_included: true,
      cookies: {
        entries: [
          {
            name: "sid",
            domain: "localhost",
            path: "/",
            http_only: true,
            secure: true,
            same_site: "Lax",
            value: REDACTED,
            redacted: true,
          },
          {
            name: "theme",
            domain: "localhost",
            path: "/",
            http_only: false,
            secure: false,
            value: REDACTED,
            redacted: true,
          },
        ],
        total: 2,
        more: false,
      },
      local: {
        entries: [
          { key: "auth_token", value: REDACTED, redacted: true },
          { key: "profile", value: REDACTED, redacted: true },
          { key: "theme", value: "dark" },
        ],
        total: 3,
        more: false,
      },
      session: {
        entries: [{ key: "step", value: "2" }],
        total: 1,
        more: false,
      },
      indexeddb: {
        databases: [
          {
            name: "shop-db",
            version: 3,
            stores: [
              { name: "cart", count: 2 },
              { name: "products", count: 12 },
            ],
          },
        ],
        total: 1,
        more: false,
      },
    });
  });

  it("returns unredacted values and truncates long values when redact is false", () => {
    const huge = "x".repeat(MAX_STORAGE_VALUE + 50);
    const result = formatStorageResult(
      {
        origin: "http://localhost:5173",
        cookies: [{ name: "sid", value: "secret-cookie" }],
        local: [
          { key: "auth_token", value: "tok_abc" },
          { key: "draft", value: huge },
        ],
      },
      {
        kinds: ["cookies", "local"],
        redact: false,
        capture: "light",
        httpOnlyIncluded: false,
      },
    );
    expect(result.session).toBeUndefined();
    expect(result.indexeddb).toBeUndefined();
    expect(result.cookies).toEqual({
      entries: [{ name: "sid", value: "secret-cookie" }],
      total: 1,
      more: false,
    });
    expect(result.local).toEqual({
      entries: [
        { key: "auth_token", value: "tok_abc" },
        { key: "draft", value: "x".repeat(MAX_STORAGE_VALUE), cut: true, length: MAX_STORAGE_VALUE + 50 },
      ],
      total: 2,
      more: false,
    });
  });

  it("filters by grep, caps results by limit, and preserves section errors", () => {
    const result = formatStorageResult(
      {
        origin: "http://localhost:5173",
        cookies: [
          { name: "cart_id", value: "1" },
          { name: "cart_v2", value: "2" },
          { name: "other", value: "3" },
        ],
        localError: "Access is denied for this document.",
        indexeddb: [
          { name: "analytics", version: 1, stores: [{ name: "events", count: 5 }] },
          { name: "shop", version: 2, stores: [{ name: "cart", count: 1 }] },
        ],
      },
      {
        kinds: ["cookies", "local", "indexeddb"],
        grep: "CART",
        limit: 1,
        redact: true,
        capture: "light",
        httpOnlyIncluded: false,
      },
    );
    expect(result.cookies).toEqual({
      entries: [{ name: "cart_id", value: REDACTED, redacted: true }],
      total: 2,
      more: true,
    });
    expect(result.local).toEqual({ error: "Access is denied for this document." });
    expect(result.indexeddb).toEqual({
      databases: [{ name: "shop", version: 2, stores: [{ name: "cart", count: 1 }] }],
      total: 1,
      more: false,
    });
  });
});
