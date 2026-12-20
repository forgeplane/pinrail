//! The hosts agents run on: this computer, and the servers the person
//! added in Settings › Hosts.

use chrono::Utc;
use rusqlite::{OptionalExtension, params};

use super::Db;
use crate::reviews::iso;

/// A host as Settings lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostRow {
    pub id: String,
    pub name: String,
    /// `local`, `ssh` or `relay`
    pub kind: String,
    /// the SSH destination, for an `ssh` host
    pub target: Option<String>,
    pub created_at: String,
    pub last_seen_at: Option<String>,
}

/// Why a host could not be added, renamed or removed.
#[derive(Debug)]
pub enum HostError {
    NotFound,
    /// another host has this name, as the message says
    NameTaken(String),
    /// another host has this destination, as the message says
    TargetTaken(String),
    /// the name is empty or too long, as the message says
    BadName(String),
    /// this computer cannot be renamed or removed
    Local,
    /// agents still run on the host
    Running(usize),
    Database(rusqlite::Error),
}

impl From<rusqlite::Error> for HostError {
    fn from(error: rusqlite::Error) -> Self {
        HostError::Database(error)
    }
}

/// The longest name a host may have.
pub const MAX_NAME: usize = 40;

const COLUMNS: &str = "id, name, kind, target, created_at, last_seen_at";

fn row(r: &rusqlite::Row) -> rusqlite::Result<HostRow> {
    Ok(HostRow {
        id: r.get(0)?,
        name: r.get(1)?,
        kind: r.get(2)?,
        target: r.get(3)?,
        created_at: r.get(4)?,
        last_seen_at: r.get(5)?,
    })
}

/// A name as it is stored: trimmed, not empty, and not too long.
fn clean_name(name: &str) -> Result<String, HostError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(HostError::BadName("Give the host a name.".into()));
    }
    if name.chars().count() > MAX_NAME || name.chars().any(char::is_control) {
        return Err(HostError::BadName(format!(
            "A host's name has at most {MAX_NAME} characters, on one line."
        )));
    }
    Ok(name.to_string())
}

impl Db {
    /// Every host not removed: this computer first, then the others in the
    /// order they were added.
    pub fn hosts(&self) -> rusqlite::Result<Vec<HostRow>> {
        let conn = self.read();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM hosts WHERE removed_at IS NULL
             ORDER BY id != 'local', created_at, id"
        ))?;
        stmt.query_map([], row)?.collect()
    }

    /// The host `id`, unless it was removed.
    pub fn host(&self, id: &str) -> rusqlite::Result<Option<HostRow>> {
        self.read()
            .query_row(
                &format!("SELECT {COLUMNS} FROM hosts WHERE id = ?1 AND removed_at IS NULL"),
                params![id],
                row,
            )
            .optional()
    }

    /// The name of each host by its id, those removed included, since the
    /// runs on them stay.
    pub fn host_names(&self) -> rusqlite::Result<std::collections::HashMap<String, String>> {
        let conn = self.read();
        let mut stmt = conn.prepare("SELECT id, name FROM hosts")?;
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect()
    }

    /// Adds a host reached with SSH at `target`, named `name`. Names and
    /// destinations are unique among the hosts not removed, names whatever
    /// their case.
    pub fn add_ssh_host(&self, name: &str, target: &str) -> Result<HostRow, HostError> {
        let name = clean_name(name)?;
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        if let Some(other) = tx
            .query_row(
                "SELECT name FROM hosts WHERE removed_at IS NULL AND target = ?1",
                params![target],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Err(HostError::TargetTaken(format!(
                "{target} is already added, as {other}."
            )));
        }
        name_free(&tx, &name, None)?;
        let id = crate::id::next_host();
        tx.execute(
            "INSERT INTO hosts (id, name, kind, target, created_at) VALUES (?1, ?2, 'ssh', ?3, ?4)",
            params![id, name, target, iso(Utc::now())],
        )?;
        let host = tx.query_row(
            &format!("SELECT {COLUMNS} FROM hosts WHERE id = ?1"),
            params![id],
            row,
        )?;
        tx.commit()?;
        Ok(host)
    }

    /// Renames the host `id`; this computer keeps its name.
    pub fn rename_host(&self, id: &str, name: &str) -> Result<HostRow, HostError> {
        let name = clean_name(name)?;
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        let kind: Option<String> = tx
            .query_row(
                "SELECT kind FROM hosts WHERE id = ?1 AND removed_at IS NULL",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        match kind.as_deref() {
            None => return Err(HostError::NotFound),
            Some("local") => return Err(HostError::Local),
            Some(_) => {}
        }
        name_free(&tx, &name, Some(id))?;
        tx.execute(
            "UPDATE hosts SET name = ?2 WHERE id = ?1",
            params![id, name],
        )?;
        let host = tx.query_row(
            &format!("SELECT {COLUMNS} FROM hosts WHERE id = ?1"),
            params![id],
            row,
        )?;
        tx.commit()?;
        Ok(host)
    }

    /// The public key of the host `id`, in hex, once this computer is
    /// paired with it.
    pub fn host_key(&self, id: &str) -> rusqlite::Result<Option<String>> {
        self.read()
            .query_row(
                "SELECT public_key FROM hosts WHERE id = ?1 AND removed_at IS NULL",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map(Option::flatten)
    }

    /// Records that this computer is paired with the host `id`, whose key
    /// is `key`; `None` forgets the pairing, so that the next connection
    /// pairs again.
    pub fn set_host_key(&self, id: &str, key: Option<&str>) -> rusqlite::Result<()> {
        self.conn().execute(
            "UPDATE hosts SET public_key = ?2 WHERE id = ?1",
            params![id, key],
        )?;
        Ok(())
    }

    /// Forgets every pairing, as when this computer has a new key, which
    /// no host knows.
    pub fn forget_host_keys(&self) -> rusqlite::Result<()> {
        self.conn()
            .execute("UPDATE hosts SET public_key = NULL", [])?;
        Ok(())
    }

    /// Removes the host `id` from the hosts Pinrail lists. Its row stays,
    /// so the sessions and runs that ran on it keep their host. A host with
    /// agents still running stays until they stop.
    pub fn remove_host(&self, id: &str) -> Result<(), HostError> {
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        let kind: Option<String> = tx
            .query_row(
                "SELECT kind FROM hosts WHERE id = ?1 AND removed_at IS NULL",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        match kind.as_deref() {
            None => return Err(HostError::NotFound),
            Some("local") => return Err(HostError::Local),
            Some(_) => {}
        }
        let running: i64 = tx.query_row(
            "SELECT COUNT(*) FROM runs WHERE host_id = ?1 AND state != 'ended'",
            params![id],
            |r| r.get(0),
        )?;
        if running > 0 {
            return Err(HostError::Running(running as usize));
        }
        tx.execute(
            "UPDATE hosts SET removed_at = ?2 WHERE id = ?1",
            params![id, iso(Utc::now())],
        )?;
        tx.commit()?;
        Ok(())
    }
}

/// Refuses `name` when a host not removed, other than `except`, has it.
fn name_free(
    conn: &rusqlite::Connection,
    name: &str,
    except: Option<&str>,
) -> Result<(), HostError> {
    let taken: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM hosts WHERE removed_at IS NULL
                          AND lower(name) = lower(?1) AND id IS NOT ?2)",
        params![name, except],
        |r| r.get(0),
    )?;
    if taken {
        return Err(HostError::NameTaken(format!(
            "Another host is called {name}."
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    fn db() -> Db {
        Db::in_memory().unwrap()
    }

    #[test]
    fn this_computer_is_listed_first_and_servers_in_the_order_added() {
        let db = db();
        db.add_ssh_host("box", "root@box").unwrap();
        db.add_ssh_host("lab", "lab").unwrap();
        let names: Vec<String> = db.hosts().unwrap().into_iter().map(|h| h.name).collect();
        assert_eq!(names, ["This computer", "box", "lab"]);
        let lab = db.hosts().unwrap().pop().unwrap();
        assert_eq!(
            (lab.kind.as_str(), lab.target.as_deref()),
            ("ssh", Some("lab"))
        );
        assert!(lab.id.starts_with("h_"), "{}", lab.id);
    }

    #[test]
    fn names_and_destinations_are_unique_among_the_hosts_listed() {
        let db = db();
        let box_ = db.add_ssh_host("box", "root@box").unwrap();
        assert!(matches!(
            db.add_ssh_host("BOX", "p@other"),
            Err(HostError::NameTaken(_))
        ));
        assert!(matches!(
            db.add_ssh_host("other", "root@box"),
            Err(HostError::TargetTaken(_))
        ));
        assert!(matches!(
            db.add_ssh_host("this computer", "p@other"),
            Err(HostError::NameTaken(_))
        ));
        assert!(matches!(
            db.add_ssh_host("  ", "p@other"),
            Err(HostError::BadName(_))
        ));
        // a removed host frees its name and its destination
        db.remove_host(&box_.id).unwrap();
        db.add_ssh_host("box", "root@box").unwrap();
    }

    #[test]
    fn a_host_is_renamed_and_this_computer_keeps_its_name() {
        let db = db();
        let box_ = db.add_ssh_host("box", "root@box").unwrap();
        db.add_ssh_host("lab", "lab").unwrap();
        assert_eq!(db.rename_host(&box_.id, " build ").unwrap().name, "build");
        // its own name, in another case, is free
        assert_eq!(db.rename_host(&box_.id, "Build").unwrap().name, "Build");
        assert!(matches!(
            db.rename_host(&box_.id, "lab"),
            Err(HostError::NameTaken(_))
        ));
        assert!(matches!(
            db.rename_host("local", "mac"),
            Err(HostError::Local)
        ));
        assert!(matches!(
            db.rename_host("h_none", "x"),
            Err(HostError::NotFound)
        ));
    }

    #[test]
    fn a_removed_host_keeps_its_row_and_this_computer_stays() {
        let db = db();
        let box_ = db.add_ssh_host("box", "root@box").unwrap();
        db.remove_host(&box_.id).unwrap();
        assert_eq!(db.hosts().unwrap().len(), 1);
        assert_eq!(db.host(&box_.id).unwrap(), None);
        let kept: i64 = db
            .read()
            .query_row(
                "SELECT COUNT(*) FROM hosts WHERE id = ?1",
                params![box_.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept, 1);
        assert!(matches!(db.remove_host(&box_.id), Err(HostError::NotFound)));
        assert!(matches!(db.remove_host("local"), Err(HostError::Local)));
    }

    #[test]
    fn a_host_with_agents_running_is_not_removed() {
        let db = db();
        let box_ = db.add_ssh_host("box", "root@box").unwrap();
        db.conn()
            .execute(
                "INSERT INTO runs (id, host_id, agent, kind, folder, state, created_by, started_at)
                 VALUES ('run_1', ?1, 'claude-code', 'start', '/srv', 'running', 'app', '2026-12-15T00:00:00Z')",
                params![box_.id],
            )
            .unwrap();
        assert!(matches!(
            db.remove_host(&box_.id),
            Err(HostError::Running(1))
        ));
        db.conn()
            .execute("UPDATE runs SET state = 'ended' WHERE id = 'run_1'", [])
            .unwrap();
        db.remove_host(&box_.id).unwrap();
    }
}
