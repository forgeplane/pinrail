//! The messages the person sends to an agent from its session's thread:
//! queued until the agent reports a status, which claims them, and
//! delivered once the CLI acknowledges that it printed them. A claim that
//! is not acknowledged within a minute, as when the CLI was killed, lapses,
//! and the next status hands the message over again.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

use super::Db;
use super::events::{EventActor, session_event};
use super::sessions::activity;
use crate::reviews::parse_datetime;

/// A message to the agent, and when the agent received it.
#[derive(Debug, Clone, PartialEq)]
pub struct MessageRow {
    pub id: i64,
    pub text: String,
    pub sent_by: String,
    pub sent_at: DateTime<Utc>,
    /// when the agent received it; `None` until then
    pub delivered_at: Option<DateTime<Utc>>,
    /// `queued`; `claimed` while a status hands it over; `typing` once
    /// typed into the agent's terminal, until its prompt hook confirms
    /// it; `unconfirmed` when it did not; `typed` for an agent with no
    /// prompt hook; or `delivered`
    pub state: String,
    /// `type`, into the terminal of the run Pinrail runs it in, or `queue`,
    /// for its next status; `None` for a message from before routes
    pub route: Option<String>,
    /// why a message to be typed waits: `starting`, `working`,
    /// `needs_input`, `used_since_idle` or `not_foreground`
    pub held: Option<String>,
    /// The session of the agent that sent it, as `(agent, id)`, by
    /// Pinrail's id; `None` for a message from the person.
    pub from: Option<(String, String)>,
}

/// How long a status's claim on a message lasts without the CLI's
/// acknowledgement.
pub const CLAIM_FOR: chrono::Duration = chrono::Duration::seconds(60);

impl MessageRow {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "text": self.text,
            "sent_by": self.sent_by,
            "sent_at": crate::reviews::iso(self.sent_at),
            "delivered_at": self.delivered_at.map(crate::reviews::iso),
            "state": self.state,
            "route": self.route,
            "held": self.held,
            "from": self.from.as_ref().map(|(agent, id)| json!({"agent": agent, "id": id})),
        })
    }
}

/// The session and the message, as a notice about the message carries them.
pub fn message_notice(agent: &str, id: &str, message: &MessageRow) -> Value {
    json!({ "agent": agent, "id": id, "message": message.to_json() })
}

/// A session as another one is told of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Named {
    pub agent: String,
    pub id: String,
    /// what names the session where it is shown
    pub name: Option<String>,
    /// the handle its parent gave it
    pub handle: Option<String>,
}

impl Named {
    pub fn to_json(&self) -> Value {
        json!({"agent": self.agent, "id": self.id, "name": self.name, "handle": self.handle})
    }

    /// Its handle, or else its name.
    pub fn label(&self) -> &str {
        let name = self.handle.as_deref().or(self.name.as_deref());
        name.unwrap_or(&self.id)
    }
}

/// The session whose agent sent another session a message, as the one that
/// receives it is told of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sender {
    pub agent: String,
    pub id: String,
    /// what names the session where it is shown
    pub name: Option<String>,
    pub relation: Relation,
}

/// What the session that sent a message is to the one that receives it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Relation {
    /// it started the receiver
    Parent,
    /// the receiver started it
    Child,
    /// the same session started both
    Sibling,
    Other,
}

impl Relation {
    pub fn as_str(self) -> &'static str {
        match self {
            Relation::Parent => "parent",
            Relation::Child => "child",
            Relation::Sibling => "sibling",
            Relation::Other => "other",
        }
    }
}

impl Sender {
    pub fn to_json(&self) -> Value {
        json!({
            "agent": self.agent,
            "id": self.id,
            "name": self.name,
            "relation": self.relation.as_str(),
        })
    }
}

/// A message a session's agent sent, with the session it went to as
/// `(agent, id)`.
pub type SentMessage = ((String, String), MessageRow);

/// A message named by its session: `(agent, session, message)`.
pub type MessageKey = (String, String, i64);

/// A message being typed, as `(agent, session, message, typed_at)`.
pub type TypingMessage = (String, String, i64, DateTime<Utc>);

/// The state a message moves to, with what changes with it.
#[derive(Debug, Clone, Copy, Default)]
pub struct MessageChange<'a> {
    pub state: &'a str,
    /// why it waits; `None` clears it
    pub held: Option<&'a str>,
    /// a new route, or `None` to keep it
    pub route: Option<&'a str>,
    /// the run it is typed into
    pub run: Option<&'a str>,
}

/// What deleting a message came to.
#[derive(Debug, Clone, PartialEq)]
pub enum Deleted {
    /// deleted, with the event that announces it
    Yes(i64, Box<MessageRow>),
    /// the agent had received it already
    Delivered,
    /// no such message in the session
    Missing,
}

/// The start of the `local_id` of a run's first task when Pinrail types
/// it as a message, followed by the run's id.
pub const FIRST_TASK: &str = "first-task-";

const COLUMNS: &str =
    "id, text, sent_by, sent_at, delivered_at, state, route, held, from_agent, from_session";

fn row_to_message(row: &rusqlite::Row<'_>) -> rusqlite::Result<MessageRow> {
    let time = |s: String| parse_datetime(&s).unwrap_or_default();
    Ok(MessageRow {
        id: row.get(0)?,
        text: row.get(1)?,
        sent_by: row.get(2)?,
        sent_at: time(row.get(3)?),
        delivered_at: row.get::<_, Option<String>>(4)?.map(time),
        state: row.get(5)?,
        route: row.get(6)?,
        held: row.get(7)?,
        from: row.get::<_, Option<String>>(8)?.zip(row.get(9)?),
    })
}

/// Claims the session's queued messages for the status reported at `at`,
/// oldest first, with those whose claim lapsed: the CLI prints them, then
/// acknowledges them.
pub(super) fn claim(
    conn: &Connection,
    agent: &str,
    id: &str,
    at: DateTime<Utc>,
) -> rusqlite::Result<Vec<MessageRow>> {
    let mut stmt = conn.prepare(&format!(
        "UPDATE session_messages SET state = 'claimed', claimed_at = ?3, attempts = attempts + 1
         WHERE agent = ?1 AND session = ?2
           AND (state = 'queued' OR (state = 'claimed' AND claimed_at < ?4))
         RETURNING {COLUMNS}"
    ))?;
    let mut messages = stmt
        .query_map(
            params![
                agent,
                id,
                crate::reviews::iso(at),
                crate::reviews::iso(at - CLAIM_FOR)
            ],
            row_to_message,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    messages.sort_by_key(|m| m.id);
    Ok(messages)
}

impl Db {
    /// The session `from`, as the sender of a message to the session `to`,
    /// both as `(agent, id)`.
    pub fn sender(&self, from: &(String, String), to: (&str, &str)) -> rusqlite::Result<Sender> {
        let to = (to.0.to_string(), to.1.to_string());
        let sender = self.session_parent(&from.0, &from.1)?;
        let receiver = self.session_parent(&to.0, &to.1)?;
        let relation = if receiver.as_ref() == Some(from) {
            Relation::Parent
        } else if sender.as_ref() == Some(&to) {
            Relation::Child
        } else if sender.is_some() && sender == receiver && *from != to {
            Relation::Sibling
        } else {
            Relation::Other
        };
        Ok(Sender {
            agent: from.0.clone(),
            id: from.1.clone(),
            name: self.session_label(&from.0, &from.1)?,
            relation,
        })
    }

    /// Queues a message to the agent, as the session's activity, with the
    /// event that announces it; `None` for a session that does not exist.
    /// A message sent again with the `local_id` of one already queued is
    /// that message, without an event. `copy_of` is the message it copies,
    /// for one sent to a session and the agents under it.
    #[allow(clippy::too_many_arguments)]
    pub fn add_message(
        &self,
        agent: &str,
        id: &str,
        text: &str,
        sent_by: &str,
        from: Option<&(String, String)>,
        local_id: Option<&str>,
        route: &str,
        copy_of: Option<i64>,
    ) -> rusqlite::Result<Option<(MessageRow, Option<i64>)>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let now = Utc::now();
        if let Some(local_id) = local_id {
            let earlier = tx
                .query_row(
                    &format!(
                        "SELECT {COLUMNS} FROM session_messages
                         WHERE agent = ?1 AND session = ?2 AND local_id = ?3"
                    ),
                    params![agent, id, local_id],
                    row_to_message,
                )
                .optional()?;
            if let Some(earlier) = earlier {
                return Ok(Some((earlier, None)));
            }
        }
        let changed = tx.execute(
            // the person messaged it, so it shows from now on
            "UPDATE sessions SET last_at = MAX(last_at, ?3), hidden = 0 WHERE agent = ?1 AND id = ?2",
            params![agent, id, activity(now)],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        // a parent is told what the person writes to an agent it started,
        // but for its first task and a copy, which the message copied names
        let first_task = local_id.is_some_and(|id| id.starts_with(FIRST_TASK));
        let told = from.is_some() || copy_of.is_some() || first_task;
        tx.execute(
            "INSERT INTO session_messages
               (agent, session, text, sent_by, sent_at, local_id, route, from_agent, from_session,
                copy_of, parent_told, id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11,
               1 + MAX((SELECT COALESCE(MAX(id), 0) FROM session_messages),
                       (SELECT COALESCE(MAX(id), 0) FROM withdrawn_messages)))",
            params![
                agent,
                id,
                text,
                sent_by,
                crate::reviews::iso(now),
                local_id,
                route,
                from.map(|f| &f.0),
                from.map(|f| &f.1),
                copy_of,
                told
            ],
        )?;
        let message = MessageRow {
            id: tx.last_insert_rowid(),
            text: text.to_string(),
            sent_by: sent_by.to_string(),
            sent_at: parse_datetime(&crate::reviews::iso(now)).unwrap_or(now),
            delivered_at: None,
            state: "queued".to_string(),
            route: Some(route.to_string()),
            held: None,
            from: from.cloned(),
        };
        let event_id = session_event(
            &tx,
            id,
            crate::events::SESSION_MESSAGE_SENT,
            EventActor::person(Some(sent_by)),
            &message_notice(agent, id, &message),
        )?;
        tx.commit()?;
        Ok(Some((message, Some(event_id))))
    }

    /// The sessions that got a copy of the message.
    pub fn copies(&self, message: i64) -> rusqlite::Result<Vec<Named>> {
        let conn = self.read();
        let mut stmt = conn.prepare_cached(
            "SELECT agent, session FROM session_messages WHERE copy_of = ?1 ORDER BY id",
        )?;
        let sessions = stmt
            .query_map([message], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        drop(conn);
        sessions.iter().map(|session| self.named(session)).collect()
    }

    /// The person's messages to the agents the session started that the
    /// session was not told of yet, oldest first, each with its session.
    pub fn untold_messages(
        &self,
        parent: &(String, String),
    ) -> rusqlite::Result<Vec<(Named, MessageRow)>> {
        let mut untold = Vec::new();
        for child in self.child_sessions(parent)? {
            let messages = {
                let conn = self.read();
                let mut stmt = conn.prepare_cached(&format!(
                    "SELECT {COLUMNS} FROM session_messages
                     WHERE agent = ?1 AND session = ?2 AND parent_told = 0"
                ))?;
                stmt.query_map(params![child.0, child.1], row_to_message)?
                    .collect::<rusqlite::Result<Vec<_>>>()?
            };
            if messages.is_empty() {
                continue;
            }
            let named = self.named(&child)?;
            untold.extend(messages.into_iter().map(|m| (named.clone(), m)));
        }
        untold.sort_by_key(|(_, m)| m.id);
        Ok(untold)
    }

    /// Records that the session was told of the messages `ids` to the
    /// agents it started.
    pub fn parent_told(&self, parent: &(String, String), ids: &[i64]) -> rusqlite::Result<()> {
        let children = self.child_sessions(parent)?;
        let conn = self.conn();
        for id in ids {
            for child in &children {
                conn.execute(
                    "UPDATE session_messages SET parent_told = 1
                     WHERE id = ?1 AND agent = ?2 AND session = ?3",
                    params![id, child.0, child.1],
                )?;
            }
        }
        Ok(())
    }

    /// Delivers the claimed messages of the session among `ids` at `at`,
    /// as the CLI acknowledges that it printed them, with the event that
    /// announces them; none when they were delivered already, or are not
    /// the session's.
    pub fn acknowledge_messages(
        &self,
        agent: &str,
        id: &str,
        ids: &[i64],
        at: DateTime<Utc>,
    ) -> rusqlite::Result<Option<(Vec<MessageRow>, i64)>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let mut delivered = Vec::new();
        for message in ids {
            let row = tx
                .query_row(
                    &format!(
                        "UPDATE session_messages SET state = 'delivered', delivered_at = ?4
                         WHERE agent = ?1 AND session = ?2 AND id = ?3 AND state = 'claimed'
                         RETURNING {COLUMNS}"
                    ),
                    params![agent, id, message, crate::reviews::iso(at)],
                    row_to_message,
                )
                .optional()?;
            delivered.extend(row);
        }
        if delivered.is_empty() {
            return Ok(None);
        }
        delivered.sort_by_key(|m| m.id);
        let event_id = session_event(
            &tx,
            id,
            crate::events::SESSION_MESSAGES_DELIVERED,
            EventActor::agent(agent, id),
            &super::sessions::delivered_notice(agent, id, &delivered),
        )?;
        tx.commit()?;
        Ok(Some((delivered, event_id)))
    }

    /// A message by its id alone, with the session it was sent to, and when
    /// it was withdrawn if it was: its state is then `withdrawn`.
    pub fn find_message(
        &self,
        message: i64,
    ) -> rusqlite::Result<Option<(SentMessage, Option<String>)>> {
        let conn = self.read();
        let sent = conn
            .query_row(
                &format!("SELECT {COLUMNS}, agent, session FROM session_messages WHERE id = ?1"),
                [message],
                |r| Ok(((r.get("agent")?, r.get("session")?), row_to_message(r)?)),
            )
            .optional()?;
        if let Some(sent) = sent {
            return Ok(Some((sent, None)));
        }
        conn.query_row(
            "SELECT id, text, sent_by, sent_at, NULL, 'withdrawn', NULL, NULL,
                    from_agent, from_session, agent, session, withdrawn_at
             FROM withdrawn_messages WHERE id = ?1",
            [message],
            |r| {
                let to = (r.get("agent")?, r.get("session")?);
                Ok(((to, row_to_message(r)?), r.get("withdrawn_at")?))
            },
        )
        .optional()
    }

    /// Deletes a message no status has handed to the agent yet.
    pub fn delete_message(&self, agent: &str, id: &str, message: i64) -> rusqlite::Result<Deleted> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let deleted = tx
            .query_row(
                &format!(
                    "DELETE FROM session_messages
                     WHERE agent = ?1 AND session = ?2 AND id = ?3
                       AND state IN ('queued', 'unconfirmed')
                     RETURNING {COLUMNS}"
                ),
                params![agent, id, message],
                row_to_message,
            )
            .optional()?;
        let Some(deleted) = deleted else {
            let delivered = tx
                .query_row(
                    "SELECT 1 FROM session_messages WHERE agent = ?1 AND session = ?2 AND id = ?3",
                    params![agent, id, message],
                    |_| Ok(()),
                )
                .optional()?;
            return Ok(if delivered.is_some() {
                Deleted::Delivered
            } else {
                Deleted::Missing
            });
        };
        tx.execute(
            "INSERT INTO withdrawn_messages
               (id, agent, session, text, sent_by, sent_at, from_agent, from_session, withdrawn_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                deleted.id,
                agent,
                id,
                deleted.text,
                deleted.sent_by,
                crate::reviews::iso(deleted.sent_at),
                deleted.from.as_ref().map(|f| &f.0),
                deleted.from.as_ref().map(|f| &f.1),
                crate::reviews::iso(Utc::now())
            ],
        )?;
        let event_id = session_event(
            &tx,
            id,
            crate::events::SESSION_MESSAGE_DELETED,
            EventActor::person(Some("person")),
            &message_notice(agent, id, &deleted),
        )?;
        tx.commit()?;
        Ok(Deleted::Yes(event_id, Box::new(deleted)))
    }

    /// The session's messages that wait, oldest first, to be typed into its
    /// run's terminal: those sent to be typed, and those the queue still
    /// holds, sent while nothing ran the session or moved there since.
    pub fn messages_to_type(&self, agent: &str, id: &str) -> rusqlite::Result<Vec<MessageRow>> {
        let conn = self.read();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM session_messages
             WHERE agent = ?1 AND session = ?2 AND state = 'queued'
             ORDER BY id"
        ))?;
        stmt.query_map(params![agent, id], row_to_message)?
            .collect()
    }

    /// Whether a message to the session has been typed and waits for its
    /// prompt to confirm it.
    pub fn typing(&self, agent: &str, id: &str) -> rusqlite::Result<bool> {
        self.read().query_row(
            "SELECT EXISTS (SELECT 1 FROM session_messages
             WHERE agent = ?1 AND session = ?2 AND state = 'typing')",
            params![agent, id],
            |r| r.get(0),
        )
    }

    /// One of the session's messages.
    pub fn message(
        &self,
        agent: &str,
        id: &str,
        message: i64,
    ) -> rusqlite::Result<Option<MessageRow>> {
        self.read()
            .query_row(
                &format!(
                    "SELECT {COLUMNS} FROM session_messages
                     WHERE agent = ?1 AND session = ?2 AND id = ?3"
                ),
                params![agent, id, message],
                row_to_message,
            )
            .optional()
    }

    /// Moves a message to `state` from one of `from`, with why it waits
    /// and, for `typing`, its run and the time it is typed, with the event
    /// that announces it; `None` when it was in none of `from`, as when a
    /// status claimed it meanwhile.
    pub fn move_message(
        &self,
        agent: &str,
        id: &str,
        message: i64,
        from: &[&str],
        to: MessageChange<'_>,
    ) -> rusqlite::Result<Option<(MessageRow, i64)>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let now = crate::reviews::iso(Utc::now());
        let from = from
            .iter()
            .map(|s| format!("'{s}'"))
            .collect::<Vec<_>>()
            .join(", ");
        let moved = tx
            .query_row(
                &format!(
                    "UPDATE session_messages SET
                       state = ?4, held = ?5, route = COALESCE(?6, route),
                       run_id = COALESCE(?7, run_id),
                       typed_at = CASE WHEN ?4 = 'typing' THEN ?8 ELSE typed_at END,
                       attempts = attempts + CASE WHEN ?4 = 'typing' THEN 1 ELSE 0 END,
                       delivered_at = CASE WHEN ?4 = 'delivered' THEN ?8 ELSE delivered_at END
                     WHERE agent = ?1 AND session = ?2 AND id = ?3 AND state IN ({from})
                     RETURNING {COLUMNS}"
                ),
                params![agent, id, message, to.state, to.held, to.route, to.run, now],
                row_to_message,
            )
            .optional()?;
        let Some(moved) = moved else {
            return Ok(None);
        };
        let event_id = session_event(
            &tx,
            id,
            crate::events::SESSION_MESSAGE_STATE,
            EventActor::System,
            &message_notice(agent, id, &moved),
        )?;
        tx.commit()?;
        Ok(Some((moved, event_id)))
    }

    /// Whether a message other than `except` has been typed into the run.
    pub fn typed_in_run(&self, run: &str, except: i64) -> rusqlite::Result<bool> {
        self.read().query_row(
            "SELECT EXISTS (SELECT 1 FROM session_messages
             WHERE run_id = ?1 AND id <> ?2 AND route = 'type'
               AND state IN ('typing', 'typed', 'unconfirmed', 'delivered'))",
            params![run, except],
            |r| r.get(0),
        )
    }

    /// The messages typed into the session's run and not yet confirmed,
    /// oldest first, which its prompt hook may confirm.
    pub fn typed_messages(&self, agent: &str, id: &str) -> rusqlite::Result<Vec<MessageRow>> {
        let conn = self.read();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM session_messages
             WHERE agent = ?1 AND session = ?2 AND state IN ('typing', 'unconfirmed')
             ORDER BY id"
        ))?;
        stmt.query_map(params![agent, id], row_to_message)?
            .collect()
    }

    /// The messages typed before `before` that no prompt has confirmed
    /// yet.
    pub fn typing_before(&self, before: DateTime<Utc>) -> rusqlite::Result<Vec<TypingMessage>> {
        self.read()
            .prepare(
                "SELECT agent, session, id, typed_at FROM session_messages
                 WHERE state = 'typing' AND typed_at < ?1",
            )?
            .query_map(params![crate::reviews::iso(before)], |r| {
                let typed_at: String = r.get(3)?;
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    parse_datetime(&typed_at).unwrap_or_default(),
                ))
            })?
            .collect()
    }

    /// The messages typed before `before` that no prompt confirmed, and
    /// those to be typed that have waited since before `held_before`, by
    /// session as `(agent, session, message)`.
    pub fn overdue_messages(
        &self,
        before: DateTime<Utc>,
        held_before: DateTime<Utc>,
    ) -> rusqlite::Result<(Vec<MessageKey>, Vec<MessageKey>)> {
        let conn = self.read();
        let query =
            |sql: &str, at: DateTime<Utc>| -> rusqlite::Result<Vec<(String, String, i64)>> {
                conn.prepare(sql)?
                    .query_map(params![crate::reviews::iso(at)], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                    })?
                    .collect()
            };
        Ok((
            query(
                "SELECT agent, session, id FROM session_messages
                 WHERE state = 'typing' AND typed_at < ?1",
                before,
            )?,
            query(
                "SELECT agent, session, id FROM session_messages
                 WHERE route = 'type' AND state = 'queued' AND sent_at < ?1",
                held_before,
            )?,
        ))
    }

    /// The session's messages, oldest first.
    /// The messages the agent of `(agent, id)` sent other sessions, oldest
    /// first, each with the session it went to. The first task of a run it
    /// started is not one of them, even when Pinrail types it as a message:
    /// the run already shows it.
    pub fn sent_messages(&self, agent: &str, id: &str) -> rusqlite::Result<Vec<SentMessage>> {
        let conn = self.read();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS}, agent, session FROM session_messages
             WHERE from_agent = ?1 AND from_session = ?2
               AND (local_id IS NULL OR local_id NOT LIKE ?3 || '%')
             ORDER BY id"
        ))?;
        let to = COLUMNS.split(',').count();
        stmt.query_map(params![agent, id, FIRST_TASK], |r| {
            Ok(((r.get(to)?, r.get(to + 1)?), row_to_message(r)?))
        })?
        .collect()
    }

    pub fn messages(&self, agent: &str, id: &str) -> rusqlite::Result<Vec<MessageRow>> {
        let conn = self.read();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM session_messages
             WHERE agent = ?1 AND session = ?2 ORDER BY id"
        ))?;
        stmt.query_map(params![agent, id], row_to_message)?
            .collect()
    }
}
