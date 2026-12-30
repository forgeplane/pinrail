-- The folder of each chat on another host. It is deleted there, and its row
-- here, once the chat's session is gone and the host is connected.
CREATE TABLE chat_folders (
  session TEXT PRIMARY KEY,
  host_id TEXT NOT NULL REFERENCES hosts (id) ON DELETE CASCADE
);
