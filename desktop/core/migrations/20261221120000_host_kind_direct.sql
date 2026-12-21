PRAGMA foreign_keys = OFF;

-- A server paired with a code, which Pinrail reaches only by direct
-- connection, has the kind `direct`. SQLite cannot change a CHECK, so the
-- table is made again with every row kept.
CREATE TABLE hosts_new (
  id              TEXT PRIMARY KEY,      -- 'local', or 'h_<ulid>'
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('local', 'ssh', 'direct', 'relay')),
  -- the SSH destination, with kind ssh
  target          TEXT,
  -- the host's public key, in hex, once this computer is paired with it
  public_key      TEXT,
  created_at      TEXT NOT NULL,
  last_seen_at    TEXT,
  boot_id         TEXT,
  restart_seen_at TEXT,
  removed_at      TEXT,
  -- the addresses and the port the server takes direct connections on
  direct          TEXT
);
INSERT INTO hosts_new (id, name, kind, target, public_key, created_at, last_seen_at,
                       boot_id, restart_seen_at, removed_at, direct)
  SELECT id, name, kind, target, public_key, created_at, last_seen_at,
         boot_id, restart_seen_at, removed_at, direct
  FROM hosts;
DROP TABLE hosts;
ALTER TABLE hosts_new RENAME TO hosts;
