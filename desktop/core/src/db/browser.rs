//! The browser extensions the person paired: a row for each, with the
//! digest of its token and the scopes it was granted. A revoked extension
//! keeps its row, and its token and its origin no longer count.

use chrono::{DateTime, Utc};
use rusqlite::{OptionalExtension, Row, params};
use serde_json::{Value, json};

use super::Db;
use crate::reviews::{iso, parse_datetime};

/// A paired browser extension.
#[derive(Debug, Clone, PartialEq)]
pub struct BrowserExtension {
    pub id: String,
    pub name: String,
    pub browser: String,
    /// The origin it paired from, such as `chrome-extension://<id>`.
    pub origin: String,
    /// The names of the scopes the person granted.
    pub scopes: Vec<String>,
    pub created_at: DateTime<Utc>,
    pub last_used_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
}

impl BrowserExtension {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "browser": self.browser,
            "origin": self.origin,
            "scopes": self.scopes,
            "created_at": iso(self.created_at),
            "last_used_at": self.last_used_at.map(iso),
        })
    }
}

/// An extension to record once the person approved its pairing.
#[derive(Debug, Clone)]
pub struct NewBrowserExtension<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub browser: &'a str,
    pub origin: &'a str,
    /// The SHA-256 digest of its token, in hex.
    pub token_digest: &'a str,
    pub scopes: &'a [String],
}

const SELECT: &str = "SELECT id, name, browser, origin, scopes, created_at, last_used_at, \
                      revoked_at FROM browser_extensions";

fn row_to_extension(row: &Row<'_>) -> rusqlite::Result<BrowserExtension> {
    let time = |i: usize| -> rusqlite::Result<Option<DateTime<Utc>>> {
        Ok(row
            .get::<_, Option<String>>(i)?
            .as_deref()
            .and_then(parse_datetime))
    };
    let scopes: String = row.get(4)?;
    Ok(BrowserExtension {
        id: row.get(0)?,
        name: row.get(1)?,
        browser: row.get(2)?,
        origin: row.get(3)?,
        scopes: serde_json::from_str(&scopes).unwrap_or_default(),
        created_at: time(5)?.unwrap_or_default(),
        last_used_at: time(6)?,
        revoked_at: time(7)?,
    })
}

impl Db {
    /// Records a paired extension. An extension has one token, so the
    /// extensions paired earlier from the same origin are revoked.
    pub fn add_browser_extension(
        &self,
        new: &NewBrowserExtension<'_>,
        at: DateTime<Utc>,
    ) -> rusqlite::Result<BrowserExtension> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE browser_extensions SET revoked_at = ?2
              WHERE origin = ?1 AND revoked_at IS NULL",
            params![new.origin, iso(at)],
        )?;
        tx.execute(
            "INSERT INTO browser_extensions
               (id, name, browser, origin, token_digest, scopes, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                new.id,
                new.name,
                new.browser,
                new.origin,
                new.token_digest,
                json!(new.scopes).to_string(),
                iso(at)
            ],
        )?;
        let extension = tx.query_row(
            &format!("{SELECT} WHERE id = ?1"),
            params![new.id],
            row_to_extension,
        )?;
        tx.commit()?;
        Ok(extension)
    }

    /// The paired extensions that are not revoked, newest first.
    pub fn browser_extensions(&self) -> rusqlite::Result<Vec<BrowserExtension>> {
        let conn = self.read();
        let mut stmt = conn.prepare(&format!(
            "{SELECT} WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC"
        ))?;
        let rows = stmt.query_map([], row_to_extension)?;
        rows.collect()
    }

    /// The extension whose token has this digest, unless it is revoked.
    pub fn browser_extension_for_token(
        &self,
        digest: &str,
    ) -> rusqlite::Result<Option<BrowserExtension>> {
        let conn = self.read();
        conn.query_row(
            &format!("{SELECT} WHERE token_digest = ?1 AND revoked_at IS NULL"),
            params![digest],
            row_to_extension,
        )
        .optional()
    }

    /// Revokes an extension, and says whether there was one to revoke.
    pub fn revoke_browser_extension(&self, id: &str, at: DateTime<Utc>) -> rusqlite::Result<bool> {
        let conn = self.conn();
        let revoked = conn.execute(
            "UPDATE browser_extensions SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL",
            params![id, iso(at)],
        )?;
        Ok(revoked > 0)
    }

    /// Records that an extension's token was used at `at`.
    pub fn touch_browser_extension(&self, id: &str, at: DateTime<Utc>) -> rusqlite::Result<()> {
        let conn = self.conn();
        conn.execute(
            "UPDATE browser_extensions SET last_used_at = ?2 WHERE id = ?1",
            params![id, iso(at)],
        )?;
        Ok(())
    }
}
