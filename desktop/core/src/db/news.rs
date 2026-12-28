//! What happened in a session that another session waits to hear of, read
//! from the events: a stage that ended, a note, something that waits for the
//! person, a turn that ended, or the agent's exit.

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

use super::Db;
use super::events::Event;
use crate::events as e;

/// The news of one session, oldest first, and the last event read for it.
#[derive(Debug, Clone)]
pub struct SessionNews {
    pub news: Vec<Value>,
    pub event: i64,
}

impl Db {
    /// The sessions that `parent` started, as agent and id. A session's
    /// parent is that of its first run.
    pub fn child_sessions(
        &self,
        parent: &(String, String),
    ) -> rusqlite::Result<Vec<(String, String)>> {
        self.read()
            .prepare_cached(
                "SELECT DISTINCT b.agent, b.session
                 FROM run_parents rp JOIN run_sessions b ON b.run_id = rp.run_id
                 WHERE rp.agent = ?1 AND rp.session = ?2
                   AND b.run_id = (SELECT f.run_id FROM run_sessions f
                     WHERE f.agent = b.agent AND f.session = b.session
                     ORDER BY f.bound_at LIMIT 1)
                 ORDER BY b.bound_at",
            )?
            .query_map(params![parent.0, parent.1], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect()
    }

    /// The handle that `parent` gave the session `session`, by Pinrail's id.
    pub fn handle_of(
        &self,
        parent: &(String, String),
        session: &str,
    ) -> rusqlite::Result<Option<String>> {
        self.read()
            .query_row(
                "SELECT handle FROM session_handles
                 WHERE session = ?1 AND parent_agent = ?2 AND parent_session = ?3",
                params![session, parent.0, parent.1],
                |r| r.get(0),
            )
            .optional()
    }

    /// The session with the names it goes by.
    pub fn named(&self, session: &(String, String)) -> rusqlite::Result<super::Named> {
        let handle = self
            .read()
            .query_row(
                "SELECT handle FROM session_handles WHERE agent = ?1 AND session = ?2",
                params![session.0, session.1],
                |r| r.get(0),
            )
            .optional()?;
        Ok(super::Named {
            agent: session.0.clone(),
            id: session.1.clone(),
            name: self.session_label(&session.0, &session.1)?,
            handle,
        })
    }

    /// The sessions under `session` that Pinrail runs: those it started,
    /// those they started, and so on.
    pub fn running_under(
        &self,
        session: &(String, String),
    ) -> rusqlite::Result<Vec<(String, String)>> {
        let mut running = Vec::new();
        let mut seen = std::collections::HashSet::from([session.clone()]);
        let mut next = std::collections::VecDeque::from([session.clone()]);
        while let Some(parent) = next.pop_front() {
            for child in self.child_sessions(&parent)? {
                if !seen.insert(child.clone()) {
                    continue;
                }
                let runs: bool = self.read().query_row(
                    "SELECT EXISTS (SELECT 1 FROM run_sessions b JOIN runs r ON r.id = b.run_id
                       WHERE b.agent = ?1 AND b.session = ?2 AND b.unbound_at IS NULL
                         AND r.state != 'ended')",
                    params![child.0, child.1],
                    |r| r.get(0),
                )?;
                if runs {
                    running.push(child.clone());
                }
                next.push_back(child);
            }
        }
        Ok(running)
    }

    /// Whether the session's agent runs, or may: it has a live run, or was
    /// started outside Pinrail and has not stopped.
    pub fn session_runs(&self, session: &str) -> rusqlite::Result<bool> {
        self.read().query_row(
            "SELECT CASE
               WHEN EXISTS (SELECT 1 FROM run_sessions b JOIN runs r ON r.id = b.run_id
                 WHERE b.session = ?1 AND b.unbound_at IS NULL AND r.state != 'ended') THEN 1
               ELSE COALESCE((SELECT state != 'stopped' FROM session_presence
                                WHERE session = ?1),
                             NOT EXISTS (SELECT 1 FROM run_sessions WHERE session = ?1))
             END",
            params![session],
            |r| r.get(0),
        )
    }

    /// Counts the news of `session` for `waiter` from now on, unless it is
    /// counted already.
    pub fn follow_news(&self, waiter: &str, session: &str) -> rusqlite::Result<()> {
        self.conn().execute(
            "INSERT INTO session_news (waiter, session, event_id)
             VALUES (?1, ?2, COALESCE((SELECT MAX(id) FROM events), 0))
             ON CONFLICT DO NOTHING",
            params![waiter, session],
        )?;
        Ok(())
    }

    /// Records that `waiter` was told of the news of `session` up to
    /// `event`.
    pub fn news_told(&self, waiter: &str, session: &str, event: i64) -> rusqlite::Result<()> {
        self.conn().execute(
            "INSERT INTO session_news (waiter, session, event_id) VALUES (?1, ?2, ?3)
             ON CONFLICT (waiter, session)
             DO UPDATE SET event_id = MAX(event_id, excluded.event_id)",
            params![waiter, session, event],
        )?;
        Ok(())
    }

    /// The news of `session` that `waiter` was not told of, all of it when
    /// it was told of none.
    pub fn session_news(&self, waiter: &str, session: &str) -> rusqlite::Result<SessionNews> {
        let after: i64 = self
            .read()
            .query_row(
                "SELECT event_id FROM session_news WHERE waiter = ?1 AND session = ?2",
                params![waiter, session],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let kinds = [
            e::SESSION_STATUS,
            e::SESSION_PRESENCE,
            e::SESSION_TURN,
            e::RUN_ENDED,
        ]
        .map(|kind| format!("'{kind}'"))
        .join(", ");
        let mut events = self.events_where(
            &format!("e.session_id = ?1 AND e.kind IN ({kinds})"),
            session,
            after,
            usize::MAX >> 1,
        )?;
        events.extend(self.events_where(
            &format!(
                "e.kind = '{}' AND e.review_id IN (SELECT id FROM reviews WHERE session = ?1
                   AND requested_by = (SELECT agent FROM sessions WHERE id = ?1))",
                e::CREATED
            ),
            session,
            after,
            usize::MAX >> 1,
        )?);
        events.sort_by_key(|event| event.id);
        let last_of = |kind: &str| events.iter().rev().find(|e| e.kind == kind).map(|e| e.id);
        let (last_turn, last_presence) = (last_of(e::SESSION_TURN), last_of(e::SESSION_PRESENCE));
        let conn = self.read();
        let mut news = Vec::new();
        for event in &events {
            let piece = match event.kind.as_str() {
                e::SESSION_STATUS => status_news(&conn, event)?,
                e::CREATED => review_news(&conn, event)?,
                // several turns that ended are news once
                e::SESSION_TURN if Some(event.id) == last_turn => {
                    match event.attrs["end_kind"].as_str() {
                        Some(end @ ("done" | "failed")) => {
                            Some(json!({"kind": "turn", "end": end}))
                        }
                        _ => None,
                    }
                }
                // what the agent waits for now, not what it waited for
                e::SESSION_PRESENCE if Some(event.id) == last_presence => {
                    presence_news(&conn, event, session)?
                }
                e::RUN_ENDED => run_news(event, waiter),
                _ => None,
            };
            if let Some(mut piece) = piece {
                piece["event"] = json!(event.id);
                piece["at"] = json!(crate::reviews::iso(event.at));
                news.push(piece);
            }
        }
        Ok(SessionNews {
            news,
            event: events.last().map_or(after, |event| event.id),
        })
    }
}

/// A note, or the stage that a status ended: with `--done`, or by starting
/// the next one.
fn status_news(conn: &Connection, event: &Event) -> rusqlite::Result<Option<Value>> {
    let status = &event.attrs["status"];
    let (Some(id), Some(kind)) = (status["id"].as_i64(), status["kind"].as_str()) else {
        return Ok(None);
    };
    if kind == "note" {
        // the event leaves out a note's text
        let text: Option<String> = conn
            .query_row(
                "SELECT text FROM session_statuses WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        return Ok(text.map(|text| json!({"kind": "note", "text": text})));
    }
    if kind != "start" && kind != "done" {
        return Ok(None);
    }
    // what came before it, newest first, back to the stage's start
    let mut before = conn.prepare_cached(
        "SELECT b.kind, b.text FROM session_statuses b
         JOIN session_statuses s ON s.agent = b.agent AND s.session = b.session
         WHERE s.id = ?1 AND b.id < s.id AND b.kind <> 'note' ORDER BY b.id DESC",
    )?;
    let mut rows = before.query(params![id])?;
    let mut last = (kind == "done").then(|| status["text"].clone());
    let mut stage = None;
    while let Some(row) = rows.next()? {
        let (kind, text): (String, String) = (row.get(0)?, row.get(1)?);
        match kind.as_str() {
            "start" => {
                stage = Some(text);
                break;
            }
            "done" => break,
            _ => {
                last.get_or_insert_with(|| json!(text));
            }
        }
    }
    if stage.is_none() && kind == "start" {
        return Ok(None);
    }
    Ok(Some(json!({
        "kind": "stage", "stage": stage, "done": kind == "done", "text": last,
    })))
}

/// A question or a review, while it waits for the person.
fn review_news(conn: &Connection, event: &Event) -> rusqlite::Result<Option<Value>> {
    conn.query_row(
        "SELECT id, kind, title FROM reviews WHERE id = ?1 AND ended_at IS NULL",
        params![event.review_id],
        |r| {
            Ok(json!({
                "kind": "waiting",
                "review": {
                    "id": r.get::<_, String>(0)?,
                    "kind": r.get::<_, String>(1)?,
                    "title": r.get::<_, String>(2)?,
                },
            }))
        },
    )
    .optional()
}

/// The agent waiting in its terminal, for a permission or an answer; or,
/// for a session with no run, whose end would say it, that it stopped.
fn presence_news(
    conn: &Connection,
    event: &Event,
    session: &str,
) -> rusqlite::Result<Option<Value>> {
    let presence = &event.attrs["presence"];
    Ok(match presence["state"].as_str() {
        Some("needs_input") => Some(json!({"kind": "waiting", "wait": presence["wait"]})),
        Some("stopped") => {
            let has_run: bool = conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM run_sessions WHERE session = ?1)",
                params![session],
                |r| r.get(0),
            )?;
            (!has_run).then(|| {
                json!({"kind": "ended", "reason": presence["stop_reason"],
                       "exit_code": null, "exit_signal": null})
            })
        }
        _ => None,
    })
}

/// The end of the session's run, unless `waiter` stopped it itself.
fn run_news(event: &Event, waiter: &str) -> Option<Value> {
    let run = &event.attrs["run"];
    (run["stopped_by"]["id"] != waiter).then(|| {
        json!({"kind": "ended", "reason": event.attrs["reason"],
               "exit_code": run["exit_code"], "exit_signal": run["exit_signal"]})
    })
}
