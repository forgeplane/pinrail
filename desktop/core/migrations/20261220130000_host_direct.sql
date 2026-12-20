-- The addresses and the port a server takes direct connections on, as
-- JSON, once the person turns direct connections on for it.
ALTER TABLE hosts ADD COLUMN direct TEXT;
