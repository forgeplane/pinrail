-- The icon the person chose for a host, or null for the one of its system.
ALTER TABLE hosts ADD COLUMN icon TEXT;
-- The system a server runs, as Rust names it: linux, macos or windows. It
-- is kept so that the icon stays while the server is not connected.
ALTER TABLE hosts ADD COLUMN system TEXT;
