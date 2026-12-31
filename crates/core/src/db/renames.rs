//! Repositories that get another name, as when a checkout without a remote
//! gets one: its sessions move to the new name, and the person is offered
//! to move the work items and reviews left under the old one.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};

use super::Db;

/// A repository whose checkout has another name now, with what is still
/// under the old one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Renamed {
    pub from: String,
    pub to: String,
    /// The top folder of the checkout.
    pub folder: String,
    pub holds: Holds,
}

/// What moves when a repository is merged into another.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Holds {
    pub items: i64,
    /// Its reviews and questions, each counted once whatever its rounds.
    pub reviews: i64,
    pub sessions: i64,
    /// The prefix of its work items' keys.
    pub prefix: Option<String>,
    /// The prefix the items' keys get, or `None` when they stay the same.
    pub new_prefix: Option<String>,
}

impl Holds {
    pub fn to_json(&self) -> Value {
        json!({
            "items": self.items,
            "reviews": self.reviews,
            "sessions": self.sessions,
            "prefix": self.prefix,
            "new_prefix": self.new_prefix,
        })
    }
}

impl Renamed {
    pub fn to_json(&self) -> Value {
        let mut json = self.holds.to_json();
        json["from"] = json!(self.from);
        json["to"] = json!(self.to);
        json["folder"] = json!(self.folder);
        json
    }
}

fn holds(conn: &Connection, from: i64, to: i64) -> rusqlite::Result<Holds> {
    conn.query_row(
        "SELECT (SELECT COUNT(*) FROM work_items WHERE repo_id = ?1),
                (SELECT COUNT(*) FROM reviews r WHERE r.repo_id = ?1
                   AND NOT EXISTS (SELECT 1 FROM reviews n WHERE n.revises = r.id)),
                (SELECT COUNT(*) FROM sessions WHERE repo_id = ?1 AND hidden = 0),
                (SELECT prefix FROM repos WHERE id = ?1),
                (SELECT prefix FROM repos WHERE id = ?2)",
        params![from, to],
        |r| {
            Ok(Holds {
                items: r.get(0)?,
                reviews: r.get(1)?,
                sessions: r.get(2)?,
                prefix: r.get(3)?,
                new_prefix: r.get(4)?,
            })
        },
    )
}

fn id_of(conn: &Connection, repo: &str) -> rusqlite::Result<Option<i64>> {
    conn.query_row("SELECT id FROM repos WHERE name = ?1", [repo], |r| r.get(0))
        .optional()
}

/// Puts the repository `to` in the project and the workspace of `from`,
/// unless it is in a project already.
fn take_project(conn: &Connection, from: i64, to: i64) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE repos SET (project_id, workspace_id) =
           (SELECT project_id, workspace_id FROM repos WHERE id = ?1)
         WHERE id = ?2 AND project_id IS NULL",
        params![from, to],
    )?;
    Ok(())
}

/// Moves the notifications about sessions to their sessions' repository.
fn follow_sessions(conn: &Connection, from: i64, to: i64) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE notifications SET repo_id = ?2 WHERE repo_id = ?1
           AND session_id IN (SELECT id FROM sessions WHERE repo_id = ?2)",
        params![from, to],
    )?;
    Ok(())
}

impl Db {
    /// The folders of the sessions on this computer, each once.
    pub fn session_folders(&self) -> rusqlite::Result<Vec<String>> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT s.folder FROM sessions s WHERE s.folder IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM run_sessions b JOIN runs r ON r.id = b.run_id
                                WHERE b.agent = s.agent AND b.session = s.id AND r.host_id <> ?1)",
        )?;
        stmt.query_map([crate::runtime::LOCAL], |r| r.get(0))?
            .collect()
    }

    /// Records that the checkout at `top` names the repository `repo` now.
    /// When it had another name, its sessions, those in `folders`, move from
    /// that repository to this one, and what is left there is offered to the
    /// person. A session in another repository stays, as one its agent put
    /// there. Returns the event's id when something changed.
    pub fn name_checkout(
        &self,
        top: &str,
        folders: &[String],
        repo: &str,
        at: DateTime<Utc>,
    ) -> rusqlite::Result<Option<i64>> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let known: Option<String> = tx
            .query_row("SELECT repo FROM checkouts WHERE top = ?1", [top], |r| {
                r.get(0)
            })
            .optional()?;
        if known.as_deref() == Some(repo) {
            return Ok(None);
        }
        tx.execute(
            "INSERT INTO checkouts (top, repo) VALUES (?1, ?2)
             ON CONFLICT (top) DO UPDATE SET repo = excluded.repo",
            params![top, repo],
        )?;
        // a checkout read for the first time had its folder's name before,
        // if it had another one
        let first = known.is_none();
        let old =
            known.unwrap_or_else(|| top.rsplit(['/', '\\']).next().unwrap_or(top).to_string());
        let from = id_of(&tx, &old)?.filter(|_| old != repo);
        let Some(from) = from else {
            tx.commit()?;
            return Ok(None);
        };
        let new = id_of(&tx, repo)?.is_none();
        let to = super::repos::ensure(&tx, Some(repo), at)?.expect("a checkout's name");
        if from == to {
            // one was merged into the other
            tx.commit()?;
            return Ok(None);
        }
        let mut moved = 0;
        for folder in folders {
            moved += tx.execute(
                "UPDATE sessions SET repo_id = ?2 WHERE repo_id = ?1 AND folder = ?3",
                params![from, to, folder],
            )?;
        }
        if first && moved == 0 {
            // nothing says that this checkout ever had the other name
            if new {
                tx.execute("DELETE FROM repos WHERE id = ?1", [to])?;
            }
            tx.commit()?;
            return Ok(None);
        }
        follow_sessions(&tx, from, to)?;
        let there = holds(&tx, to, from)?;
        if there.items == 0 && there.reviews == 0 {
            take_project(&tx, from, to)?;
        }
        // back to a name it had: what was offered then is no longer so
        tx.execute(
            "DELETE FROM repo_renames WHERE from_repo = ?1 AND to_repo = ?2",
            params![to, from],
        )?;
        let left = holds(&tx, from, to)?;
        if left.items > 0 || left.reviews > 0 {
            tx.execute(
                "INSERT INTO repo_renames (from_repo, to_repo, folder, at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT DO NOTHING",
                params![from, to, top, crate::reviews::iso(at)],
            )?;
        }
        let event_id = super::projects::changed(&tx)?;
        tx.commit()?;
        Ok(Some(event_id))
    }

    /// The renamed repositories with work items or reviews still under the
    /// old name, but for those the person keeps apart, oldest first.
    pub fn renamed_repos(&self) -> rusqlite::Result<Vec<Renamed>> {
        let conn = self.read();
        let rows: Vec<(i64, i64, String, String, String)> = conn
            .prepare(
                "SELECT f.id, t.id, f.name, t.name, n.folder FROM repo_renames n
                   JOIN repos f ON f.id = n.from_repo JOIN repos t ON t.id = n.to_repo
                  WHERE n.kept_at IS NULL ORDER BY n.at, f.name",
            )?
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut renamed = Vec::new();
        for (from_id, to_id, from, to, folder) in rows {
            let holds = holds(&conn, from_id, to_id)?;
            if holds.items > 0 || holds.reviews > 0 {
                renamed.push(Renamed {
                    from,
                    to,
                    folder,
                    holds,
                });
            }
        }
        Ok(renamed)
    }

    /// Stops offering to move what is left in `repo`. `None` when nothing
    /// was offered.
    pub fn keep_repo(&self, repo: &str, at: DateTime<Utc>) -> rusqlite::Result<Option<i64>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let kept = tx.execute(
            "UPDATE repo_renames SET kept_at = ?2 WHERE kept_at IS NULL
               AND from_repo = (SELECT id FROM repos WHERE name = ?1)",
            params![repo, crate::reviews::iso(at)],
        )?;
        if kept == 0 {
            return Ok(None);
        }
        let event_id = super::projects::changed(&tx)?;
        tx.commit()?;
        Ok(Some(event_id))
    }

    /// Gives the name of a merged repository back to it: what names it from
    /// now on is its own, and what was merged stays. `None` when `repo` was
    /// not merged.
    pub fn release_name(&self, repo: &str) -> rusqlite::Result<Option<i64>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let released = tx.execute(
            "UPDATE repos SET merged_into = NULL WHERE name = ?1 AND merged_into IS NOT NULL",
            [repo],
        )?;
        if released == 0 {
            return Ok(None);
        }
        let event_id = super::projects::changed(&tx)?;
        tx.commit()?;
        Ok(Some(event_id))
    }

    /// What merging `from` into `to` moves; `None` when Pinrail does not
    /// know one of them.
    pub fn merge_preview(&self, from: &str, to: &str) -> rusqlite::Result<Option<Holds>> {
        let conn = self.read();
        let (Some(from), Some(to)) = (id_of(&conn, from)?, id_of(&conn, to)?) else {
            return Ok(None);
        };
        holds(&conn, from, to).map(Some)
    }

    /// Moves everything in the repository `from` to `to`: its work items,
    /// reviews and sessions, and its project if `to` has none and is in the
    /// same workspace. The items keep their keys when `to` never had an item;
    /// otherwise they take its next numbers, and their old keys still find
    /// them. What names `from` later goes to `to` as well. Returns what moved
    /// and the event's id, or `None` when Pinrail does not know one of them.
    pub fn merge_repo(
        &self,
        from: &str,
        to: &str,
        at: DateTime<Utc>,
    ) -> rusqlite::Result<Option<(Holds, i64)>> {
        let mut conn = self.conn();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (Some(from_id), Some(to_id)) = (id_of(&tx, from)?, id_of(&tx, to)?) else {
            return Ok(None);
        };
        let moved = holds(&tx, from_id, to_id)?;
        if moved.new_prefix.is_none() {
            // `to` takes the prefix and the numbers with the items
            let last: i64 = tx.query_row(
                "SELECT last_item FROM repos WHERE id = ?1",
                [from_id],
                |r| r.get(0),
            )?;
            tx.execute(
                "UPDATE repos SET prefix = NULL, last_item = 0 WHERE id = ?1",
                [from_id],
            )?;
            tx.execute(
                "UPDATE repos SET prefix = ?2, last_item = ?3 WHERE id = ?1",
                params![to_id, moved.prefix, last],
            )?;
            for table in ["repo_old_prefixes", "work_item_aliases", "work_items"] {
                tx.execute(
                    &format!("UPDATE {table} SET repo_id = ?2 WHERE repo_id = ?1"),
                    params![from_id, to_id],
                )?;
            }
        } else {
            let ids: Vec<String> = tx
                .prepare("SELECT id FROM work_items WHERE repo_id = ?1 ORDER BY number")?
                .query_map([from_id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            for id in &ids {
                let before = super::items::key_of(&tx, id)?;
                super::items::move_in(&tx, id, to, at)?;
                let now = super::items::key_of(&tx, id)?;
                super::item_work::item_event(
                    &tx,
                    id,
                    "moved",
                    &crate::items::Actor::Person,
                    json!({"from": before, "to": now}),
                    at,
                )?;
            }
        }
        tx.execute(
            "UPDATE reviews SET repo_id = ?2, origin = json_set(origin, '$.repo', ?3)
             WHERE repo_id = ?1",
            params![from_id, to_id, to],
        )?;
        for table in ["sessions", "notifications"] {
            tx.execute(
                &format!("UPDATE {table} SET repo_id = ?2 WHERE repo_id = ?1"),
                params![from_id, to_id],
            )?;
        }
        // `to` stays in its workspace, which its project has to be in too
        tx.execute(
            "UPDATE repos SET project_id = f.project_id
               FROM (SELECT project_id, workspace_id FROM repos WHERE id = ?1) f
             WHERE repos.id = ?2 AND repos.project_id IS NULL
               AND repos.workspace_id = f.workspace_id",
            params![from_id, to_id],
        )?;
        tx.execute(
            "UPDATE repos SET project_id = NULL WHERE id = ?1",
            [from_id],
        )?;
        tx.execute("DELETE FROM repo_renames WHERE from_repo = ?1", [from_id])?;
        // those merged into `from` before go there too, in one step
        tx.execute(
            "UPDATE repos SET merged_into = ?2 WHERE id = ?1 OR merged_into = ?1",
            params![from_id, to_id],
        )?;
        tx.execute("UPDATE repos SET merged_into = NULL WHERE id = ?1", [to_id])?;
        let event_id = super::projects::changed(&tx)?;
        tx.commit()?;
        Ok(Some((moved, event_id)))
    }
}
