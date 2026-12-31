//! Repositories: a row for each name an origin, a session or a project gave,
//! such as acme/api. Reviews and sessions refer to their repository's row,
//! so deleting the row deletes them, and the row holds the repository's
//! project.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, params};

/// The id of the repository named `name`, or of the one it was merged into,
/// adding its row, in the default workspace, if it has none;
/// `None` for no name or an empty one. Two requests naming a new
/// repository at once share one row.
pub(super) fn ensure(
    conn: &Connection,
    name: Option<&str>,
    at: DateTime<Utc>,
) -> rusqlite::Result<Option<i64>> {
    let Some(name) = name.filter(|n| !n.is_empty()) else {
        return Ok(None);
    };
    conn.execute(
        &format!(
            "INSERT INTO repos (name, created_at, workspace_id) VALUES (?1, ?2, {})
             ON CONFLICT (name) DO NOTHING",
            super::workspaces::DEFAULT
        ),
        params![name, crate::reviews::iso(at)],
    )?;
    conn.query_row(&format!("SELECT {}", id_named(1)), params![name], |row| {
        row.get(0)
    })
    .map(Some)
}

/// The newest repository's id, and the repositories added after a given
/// one, by name, with their workspace.
pub type AddedRepos = (i64, Vec<(String, Option<String>)>);

impl super::Db {
    /// The newest repository's id, or `after` when there is none newer, and
    /// the repositories added after `after`, by name, with their workspace.
    pub fn repos_after(&self, after: i64) -> rusqlite::Result<AddedRepos> {
        let conn = self.read();
        let newest: i64 =
            conn.query_row("SELECT COALESCE(MAX(id), 0) FROM repos", [], |r| r.get(0))?;
        if newest <= after {
            return Ok((newest.min(after), Vec::new()));
        }
        let mut stmt =
            conn.prepare("SELECT name, workspace_id FROM repos WHERE id > ?1 ORDER BY id")?;
        let added = stmt
            .query_map([after], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((newest, added))
    }
}

/// The SQL for the name of the repository whose id is the column `id`.
pub(super) fn name_of(id: &str) -> String {
    format!("(SELECT name FROM repos WHERE id = {id})")
}

/// The SQL for the id of the repository named by the parameter `?n`, or of
/// the one it was merged into.
pub(super) fn id_named(n: usize) -> String {
    format!("(SELECT COALESCE(merged_into, id) FROM repos WHERE name = ?{n})")
}

/// The SQL that keeps rows whose repository id, the column `id`, is the
/// repository named by the parameter `?n`, or the one it was merged into.
pub(super) fn named(id: &str, n: usize) -> String {
    format!("{id} = {}", id_named(n))
}
