-- When the server stopped listing this computer among its paired devices,
-- as when another computer removed it. Pinrail does not connect to it
-- directly until the person pairs it again.
ALTER TABLE hosts ADD COLUMN unpaired_at TEXT;
