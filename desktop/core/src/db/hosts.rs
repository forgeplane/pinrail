//! The hosts agents run on: this computer, and the servers the person
//! added in Settings › Hosts.

use chrono::Utc;
use pinrail_protocol::direct::Settings;
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{OptionalExtension, params};

use super::Db;
use crate::reviews::iso;

/// How Pinrail reaches a host. The database keeps it as text, and only
/// these values are read back.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostKind {
    /// This computer.
    Local,
    /// A server reached with SSH, and directly once that is turned on.
    Ssh,
    /// A server paired with a code, reached only directly.
    Direct,
}

impl HostKind {
    pub fn as_str(self) -> &'static str {
        match self {
            HostKind::Local => "local",
            HostKind::Ssh => "ssh",
            HostKind::Direct => "direct",
        }
    }
}

impl FromSql for HostKind {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        match value.as_str()? {
            "local" => Ok(HostKind::Local),
            "ssh" => Ok(HostKind::Ssh),
            "direct" => Ok(HostKind::Direct),
            other => Err(FromSqlError::Other(
                format!("{other} is not a kind of host").into(),
            )),
        }
    }
}

impl serde::Serialize for HostKind {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

/// A host as Settings lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostRow {
    pub id: String,
    pub name: String,
    pub kind: HostKind,
    /// the SSH destination, for an `ssh` host
    pub target: Option<String>,
    pub created_at: String,
    pub last_seen_at: Option<String>,
    /// whether the server no longer lists this computer as paired, as when
    /// another computer removed it
    pub unpaired: bool,
    /// the name of the icon the person chose
    pub icon: Option<String>,
    /// the system a server runs: `linux`, `macos` or `windows`
    pub system: Option<String>,
}

/// A device paired with a server, as Settings lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostDevice {
    /// its public key, in hex
    pub key: String,
    pub name: String,
    pub paired_at: String,
    /// removed here, and not on the server yet
    pub removing: bool,
}

/// Why a host could not be added, renamed or removed.
#[derive(Debug)]
pub enum HostError {
    NotFound,
    /// another host has this name, as the message says
    NameTaken(String),
    /// another host has this destination, as the message says
    TargetTaken(String),
    /// another host is this server, by its key, as the message says
    KeyTaken(String),
    /// the name is empty or too long, as the message says
    BadName(String),
    /// not the name of an icon, as the message says
    BadIcon(String),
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

const COLUMNS: &str = "id, name, kind, target, created_at, last_seen_at, unpaired_at, icon, system";

fn row(r: &rusqlite::Row) -> rusqlite::Result<HostRow> {
    Ok(HostRow {
        id: r.get(0)?,
        name: r.get(1)?,
        kind: r.get(2)?,
        target: r.get(3)?,
        created_at: r.get(4)?,
        last_seen_at: r.get(5)?,
        unpaired: r.get::<_, Option<String>>(6)?.is_some(),
        icon: r.get(7)?,
        system: r.get(8)?,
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

    /// Notified when a host is added, removed, paired or unpaired, or its
    /// direct route changes.
    pub fn hosts_changed(&self) -> &tokio::sync::Notify {
        &self.hosts_changed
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
        self.hosts_changed.notify_one();
        Ok(host)
    }

    /// Adds a server paired with a code, named `name`, whose host has the
    /// public key `key`, in hex, and takes direct connections as `direct`,
    /// in JSON, says. A server is added once, by its key.
    pub fn add_direct_host(
        &self,
        name: &str,
        key: &str,
        direct: &Settings,
    ) -> Result<HostRow, HostError> {
        let name = clean_name(name)?;
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        if let Some(other) = key_taken(&tx, key)? {
            return Err(HostError::KeyTaken(format!(
                "This server is already added, as {other}."
            )));
        }
        name_free(&tx, &name, None)?;
        let id = crate::id::next_host();
        tx.execute(
            "INSERT INTO hosts (id, name, kind, public_key, direct, created_at)
             VALUES (?1, ?2, 'direct', ?3, ?4, ?5)",
            params![id, name, key, direct.to_json().to_string(), iso(Utc::now())],
        )?;
        let host = tx.query_row(
            &format!("SELECT {COLUMNS} FROM hosts WHERE id = ?1"),
            params![id],
            row,
        )?;
        tx.commit()?;
        self.hosts_changed.notify_one();
        Ok(host)
    }

    /// The host, not removed, whose key is `key`.
    pub fn host_with_key(&self, key: &str) -> rusqlite::Result<Option<HostRow>> {
        self.read()
            .query_row(
                &format!(
                    "SELECT {COLUMNS} FROM hosts WHERE removed_at IS NULL AND public_key = ?1"
                ),
                params![key],
                row,
            )
            .optional()
    }

    /// The server paired with a code whose host key is `key`, which a new
    /// link pairs again in place.
    pub fn direct_host_with_key(&self, key: &str) -> rusqlite::Result<Option<HostRow>> {
        self.read()
            .query_row(
                &format!(
                    "SELECT {COLUMNS} FROM hosts
                     WHERE removed_at IS NULL AND kind = 'direct' AND public_key = ?1"
                ),
                params![key],
                row,
            )
            .optional()
    }

    /// Records that the server paired with a code `id` paired this computer
    /// again, at the addresses `direct`.
    pub fn pair_direct_again(&self, id: &str, direct: &Settings) -> rusqlite::Result<HostRow> {
        let conn = self.conn();
        conn.execute(
            "UPDATE hosts SET direct = ?2, unpaired_at = NULL WHERE id = ?1",
            params![id, direct.to_json().to_string()],
        )?;
        self.hosts_changed.notify_one();
        conn.query_row(
            &format!("SELECT {COLUMNS} FROM hosts WHERE id = ?1"),
            params![id],
            row,
        )
    }

    /// Records that the server `id` no longer lists this computer as
    /// paired, or, with `false`, that it pairs it again.
    pub fn set_host_unpaired(&self, id: &str, unpaired: bool) -> rusqlite::Result<()> {
        let at = unpaired.then(|| iso(Utc::now()));
        self.conn().execute(
            "UPDATE hosts SET unpaired_at = ?2 WHERE id = ?1",
            params![id, at],
        )?;
        self.hosts_changed.notify_one();
        Ok(())
    }

    /// Whether the server `id` no longer lists this computer as paired.
    pub fn host_unpaired(&self, id: &str) -> rusqlite::Result<bool> {
        self.read()
            .query_row(
                "SELECT unpaired_at IS NOT NULL FROM hosts WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map(|found| found.unwrap_or(false))
    }

    /// Refuses a server paired with a code before it is paired: a name that
    /// another host has, or a server already added.
    pub fn may_add_direct_host(&self, name: &str, key: &str) -> Result<String, HostError> {
        let name = clean_name(name)?;
        let conn = self.read();
        if let Some(other) = key_taken(&conn, key)? {
            return Err(HostError::KeyTaken(format!(
                "This server is already added, as {other}."
            )));
        }
        name_free(&conn, &name, None)?;
        Ok(name)
    }

    /// Gives the host `id` the icon `icon`, or the one of its system.
    pub fn set_host_icon(&self, id: &str, icon: Option<&str>) -> Result<HostRow, HostError> {
        // the app knows the icons, and draws the system's for another name
        let named = |i: &str| {
            (1..=32).contains(&i.len()) && i.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
        };
        if icon.is_some_and(|i| !named(i)) {
            return Err(HostError::BadIcon(
                "This is not the name of an icon.".into(),
            ));
        }
        self.conn().execute(
            "UPDATE hosts SET icon = ?2 WHERE id = ?1 AND removed_at IS NULL",
            params![id, icon],
        )?;
        self.host(id)?.ok_or(HostError::NotFound)
    }

    /// Records the system the server `id` runs, as `uname -s`, the
    /// Windows probe or Rust names it.
    pub fn set_host_system(&self, id: &str, system: &str) -> rusqlite::Result<()> {
        let system = match system {
            "Linux" | "linux" => "linux",
            "Darwin" | "macos" => "macos",
            "Windows" | "windows" => "windows",
            _ => return Ok(()),
        };
        self.conn().execute(
            "UPDATE hosts SET system = ?2 WHERE id = ?1 AND system IS NOT ?2",
            params![id, system],
        )?;
        Ok(())
    }

    /// Names the server `id` after its machine's `hostname`, when its name
    /// is still the IP address it was added by. A name the person chose
    /// stays, and so does the address when another host has the hostname.
    pub fn name_host_after_machine(&self, id: &str, hostname: &str) -> Result<(), rusqlite::Error> {
        let Some(name) = crate::hosts::config::machine_name(hostname) else {
            return Ok(());
        };
        let name: String = name.chars().take(MAX_NAME).collect();
        let Ok(name) = clean_name(&name) else {
            return Ok(());
        };
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        let now: Option<String> = tx
            .query_row(
                "SELECT name FROM hosts WHERE id = ?1 AND kind != 'local' AND removed_at IS NULL",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let by_address = now.is_some_and(|n| n.parse::<std::net::IpAddr>().is_ok());
        if !by_address || name_free(&tx, &name, Some(id)).is_err() {
            return Ok(());
        }
        tx.execute(
            "UPDATE hosts SET name = ?2 WHERE id = ?1",
            params![id, name],
        )?;
        tx.commit()
    }

    /// Renames the host `id`; this computer keeps its name.
    pub fn rename_host(&self, id: &str, name: &str) -> Result<HostRow, HostError> {
        let name = clean_name(name)?;
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        let kind: Option<HostKind> = tx
            .query_row(
                "SELECT kind FROM hosts WHERE id = ?1 AND removed_at IS NULL",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        match kind {
            None => return Err(HostError::NotFound),
            Some(HostKind::Local) => return Err(HostError::Local),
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
        self.hosts_changed.notify_one();
        Ok(())
    }

    /// The addresses and the port the server `id` takes direct connections
    /// on, as JSON, once the person turned them on.
    pub fn host_direct(&self, id: &str) -> rusqlite::Result<Option<Settings>> {
        let text: Option<String> = self
            .read()
            .query_row(
                "SELECT direct FROM hosts WHERE id = ?1 AND removed_at IS NULL",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map(Option::flatten)?;
        // settings that no longer read are as none
        Ok(text
            .and_then(|text| serde_json::from_str(&text).ok())
            .and_then(|value| Settings::from_json(&value).ok()))
    }

    /// Records the addresses and the port the server `id` takes direct
    /// connections on; `None` records that it takes none.
    pub fn set_host_direct(&self, id: &str, direct: Option<&Settings>) -> rusqlite::Result<()> {
        let text = direct.map(|d| d.to_json().to_string());
        self.conn().execute(
            "UPDATE hosts SET direct = ?2 WHERE id = ?1",
            params![id, text],
        )?;
        self.hosts_changed.notify_one();
        Ok(())
    }

    /// Forgets every pairing made over SSH, as when this computer has a
    /// new key, which no host knows, so that the next connection pairs
    /// again. A server paired with a code keeps its key, which only a new
    /// code would pair again.
    pub fn forget_host_keys(&self) -> rusqlite::Result<()> {
        self.conn().execute(
            "UPDATE hosts SET public_key = NULL WHERE kind != 'direct'",
            [],
        )?;
        self.hosts_changed.notify_one();
        Ok(())
    }

    /// The devices paired with the host `id`, as it last listed them, in
    /// the order they were paired.
    pub fn host_devices(&self, id: &str) -> rusqlite::Result<Vec<HostDevice>> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT key, name, paired_at, removing FROM host_devices
             WHERE host_id = ?1 ORDER BY paired_at, key",
        )?;
        stmt.query_map(params![id], |r| {
            Ok(HostDevice {
                key: r.get(0)?,
                name: r.get(1)?,
                paired_at: r.get(2)?,
                removing: r.get(3)?,
            })
        })?
        .collect()
    }

    /// Records the devices the host `id` lists, each `(key, name,
    /// paired_at)`. One marked as being removed stays marked.
    pub fn set_host_devices(
        &self,
        id: &str,
        devices: &[(String, String, String)],
    ) -> rusqlite::Result<()> {
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        let removing: Vec<String> = tx
            .prepare("SELECT key FROM host_devices WHERE host_id = ?1 AND removing")?
            .query_map(params![id], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        tx.execute("DELETE FROM host_devices WHERE host_id = ?1", params![id])?;
        for (key, name, paired_at) in devices {
            tx.execute(
                "INSERT INTO host_devices (host_id, key, name, paired_at, removing)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, key, name, paired_at, removing.contains(key)],
            )?;
        }
        tx.commit()
    }

    /// Marks the device `key` of the host `id` as being removed. Whether
    /// there is such a device.
    pub fn remove_host_device(&self, id: &str, key: &str) -> rusqlite::Result<bool> {
        self.conn()
            .execute(
                "UPDATE host_devices SET removing = 1 WHERE host_id = ?1 AND key = ?2",
                params![id, key],
            )
            .map(|changed| changed > 0)
    }

    /// Removes the host `id` from the hosts Pinrail lists. Its row stays,
    /// so the sessions and runs that ran on it keep their host. A host with
    /// agents still running stays until they stop.
    pub fn remove_host(&self, id: &str) -> Result<(), HostError> {
        let conn = self.conn();
        let tx = conn.unchecked_transaction()?;
        removable(&tx, id)?;
        tx.execute(
            "UPDATE hosts SET removed_at = ?2 WHERE id = ?1",
            params![id, iso(Utc::now())],
        )?;
        tx.execute("DELETE FROM host_devices WHERE host_id = ?1", params![id])?;
        tx.commit()?;
        self.hosts_changed.notify_one();
        Ok(())
    }

    /// Refuses to remove the host `id` as [`remove_host`](Self::remove_host)
    /// would, without removing it.
    pub fn may_remove_host(&self, id: &str) -> Result<(), HostError> {
        removable(&self.read(), id)
    }
}

/// Refuses a host that is not listed, this computer, or one with agents
/// still running.
fn removable(conn: &rusqlite::Connection, id: &str) -> Result<(), HostError> {
    let kind: Option<HostKind> = conn
        .query_row(
            "SELECT kind FROM hosts WHERE id = ?1 AND removed_at IS NULL",
            params![id],
            |r| r.get(0),
        )
        .optional()?;
    match kind {
        None => return Err(HostError::NotFound),
        Some(HostKind::Local) => return Err(HostError::Local),
        Some(_) => {}
    }
    let running: i64 = conn.query_row(
        "SELECT COUNT(*) FROM runs WHERE host_id = ?1 AND state != 'ended'",
        params![id],
        |r| r.get(0),
    )?;
    if running > 0 {
        return Err(HostError::Running(running as usize));
    }
    Ok(())
}

/// The name of the host not removed whose key is `key`, if any.
fn key_taken(conn: &rusqlite::Connection, key: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT name FROM hosts WHERE removed_at IS NULL AND public_key = ?1",
        params![key],
        |r| r.get(0),
    )
    .optional()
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
            (lab.kind, lab.target.as_deref()),
            (HostKind::Ssh, Some("lab"))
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
    fn a_server_paired_with_a_code_is_added_once_by_its_key() {
        let db = db();
        let direct = &Settings::from_json(
            &serde_json::json!({"addresses": ["100.90.142.95"], "port": 47620}),
        )
        .unwrap();
        assert_eq!(db.may_add_direct_host(" pi ", "ab").unwrap(), "pi");
        let pi = db.add_direct_host("pi", "ab", direct).unwrap();
        assert_eq!((pi.kind, pi.target), (HostKind::Direct, None));
        assert_eq!(db.host_key(&pi.id).unwrap().as_deref(), Some("ab"));
        assert_eq!(db.host_direct(&pi.id).unwrap().as_ref(), Some(direct));
        for refused in [
            db.may_add_direct_host("other", "ab").unwrap_err(),
            db.add_direct_host("other", "ab", direct).unwrap_err(),
        ] {
            assert!(matches!(refused, HostError::KeyTaken(m) if m.contains("as pi")));
        }
        assert!(matches!(
            db.may_add_direct_host("PI", "cd").unwrap_err(),
            HostError::NameTaken(_)
        ));
        // once removed, it can be added again
        db.remove_host(&pi.id).unwrap();
        assert!(db.add_direct_host("pi", "ab", direct).is_ok());
    }

    #[test]
    fn a_server_added_by_its_address_is_named_after_its_machine() {
        let db = db();
        let name = |id: &str| db.host(id).unwrap().unwrap().name;
        let by_address = db.add_ssh_host("10.0.0.7", "root@10.0.0.7").unwrap().id;
        db.name_host_after_machine(&by_address, "localhost.localdomain")
            .unwrap();
        assert_eq!(name(&by_address), "10.0.0.7");
        db.name_host_after_machine(&by_address, "web-1.example.com")
            .unwrap();
        assert_eq!(name(&by_address), "web-1");
        // named once: the machine's later names change nothing
        db.name_host_after_machine(&by_address, "web-2").unwrap();
        assert_eq!(name(&by_address), "web-1");

        let chosen = db.add_ssh_host("box", "root@10.0.0.8").unwrap().id;
        db.name_host_after_machine(&chosen, "web-3").unwrap();
        assert_eq!(name(&chosen), "box");

        // a name another host has is not taken
        let twin = db.add_ssh_host("fd7a::1", "root@fd7a::1").unwrap().id;
        db.name_host_after_machine(&twin, "WEB-1").unwrap();
        assert_eq!(name(&twin), "fd7a::1");
    }

    #[test]
    fn a_host_has_the_icon_the_person_chose_and_the_system_it_runs() {
        let db = db();
        let id = db.add_ssh_host("box", "root@box").unwrap().id;
        for system in ["Linux", "FreeBSD"] {
            db.set_host_system(&id, system).unwrap();
        }
        let host = db.set_host_icon(&id, Some("gpu")).unwrap();
        assert_eq!(
            (host.icon.as_deref(), host.system.as_deref()),
            (Some("gpu"), Some("linux"))
        );
        assert_eq!(db.set_host_icon(&id, None).unwrap().icon, None);
        assert!(matches!(
            db.set_host_icon(&id, Some("../gpu")),
            Err(HostError::BadIcon(_))
        ));
        // this computer can have one too
        assert!(db.set_host_icon("local", Some("home")).is_ok());
    }

    #[test]
    fn a_windows_server_is_recorded_as_windows() {
        let db = db();
        let id = db.add_ssh_host("win", "dev@win").unwrap().id;
        db.set_host_system(&id, "Windows").unwrap();
        assert_eq!(
            db.host(&id).unwrap().unwrap().system.as_deref(),
            Some("windows")
        );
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
    fn a_device_being_removed_stays_marked_until_the_host_drops_it() {
        let db = db();
        let box_ = db.add_ssh_host("box", "root@box").unwrap();
        let device = |key: &str, at: &str| (key.to_string(), format!("{key}'s"), at.to_string());
        let both = [device("a", "2026-12-01"), device("b", "2026-12-02")];
        db.set_host_devices(&box_.id, &both).unwrap();
        assert!(db.remove_host_device(&box_.id, "a").unwrap());
        assert!(!db.remove_host_device(&box_.id, "none").unwrap());
        // listed again before the host dropped it
        db.set_host_devices(&box_.id, &both).unwrap();
        let marks = |db: &Db| -> Vec<(String, bool)> {
            let devices = db.host_devices(&box_.id).unwrap();
            devices.into_iter().map(|d| (d.key, d.removing)).collect()
        };
        assert_eq!(marks(&db), [("a".into(), true), ("b".into(), false)]);
        db.set_host_devices(&box_.id, &both[1..]).unwrap();
        assert_eq!(marks(&db), [("b".into(), false)]);
        // paired again later, it is a device like the others
        db.set_host_devices(&box_.id, &both).unwrap();
        assert_eq!(marks(&db), [("a".into(), false), ("b".into(), false)]);
        db.remove_host(&box_.id).unwrap();
        assert_eq!(marks(&db), []);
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
