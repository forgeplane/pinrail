-- The devices paired with each server, as its host last listed them, so
-- that Settings shows them while the server is not connected. A device the
-- person removed meanwhile is marked, and removed from the server at the
-- next connection.
CREATE TABLE host_devices (
  host_id   TEXT NOT NULL REFERENCES hosts (id) ON DELETE CASCADE,
  -- the device's public key, in hex
  key       TEXT NOT NULL,
  name      TEXT NOT NULL,
  paired_at TEXT NOT NULL,
  removing  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (host_id, key)
);
