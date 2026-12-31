//! Projects: named sets of repositories the person groups the inbox and the
//! sidebar by. A repository is in at most one project. Reviews and sessions
//! keep only their repository, and their project is looked up when they are
//! read, so a repository added to a project brings its past work with it.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

use super::Db;
use super::events::insert_event;
use super::items::OPEN;
use crate::reviews::parse_datetime;

/// A project as reviews and sessions name it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectRef {
    pub id: String,
    pub name: String,
    /// its avatar's colour and emoji, when the person chose them
    pub color: Option<String>,
    pub emoji: Option<String>,
    /// the hash of its avatar's PNG, when the person chose one
    pub image: Option<String>,
}

impl ProjectRef {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "color": self.color,
            "emoji": self.emoji,
            "image": self.image,
        })
    }

    /// The project as `project_json` gives it, or `None` for a repository in
    /// no project.
    pub(super) fn from_column(json: Option<String>) -> Option<Self> {
        let value: Value = serde_json::from_str(&json?).ok()?;
        let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_string);
        Some(ProjectRef {
            id: text("id")?,
            name: text("name")?,
            color: text("color"),
            emoji: text("emoji"),
            image: text("image"),
        })
    }
}

/// A repository the app knows, from a review, a session or a project, with
/// what it holds.
#[derive(Debug, Clone, PartialEq)]
pub struct RepoRow {
    pub repo: String,
    pub project_id: Option<String>,
    pub workspace_id: Option<String>,
    /// its sessions that are not archived
    pub sessions: usize,
    /// its work items that are open or in progress
    pub open_items: usize,
    /// its questions and reviews that wait for the person, newest rounds only
    pub waiting: usize,
    /// its latest session activity or review
    pub last_at: Option<DateTime<Utc>>,
    /// the prefix of its work items' keys, once it has one
    pub prefix: Option<String>,
    /// the names of the repositories merged into it
    pub merged: Vec<String>,
}

impl RepoRow {
    pub fn to_json(&self) -> Value {
        json!({
            "repo": self.repo,
            "workspace_id": self.workspace_id,
            "prefix": self.prefix,
            "merged": self.merged,
            "sessions": self.sessions,
            "open_items": self.open_items,
            "waiting": self.waiting,
            "last_at": self.last_at.map(crate::reviews::iso),
        })
    }
}

/// A project with its repositories.
#[derive(Debug, Clone, PartialEq)]
pub struct ProjectRow {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub color: Option<String>,
    pub emoji: Option<String>,
    pub image: Option<String>,
    pub workspace_id: Option<String>,
    pub created_at: DateTime<Utc>,
    pub repos: Vec<RepoRow>,
}

impl ProjectRow {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "color": self.color,
            "emoji": self.emoji,
            "image": self.image,
            "workspace_id": self.workspace_id,
            "created_at": crate::reviews::iso(self.created_at),
            "repos": self.repos.iter().map(RepoRow::to_json).collect::<Vec<_>>(),
            "sessions": self.repos.iter().map(|r| r.sessions).sum::<usize>(),
            "waiting": self.repos.iter().map(|r| r.waiting).sum::<usize>(),
            "last_at": self.repos.iter().filter_map(|r| r.last_at).max().map(crate::reviews::iso),
        })
    }
}

/// What a project says about itself besides its name: each `None` when the
/// person gave none.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Details {
    pub description: Option<String>,
    pub color: Option<String>,
    pub emoji: Option<String>,
}

/// A change to a project: `None` leaves a field as it is, and
/// `Some(None)` removes the description, the colour or the emoji.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Change {
    pub name: Option<String>,
    pub description: Option<Option<String>>,
    pub color: Option<Option<String>>,
    pub emoji: Option<Option<String>>,
}

/// Why a change to the projects was not made.
#[derive(Debug, PartialEq, Eq)]
pub enum NotChanged {
    /// another project has this name, whatever its case
    NameTaken,
    /// no project has this id
    NoProject,
    /// no workspace has this id
    NoWorkspace,
}

/// The SQL for the project of the repository whose id is the column
/// `repo_id`, as a JSON object that `ProjectRef::from_column` reads, or
/// NULL.
pub(super) fn project_json(repo_id: &str) -> String {
    format!(
        "(SELECT json_object('id', p.id, 'name', p.name, 'color', p.color, 'emoji', p.emoji, \
         'image', p.image) \
         FROM repos g JOIN projects p ON p.id = g.project_id WHERE g.id = {repo_id})"
    )
}

/// The SQL that keeps rows whose repository id, the column `repo_id`, is a
/// repository of the project given as the parameter `?n`.
pub(super) fn in_project(repo_id: &str, n: usize) -> String {
    format!("{repo_id} IN (SELECT g.id FROM repos g WHERE g.project_id = ?{n})")
}

/// The SQL that keeps the repositories, `g`, that the projects listing
/// shows: those in a project, and those with something in them.
pub(super) const SHOWN: &str = "(g.project_id IS NOT NULL
    OR EXISTS (SELECT 1 FROM sessions s WHERE s.repo_id = g.id AND s.hidden = 0)
    OR EXISTS (SELECT 1 FROM reviews r WHERE r.repo_id = g.id)
    OR EXISTS (SELECT 1 FROM work_items w WHERE w.repo_id = g.id))";

/// Records that the projects changed, for the live updates.
pub(super) fn changed(conn: &Connection) -> rusqlite::Result<i64> {
    insert_event(
        conn,
        None,
        crate::events::PROJECTS_CHANGED,
        None,
        &json!({}),
    )
}

fn is_unique_violation(error: &rusqlite::Error) -> bool {
    matches!(error, rusqlite::Error::SqliteFailure(e, _)
        if e.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE)
}

impl Db {
    /// Every project, by name, with its repositories; and the repositories
    /// in no project. `now` decides which reviews still wait.
    pub fn projects(
        &self,
        now: DateTime<Utc>,
    ) -> rusqlite::Result<(Vec<ProjectRow>, Vec<RepoRow>)> {
        let conn = self.read();
        // a repository with nothing left in it and in no project is not shown
        let mut stmt = conn.prepare(&format!(
            "SELECT g.name, g.project_id,
               (SELECT COUNT(*) FROM sessions s WHERE s.repo_id = g.id AND s.archived_at IS NULL AND s.hidden = 0),
               (SELECT COUNT(*) FROM reviews r LEFT JOIN outcomes o ON o.review_id = r.id
                WHERE r.repo_id = g.id AND o.review_id IS NULL
                  AND (r.expires_at IS NULL OR r.expires_at > ?1)
                  AND NOT EXISTS (SELECT 1 FROM reviews n WHERE n.revises = r.id)),
               (SELECT MAX(s.last_at) FROM sessions s WHERE s.repo_id = g.id AND s.hidden = 0),
               (SELECT MAX(r.created_at) FROM reviews r WHERE r.repo_id = g.id),
               g.prefix, g.workspace_id,
               (SELECT COUNT(*) FROM work_items w WHERE w.repo_id = g.id AND w.status IN {OPEN}),
               (SELECT json_group_array(name) FROM
                 (SELECT m.name FROM repos m WHERE m.merged_into = g.id ORDER BY m.name))
             FROM repos g
             WHERE {SHOWN}
             ORDER BY g.name"
        ))?;
        let repos = stmt
            .query_map(params![crate::reviews::iso(now)], |row| {
                let time = |i: usize| -> rusqlite::Result<Option<DateTime<Utc>>> {
                    Ok(row
                        .get::<_, Option<String>>(i)?
                        .and_then(|t| parse_datetime(&t)))
                };
                Ok(RepoRow {
                    repo: row.get(0)?,
                    project_id: row.get(1)?,
                    sessions: row.get::<_, i64>(2)? as usize,
                    waiting: row.get::<_, i64>(3)? as usize,
                    last_at: time(4)?.max(time(5)?),
                    prefix: row.get(6)?,
                    workspace_id: row.get(7)?,
                    open_items: row.get::<_, i64>(8)? as usize,
                    merged: serde_json::from_str(&row.get::<_, String>(9)?).unwrap_or_default(),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, color, emoji, image, created_at, workspace_id
             FROM projects ORDER BY name COLLATE NOCASE",
        )?;
        let mut projects = stmt
            .query_map([], |row| {
                Ok(ProjectRow {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    color: row.get(3)?,
                    emoji: row.get(4)?,
                    image: row.get(5)?,
                    created_at: parse_datetime(&row.get::<_, String>(6)?).unwrap_or_default(),
                    workspace_id: row.get(7)?,
                    repos: Vec::new(),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut loose = Vec::new();
        for repo in repos {
            match projects
                .iter_mut()
                .find(|p| Some(&p.id) == repo.project_id.as_ref())
            {
                Some(project) => project.repos.push(repo),
                None => loose.push(repo),
            }
        }
        Ok((projects, loose))
    }

    /// The prefixes of old keys that still find an item, each with the
    /// highest number it has given: those a repository had before, and those
    /// of the repositories that the listing leaves out, as when their items
    /// moved to another one.
    pub fn old_prefixes(&self) -> rusqlite::Result<Vec<(String, i64)>> {
        let conn = self.read();
        let mut stmt = conn.prepare(&format!(
            "SELECT o.prefix, g.last_item FROM repo_old_prefixes o JOIN repos g ON g.id = o.repo_id
             UNION ALL
             SELECT g.prefix, g.last_item FROM repos g WHERE g.prefix IS NOT NULL AND NOT {SHOWN}"
        ))?;
        stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect()
    }

    /// The project a repository is in, if any.
    pub fn project_of_repo(&self, repo: &str) -> rusqlite::Result<Option<ProjectRef>> {
        let conn = self.read();
        let json: Option<Option<String>> = conn
            .prepare_cached(&format!(
                "SELECT {}",
                project_json("(SELECT id FROM repos WHERE name = ?1)")
            ))?
            .query_row(params![repo], |row| row.get(0))
            .optional()?;
        Ok(ProjectRef::from_column(json.flatten()))
    }

    /// Creates a project in a workspace, the default one with `None`, with
    /// these repositories, moving any that are in another project or
    /// workspace. Returns its event's id.
    pub fn create_project(
        &self,
        id: &str,
        name: &str,
        details: &Details,
        workspace: Option<&str>,
        repos: &[String],
        at: DateTime<Utc>,
    ) -> rusqlite::Result<Result<i64, NotChanged>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if let Some(workspace) = workspace {
            let exists: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM workspaces WHERE id = ?1)",
                params![workspace],
                |row| row.get(0),
            )?;
            if !exists {
                return Ok(Err(NotChanged::NoWorkspace));
            }
        }
        // without a colour, the one fewest projects show, so that projects
        // differ while colours remain
        let color = match &details.color {
            Some(color) => color.clone(),
            None => least_used_color(&tx)?.to_string(),
        };
        match tx.execute(
            &format!(
                "INSERT INTO projects (id, name, description, color, emoji, created_at, workspace_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, COALESCE(?7, {}))",
                super::workspaces::DEFAULT
            ),
            params![
                id,
                name,
                details.description,
                color,
                details.emoji,
                crate::reviews::iso(at),
                workspace
            ],
        ) {
            Err(error) if is_unique_violation(&error) => return Ok(Err(NotChanged::NameTaken)),
            inserted => inserted?,
        };
        for repo in repos {
            move_repo(&tx, repo, Some(id), at)?;
        }
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }

    /// Sets the PNG a project's avatar shows, by its blob's hash, or removes
    /// it with `None`. Returns its event's id.
    pub fn set_project_image(
        &self,
        id: &str,
        image: Option<&str>,
    ) -> rusqlite::Result<Result<i64, NotChanged>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if tx.execute(
            "UPDATE projects SET image = ?2 WHERE id = ?1",
            params![id, image],
        )? == 0
        {
            return Ok(Err(NotChanged::NoProject));
        }
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }

    /// The hash of a project's PNG, if it has one; `None` when there is no
    /// such project.
    pub fn project_image(&self, id: &str) -> rusqlite::Result<Option<Option<String>>> {
        let conn = self.read();
        conn.query_row(
            "SELECT image FROM projects WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()
    }

    /// Changes what `change` gives of a project. Returns its event's id.
    pub fn update_project(
        &self,
        id: &str,
        change: &Change,
    ) -> rusqlite::Result<Result<i64, NotChanged>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        match tx.execute(
            "UPDATE projects SET name = COALESCE(?2, name),
               description = CASE WHEN ?3 THEN ?4 ELSE description END,
               color = CASE WHEN ?5 THEN ?6 ELSE color END,
               emoji = CASE WHEN ?7 THEN ?8 ELSE emoji END
             WHERE id = ?1",
            params![
                id,
                change.name,
                change.description.is_some(),
                change.description.clone().flatten(),
                change.color.is_some(),
                change.color.clone().flatten(),
                change.emoji.is_some(),
                change.emoji.clone().flatten(),
            ],
        ) {
            Err(error) if is_unique_violation(&error) => return Ok(Err(NotChanged::NameTaken)),
            Ok(0) => return Ok(Err(NotChanged::NoProject)),
            updated => updated?,
        };
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }

    /// Deletes a project; its repositories are in no project after it.
    /// Returns its event's id.
    pub fn delete_project(&self, id: &str) -> rusqlite::Result<Result<i64, NotChanged>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if tx.execute("DELETE FROM projects WHERE id = ?1", params![id])? == 0 {
            return Ok(Err(NotChanged::NoProject));
        }
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }

    /// Puts a repository in a project, out of the one it was in, or in no
    /// project with `None`. Returns its event's id.
    pub fn set_repo_project(
        &self,
        repo: &str,
        project: Option<&str>,
        at: DateTime<Utc>,
    ) -> rusqlite::Result<Result<i64, NotChanged>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if let Some(project) = project {
            let exists: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM projects WHERE id = ?1)",
                params![project],
                |row| row.get(0),
            )?;
            if !exists {
                return Ok(Err(NotChanged::NoProject));
            }
        }
        move_repo(&tx, repo, project, at)?;
        let event_id = changed(&tx)?;
        tx.commit()?;
        Ok(Ok(event_id))
    }
}

impl Db {
    /// The reviews from a repository still waiting at `now`, newest rounds
    /// only, as the inbox lists them.
    pub fn pending_in_repo(&self, repo: &str, now: DateTime<Utc>) -> rusqlite::Result<Vec<String>> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT r.id FROM reviews r LEFT JOIN outcomes o ON o.review_id = r.id
             WHERE r.repo_id = (SELECT id FROM repos WHERE name = ?1) AND o.review_id IS NULL
               AND (r.expires_at IS NULL OR r.expires_at > ?2)
               AND NOT EXISTS (SELECT 1 FROM reviews n WHERE n.revises = r.id)",
        )?;
        stmt.query_map(params![repo, crate::reviews::iso(now)], |row| row.get(0))?
            .collect()
    }

    /// Deletes a repository from the app: its row, and through the schema's
    /// cascades every round of its reviews, with what cascades from them,
    /// its sessions, with their statuses and messages, and its work items.
    /// Their sub-items in other repositories stay, out from under them.
    /// Returns how many reviews, sessions and items went, and the event's id.
    pub fn delete_repo(&self, repo: &str) -> rusqlite::Result<(usize, usize, usize, i64)> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let count = |table: &str| -> rusqlite::Result<usize> {
            tx.query_row(
                &format!(
                    "SELECT COUNT(*) FROM {table} WHERE repo_id = (SELECT id FROM repos WHERE name = ?1)"
                ),
                params![repo],
                |row| row.get::<_, i64>(0),
            )
            .map(|n| n as usize)
        };
        let reviews = count("reviews")?;
        let sessions = count("sessions")?;
        let items = count("work_items")?;
        // a sub-item in another repository is not this one's to delete: it
        // stays, out from under its parent, which the cascade would take
        let now = chrono::Utc::now();
        let elsewhere: Vec<String> = tx
            .prepare(
                "SELECT c.id FROM work_items c JOIN work_items p ON p.id = c.parent
                  WHERE p.repo_id = (SELECT id FROM repos WHERE name = ?1)
                    AND c.repo_id IS NOT p.repo_id",
            )?
            .query_map(params![repo], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for id in &elsewhere {
            tx.execute(
                "UPDATE work_items SET parent = NULL WHERE id = ?1",
                params![id],
            )?;
            super::item_work::item_event(
                &tx,
                id,
                "parent",
                &crate::items::Actor::Person,
                json!({ "to": null }),
                now,
            )?;
        }
        // its sessions go: what they held elsewhere is free to take again
        let held: Vec<(String, String)> = tx
            .prepare(
                "SELECT agent, id FROM sessions
                  WHERE repo_id = (SELECT id FROM repos WHERE name = ?1)",
            )?
            .query_map(params![repo], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (agent, id) in &held {
            super::item_work::release_session_claims(
                &tx,
                agent,
                id,
                "deleted",
                chrono::Utc::now(),
            )?;
        }
        tx.execute("DELETE FROM repos WHERE name = ?1", params![repo])?;
        let event_id = insert_event(
            &tx,
            None,
            crate::events::REPOSITORY_DELETED,
            None,
            &json!({ "repo": repo, "reviews": reviews, "sessions": sessions, "items": items }),
        )?;
        tx.commit()?;
        Ok((reviews, sessions, items, event_id))
    }
}

/// Puts `repo` in `project`, and in the project's workspace, or in no
/// project, adding the repository's row if it has none.
fn move_repo(
    conn: &Connection,
    repo: &str,
    project: Option<&str>,
    at: DateTime<Utc>,
) -> rusqlite::Result<()> {
    let Some(id) = super::repos::ensure(conn, Some(repo), at)? else {
        return Ok(());
    };
    conn.execute(
        "UPDATE repos SET project_id = ?2,
           workspace_id = COALESCE((SELECT workspace_id FROM projects WHERE id = ?2), workspace_id)
         WHERE id = ?1",
        params![id, project],
    )?;
    Ok(())
}

/// The colour fewest projects show, the first of `COLORS` among equals. A
/// project stored without a colour shows the one the app picks from its
/// id, which is counted here too.
fn least_used_color(tx: &rusqlite::Transaction) -> rusqlite::Result<&'static str> {
    use crate::projects::COLORS;
    let mut counts = [0usize; COLORS.len()];
    let mut statement = tx.prepare("SELECT id, color FROM projects")?;
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
    })?;
    for row in rows {
        let (id, color) = row?;
        let shown = color
            .and_then(|c| COLORS.iter().position(|known| *known == c))
            .unwrap_or_else(|| picked_color(&id));
        counts[shown] += 1;
    }
    let fewest = (0..COLORS.len()).min_by_key(|&i| counts[i]).unwrap_or(0);
    Ok(COLORS[fewest])
}

/// The colour the app shows for a project without one, by its id: the
/// same hash as `colorOf` in the app's `lib/projectAvatar.ts`.
fn picked_color(id: &str) -> usize {
    let hash = id.encode_utf16().fold(0u32, |hash, unit| {
        hash.wrapping_mul(31).wrapping_add(u32::from(unit))
    });
    hash as usize % crate::projects::COLORS.len()
}

#[cfg(test)]
mod tests {
    use super::picked_color;
    use crate::projects::COLORS;

    #[test]
    fn a_project_without_a_colour_shows_the_one_the_app_picks_from_its_id() {
        // as colorOf in the app's lib/projectAvatar.ts picks them
        assert_eq!(COLORS[picked_color("p_01M6NR2T6J08DMARR000000008")], "pink");
        assert_eq!(
            COLORS[picked_color("p_01M7JNXASCEJENB9R00000002P")],
            "indigo"
        );
    }
}
