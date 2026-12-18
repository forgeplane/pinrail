//! Workspaces: sets of projects and repositories, such as Work and Personal,
//! that the app shows one at a time. Every repository is in exactly one
//! workspace, and a project and its repositories are in the same one: each
//! change here keeps it so. There is always at least one workspace, and
//! exactly one is the default, which takes the repositories the core sees
//! for the first time.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde_json::{Value, json};

use super::Db;
use super::events::insert_event;

/// The SQL for the id of the default workspace.
pub(super) const DEFAULT: &str = "(SELECT id FROM workspaces WHERE is_default = 1)";

/// A workspace, with how many projects and repositories it holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceRow {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    pub emoji: Option<String>,
    pub default: bool,
    /// `all` or `none`: whether its notifications reach the person while
    /// another workspace is selected
    pub notify: String,
    pub projects: usize,
    /// its repositories that the projects listing shows
    pub repos: usize,
}

impl WorkspaceRow {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "color": self.color,
            "emoji": self.emoji,
            "default": self.default,
            "notify": self.notify,
            "projects": self.projects,
            "repos": self.repos,
        })
    }
}

/// A change to a workspace: `None` leaves a field as it is, and
/// `Some(None)` removes the colour or the emoji. `default` makes it the
/// default; a workspace stops being the default only when another becomes
/// it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorkspaceChange {
    pub name: Option<String>,
    pub color: Option<Option<String>>,
    pub emoji: Option<Option<String>>,
    pub notify: Option<String>,
    pub default: bool,
}

/// Why a change to the workspaces was not made.
#[derive(Debug, PartialEq, Eq)]
pub enum WorkspaceRefused {
    /// another workspace has this name, whatever its case
    NameTaken,
    /// no workspace has this id
    NoWorkspace,
    /// no project has this id
    NoProject,
    /// the last workspace cannot be deleted
    Last,
    /// a deleted workspace's work must go to another workspace
    MoveToItself,
    /// an order must name every workspace once
    NotEveryWorkspace,
}

/// The SQL that keeps rows whose repository id, the column `repo_id`, is a
/// repository of the workspace given as the parameter `?n`, or that name no
/// repository: those are in every workspace.
pub(super) fn in_workspace(repo_id: &str, n: usize) -> String {
    format!(
        "({repo_id} IS NULL OR {repo_id} IN (SELECT g.id FROM repos g WHERE g.workspace_id = ?{n}))"
    )
}

/// SQL that keeps the rows whose repository the person hears about while
/// the workspace named by the `n`th argument is selected: its own, those of
/// the workspaces that notify, and the rows with no repository.
pub(super) fn heard_in(repo_id: &str, n: usize) -> String {
    format!(
        "({repo_id} IS NULL OR {repo_id} IN (SELECT g.id FROM repos g JOIN workspaces w
           ON w.id = g.workspace_id WHERE g.workspace_id = ?{n} OR w.notify = 'all'))"
    )
}

/// Records that the workspaces changed. The app reads them with the
/// projects, so this is a change to the projects for the live updates.
fn changed(conn: &Connection) -> rusqlite::Result<i64> {
    insert_event(
        conn,
        None,
        crate::events::PROJECTS_CHANGED,
        None,
        &json!({}),
    )
}

fn exists(conn: &Connection, table: &str, id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        &format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE id = ?1)"),
        params![id],
        |row| row.get(0),
    )
}

fn is_unique_violation(error: &rusqlite::Error) -> bool {
    matches!(error, rusqlite::Error::SqliteFailure(e, _)
        if e.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE)
}

impl Db {
    /// The workspace a repository, by its name, is in, and its `notify`.
    pub fn workspace_of_repo(&self, repo: &str) -> rusqlite::Result<Option<(String, String)>> {
        self.read()
            .query_row(
                "SELECT w.id, w.notify FROM repos g JOIN workspaces w ON w.id = g.workspace_id
                  WHERE g.name = ?1",
                [repo],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
    }

    /// Every workspace, in the person's order.
    pub fn workspaces(&self) -> rusqlite::Result<Vec<WorkspaceRow>> {
        let conn = self.read();
        let mut stmt = conn.prepare(&format!(
            "SELECT w.id, w.name, w.color, w.emoji, w.is_default, w.notify,
               (SELECT COUNT(*) FROM projects p WHERE p.workspace_id = w.id),
               (SELECT COUNT(*) FROM repos g WHERE g.workspace_id = w.id AND {})
             FROM workspaces w ORDER BY w.position, w.created_at",
            super::projects::SHOWN
        ))?;
        stmt.query_map([], |row| {
            Ok(WorkspaceRow {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                emoji: row.get(3)?,
                default: row.get(4)?,
                notify: row.get(5)?,
                projects: row.get::<_, i64>(6)? as usize,
                repos: row.get::<_, i64>(7)? as usize,
            })
        })?
        .collect()
    }

    /// Creates a workspace after the others. Without a colour, it takes the
    /// one fewest workspaces show. Returns its event's id.
    pub fn create_workspace(
        &self,
        id: &str,
        name: &str,
        color: Option<&str>,
        emoji: Option<&str>,
        at: DateTime<Utc>,
    ) -> rusqlite::Result<Result<i64, WorkspaceRefused>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let color = match color {
            Some(color) => color.to_string(),
            None => least_used_color(&tx)?.to_string(),
        };
        match tx.execute(
            "INSERT INTO workspaces (id, name, color, emoji, position, created_at)
             VALUES (?1, ?2, ?3, ?4, (SELECT COALESCE(MAX(position), -1) + 1 FROM workspaces), ?5)",
            params![id, name, color, emoji, crate::reviews::iso(at)],
        ) {
            Err(error) if is_unique_violation(&error) => {
                return Ok(Err(WorkspaceRefused::NameTaken));
            }
            inserted => inserted?,
        };
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }

    /// Changes what `change` gives of a workspace. Returns its event's id.
    pub fn update_workspace(
        &self,
        id: &str,
        change: &WorkspaceChange,
    ) -> rusqlite::Result<Result<i64, WorkspaceRefused>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if !exists(&tx, "workspaces", id)? {
            return Ok(Err(WorkspaceRefused::NoWorkspace));
        }
        if let Err(error) = tx.execute(
            "UPDATE workspaces SET name = COALESCE(?2, name),
               color = CASE WHEN ?3 THEN ?4 ELSE color END,
               emoji = CASE WHEN ?5 THEN ?6 ELSE emoji END,
               notify = COALESCE(?7, notify)
             WHERE id = ?1",
            params![
                id,
                change.name,
                change.color.is_some(),
                change.color.clone().flatten(),
                change.emoji.is_some(),
                change.emoji.clone().flatten(),
                change.notify,
            ],
        ) {
            if is_unique_violation(&error) {
                return Ok(Err(WorkspaceRefused::NameTaken));
            }
            return Err(error);
        }
        if change.default {
            make_default(&tx, id)?;
        }
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }

    /// Puts the workspaces in this order, which must name each of them once.
    /// Returns its event's id.
    pub fn order_workspaces(
        &self,
        ids: &[String],
    ) -> rusqlite::Result<Result<i64, WorkspaceRefused>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let mut known: Vec<String> = tx
            .prepare("SELECT id FROM workspaces")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut given = ids.to_vec();
        known.sort();
        given.sort();
        if known != given {
            return Ok(Err(WorkspaceRefused::NotEveryWorkspace));
        }
        for (position, id) in ids.iter().enumerate() {
            tx.execute(
                "UPDATE workspaces SET position = ?2 WHERE id = ?1",
                params![id, position as i64],
            )?;
        }
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }

    /// Deletes a workspace, after moving its projects and repositories to
    /// `move_to`, which becomes the default if the deleted one was. Returns
    /// its event's id.
    pub fn delete_workspace(
        &self,
        id: &str,
        move_to: &str,
    ) -> rusqlite::Result<Result<i64, WorkspaceRefused>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if !exists(&tx, "workspaces", id)? {
            return Ok(Err(WorkspaceRefused::NoWorkspace));
        }
        let count: i64 = tx.query_row("SELECT COUNT(*) FROM workspaces", [], |row| row.get(0))?;
        if count == 1 {
            return Ok(Err(WorkspaceRefused::Last));
        }
        if move_to == id {
            return Ok(Err(WorkspaceRefused::MoveToItself));
        }
        if !exists(&tx, "workspaces", move_to)? {
            return Ok(Err(WorkspaceRefused::NoWorkspace));
        }
        for table in ["repos", "projects"] {
            tx.execute(
                &format!("UPDATE {table} SET workspace_id = ?2 WHERE workspace_id = ?1"),
                params![id, move_to],
            )?;
        }
        let was_default: bool = tx.query_row(
            "SELECT is_default FROM workspaces WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )?;
        tx.execute("DELETE FROM workspaces WHERE id = ?1", params![id])?;
        if was_default {
            make_default(&tx, move_to)?;
        }
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }

    /// Moves a project and its repositories to a workspace. Returns its
    /// event's id.
    pub fn set_project_workspace(
        &self,
        project: &str,
        workspace: &str,
    ) -> rusqlite::Result<Result<i64, WorkspaceRefused>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if !exists(&tx, "projects", project)? {
            return Ok(Err(WorkspaceRefused::NoProject));
        }
        if !exists(&tx, "workspaces", workspace)? {
            return Ok(Err(WorkspaceRefused::NoWorkspace));
        }
        tx.execute(
            "UPDATE projects SET workspace_id = ?2 WHERE id = ?1",
            params![project, workspace],
        )?;
        tx.execute(
            "UPDATE repos SET workspace_id = ?2 WHERE project_id = ?1",
            params![project, workspace],
        )?;
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }

    /// Moves a repository to a workspace, adding its row if it has none. It
    /// leaves its project when the project is in another workspace. Returns
    /// its event's id.
    pub fn set_repo_workspace(
        &self,
        repo: &str,
        workspace: &str,
        at: DateTime<Utc>,
    ) -> rusqlite::Result<Result<i64, WorkspaceRefused>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if !exists(&tx, "workspaces", workspace)? {
            return Ok(Err(WorkspaceRefused::NoWorkspace));
        }
        let Some(id) = super::repos::ensure(&tx, Some(repo), at)? else {
            return Ok(Err(WorkspaceRefused::NoWorkspace));
        };
        tx.execute(
            "UPDATE repos SET workspace_id = ?2,
               project_id = CASE WHEN (SELECT workspace_id FROM projects WHERE id = project_id) = ?2
                                 THEN project_id END
             WHERE id = ?1",
            params![id, workspace],
        )?;
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }
}

/// Makes `id` the default workspace, and no other.
fn make_default(tx: &Transaction, id: &str) -> rusqlite::Result<()> {
    tx.execute(
        "UPDATE workspaces SET is_default = 0 WHERE is_default = 1 AND id <> ?1",
        params![id],
    )?;
    tx.execute(
        "UPDATE workspaces SET is_default = 1 WHERE id = ?1",
        params![id],
    )?;
    Ok(())
}

/// The colour fewest workspaces show, the first of `COLORS` among equals.
fn least_used_color(tx: &Transaction) -> rusqlite::Result<&'static str> {
    use crate::projects::COLORS;
    let mut counts = [0usize; COLORS.len()];
    let mut statement = tx.prepare("SELECT color FROM workspaces")?;
    for color in statement.query_map([], |row| row.get::<_, Option<String>>(0))? {
        if let Some(i) = color?.and_then(|c| COLORS.iter().position(|known| *known == c)) {
            counts[i] += 1;
        }
    }
    let fewest = (0..COLORS.len()).min_by_key(|&i| counts[i]).unwrap_or(0);
    Ok(COLORS[fewest])
}
