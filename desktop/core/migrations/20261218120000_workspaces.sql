-- Workspaces: sets of projects and repositories, such as Work and
-- Personal, that the app shows one at a time. Every repository is in
-- exactly one workspace, and a project and its repositories are in the
-- same one. There is always at least one workspace, and exactly one is the
-- default, which takes the repositories the core sees for the first time.
CREATE TABLE workspaces (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  -- its avatar, as a project's: a colour of the app's palette by name, and
  -- an emoji or up to three letters in place of the name's first letter
  color      TEXT,
  emoji      TEXT,
  -- where it comes in the app's list, and so its shortcut
  position   INTEGER NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  -- whether its notifications reach the person while another workspace is
  -- selected: 'all' or 'none'
  notify     TEXT NOT NULL DEFAULT 'all' CHECK (notify IN ('all', 'none')),
  created_at TEXT NOT NULL
);
-- two workspaces cannot share a name, whatever its case
CREATE UNIQUE INDEX workspaces_name ON workspaces(name COLLATE NOCASE);
CREATE UNIQUE INDEX workspaces_default ON workspaces(is_default) WHERE is_default = 1;

-- The core sets both columns on every insert: ADD COLUMN cannot declare
-- them NOT NULL without a constant default.
ALTER TABLE repos ADD COLUMN workspace_id TEXT REFERENCES workspaces(id);
ALTER TABLE projects ADD COLUMN workspace_id TEXT REFERENCES workspaces(id);
CREATE INDEX repos_workspace ON repos(workspace_id);
CREATE INDEX projects_workspace ON projects(workspace_id);

-- The first workspace holds everything there is.
INSERT INTO workspaces (id, name, color, position, is_default, created_at)
VALUES ('w_personal', 'Personal', 'violet', 0, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
UPDATE repos SET workspace_id = 'w_personal';
UPDATE projects SET workspace_id = 'w_personal';
