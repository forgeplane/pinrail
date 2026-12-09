// Reading a shared tab's storage: cookies, localStorage, sessionStorage and
// IndexedDB stores. Pure parsing, filtering, truncation and redaction live
// here so they can be tested without Chrome.

export const STORAGE_KINDS = ["cookies", "local", "session", "indexeddb"] as const;
export type StorageKind = (typeof STORAGE_KINDS)[number];

/** What a hidden value reads, matching network header redaction. */
export const REDACTED = "[redacted]";
export const DEFAULT_STORAGE_LIMIT = 100;
export const MAX_STORAGE_LIMIT = 500;
/** The most characters kept of one unredacted storage value. */
export const MAX_STORAGE_VALUE = 4_096;

export type RawCookie = {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  http_only?: boolean;
  secure?: boolean;
  same_site?: string;
  expires?: number;
};

export type RawEntry = { key: string; value: string };

export type RawDatabase = {
  name: string;
  version?: number;
  stores: { name: string; count?: number }[];
};

export type RawPageStorage = {
  origin: string;
  cookies?: RawCookie[];
  cookiesError?: string;
  local?: RawEntry[];
  localError?: string;
  session?: RawEntry[];
  sessionError?: string;
  indexeddb?: RawDatabase[];
  indexeddbError?: string;
};

/** Validates requested storage kinds, defaulting to all four when omitted. */
export function parseKinds(raw: unknown): { ok: true; kinds: StorageKind[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, kinds: [...STORAGE_KINDS] };
  const items = (Array.isArray(raw) ? raw : [raw])
    .flatMap((v) => String(v).split(","))
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  if (items.length === 0) return { ok: true, kinds: [...STORAGE_KINDS] };
  const kinds: StorageKind[] = [];
  for (const item of items) {
    if (!(STORAGE_KINDS as readonly string[]).includes(item)) {
      return {
        ok: false,
        error: `Unknown storage kind ${JSON.stringify(item)}: use cookies, local, session or indexeddb.`,
      };
    }
    const kind = item as StorageKind;
    if (!kinds.includes(kind)) kinds.push(kind);
  }
  return { ok: true, kinds };
}

/** Parses `document.cookie` into `{ name, value }` entries without decoding. */
export function parseDocumentCookies(raw: string): RawCookie[] {
  if (!raw.trim()) return [];
  const cookies: RawCookie[] = [];
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) {
      cookies.push({ name: trimmed, value: "" });
    } else {
      const name = trimmed.slice(0, eq).trim();
      if (!name) continue;
      cookies.push({ name, value: trimmed.slice(eq + 1) });
    }
  }
  return cookies;
}

const SECRET_TOKENS = new Set([
  "token",
  "tokens",
  "auth",
  "secret",
  "secrets",
  "password",
  "passwd",
  "pwd",
  "passphrase",
  "cookie",
  "cookies",
  "session",
  "jwt",
  "bearer",
  "apikey",
  "credential",
  "credentials",
  "csrf",
  "xsrf",
  "oauth",
  "refresh",
  "sid",
]);

const SECRET_PAIRS: readonly [string, string][] = [
  ["api", "key"],
  ["access", "key"],
  ["private", "key"],
  ["client", "secret"],
  ["id", "token"],
  ["access", "token"],
  ["refresh", "token"],
];

/** Whether a storage key name looks like it holds credentials or session tokens. */
export function isSecretKey(key: string): boolean {
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (tokens.some((token) => SECRET_TOKENS.has(token))) return true;
  for (let i = 0; i < tokens.length - 1; i++) {
    if (SECRET_PAIRS.some(([a, b]) => tokens[i] === a && tokens[i + 1] === b)) return true;
  }
  return false;
}

const BEARER_VALUE = /^Bearer\s+\S+/i;
const JWT_VALUE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/;
const JSON_SECRET_FIELD =
  /"(?:access_token|refresh_token|id_token|api_key|apikey|password|secret|authorization|session_token)"\s*:\s*"[^"]+"/i;

/** Whether a storage value looks like a bearer token, JWT or JSON holding secret fields. */
export function isSecretValue(value: string): boolean {
  return BEARER_VALUE.test(value) || JWT_VALUE.test(value) || JSON_SECRET_FIELD.test(value);
}

function cutValue(value: string): { value: string; cut?: true; length?: number } {
  if (value.length <= MAX_STORAGE_VALUE) return { value };
  return { value: value.slice(0, MAX_STORAGE_VALUE), cut: true, length: value.length };
}

function clampLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_STORAGE_LIMIT;
  return Math.min(Math.floor(n), MAX_STORAGE_LIMIT);
}

/** Filters, sorts, truncates and redacts raw page storage into the command's JSON answer. */
export function formatStorageResult(
  raw: RawPageStorage,
  options: {
    kinds: StorageKind[];
    grep?: string;
    limit?: unknown;
    redact: boolean;
    capture: "light" | "full";
    httpOnlyIncluded: boolean;
  },
): Record<string, unknown> {
  const limit = clampLimit(options.limit);
  const needle = options.grep?.trim().toLowerCase() || "";
  const matches = (text: string) => !needle || text.toLowerCase().includes(needle);

  const out: Record<string, unknown> = {
    origin: raw.origin,
    capture: options.capture,
    redacted: options.redact,
    http_only_included: options.httpOnlyIncluded,
  };

  if (options.kinds.includes("cookies")) {
    if (raw.cookiesError) {
      out.cookies = { error: raw.cookiesError };
    } else {
      const sorted = [...(raw.cookies ?? [])]
        .filter((c) => matches(c.name))
        .sort((a, b) => a.name.localeCompare(b.name));
      const entries = sorted.slice(0, limit).map((c) => {
        const meta: Record<string, unknown> = {
          name: c.name,
          ...(c.domain !== undefined ? { domain: c.domain } : {}),
          ...(c.path !== undefined ? { path: c.path } : {}),
          ...(c.http_only !== undefined ? { http_only: c.http_only } : {}),
          ...(c.secure !== undefined ? { secure: c.secure } : {}),
          ...(c.same_site ? { same_site: c.same_site } : {}),
          ...(c.expires !== undefined && c.expires > 0 ? { expires: c.expires } : {}),
        };
        if (options.redact) return { ...meta, value: REDACTED, redacted: true };
        return { ...meta, ...cutValue(c.value) };
      });
      out.cookies = { entries, total: sorted.length, more: sorted.length > limit };
    }
  }

  for (const kind of ["local", "session"] as const) {
    if (!options.kinds.includes(kind)) continue;
    const error = kind === "local" ? raw.localError : raw.sessionError;
    if (error) {
      out[kind] = { error };
      continue;
    }
    const list = kind === "local" ? (raw.local ?? []) : (raw.session ?? []);
    const sorted = [...list].filter((e) => matches(e.key)).sort((a, b) => a.key.localeCompare(b.key));
    const entries = sorted.slice(0, limit).map((e) => {
      if (options.redact && (isSecretKey(e.key) || isSecretValue(e.value))) {
        return { key: e.key, value: REDACTED, redacted: true };
      }
      return { key: e.key, ...cutValue(e.value) };
    });
    out[kind] = { entries, total: sorted.length, more: sorted.length > limit };
  }

  if (options.kinds.includes("indexeddb")) {
    if (raw.indexeddbError) {
      out.indexeddb = { error: raw.indexeddbError };
    } else {
      const sorted = [...(raw.indexeddb ?? [])]
        .filter((db) => matches(db.name) || db.stores.some((s) => matches(s.name)))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((db) => ({
          name: db.name,
          ...(db.version !== undefined ? { version: db.version } : {}),
          stores: [...db.stores].sort((a, b) => a.name.localeCompare(b.name)),
        }));
      out.indexeddb = {
        databases: sorted.slice(0, limit),
        total: sorted.length,
        more: sorted.length > limit,
      };
    }
  }

  return out;
}
