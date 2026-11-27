-- The browser extensions the person paired with Pinrail. Each has a token
-- of its own, kept as its SHA-256 digest, and the scopes the person
-- granted it.
CREATE TABLE browser_extensions (
  id            TEXT PRIMARY KEY,
  -- what the extension and its browser call themselves, for the person
  name          TEXT NOT NULL,
  browser       TEXT NOT NULL,
  -- the origin the extension paired from, such as chrome-extension://<id>
  origin        TEXT NOT NULL,
  token_digest  TEXT NOT NULL UNIQUE,
  -- the scopes granted, as a JSON array of their names
  scopes        TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  last_used_at  TEXT,
  -- set when the person removes the extension: its token no longer works
  revoked_at    TEXT
);
-- the origins the API answers, which are those of the extensions not revoked
CREATE INDEX browser_extensions_origin ON browser_extensions(origin)
  WHERE revoked_at IS NULL;
