-- The repository each checkout on this computer names, by the checkout's
-- top folder, as it was last read: a different name since then means that
-- the repository got a remote, or that its remote changed.
CREATE TABLE checkouts (
  top  TEXT PRIMARY KEY,
  repo TEXT NOT NULL
);

-- The repositories whose checkout has another name now, while work items or
-- reviews are still under the old one: the app offers to move them.
CREATE TABLE repo_renames (
  from_repo INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  to_repo   INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  folder    TEXT NOT NULL,
  at        TEXT NOT NULL,
  -- when the person chose to keep the two apart
  kept_at   TEXT,
  PRIMARY KEY (from_repo, to_repo)
);
