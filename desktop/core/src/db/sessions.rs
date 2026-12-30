//! An agent's sessions: a row for each session Pinrail knows, by an id of
//! Pinrail's own, `ses_` and a ULID, with the agent's own id for it once
//! the agent reported it; kept in step with the reviews that name it, and
//! the statuses the agent reported, oldest first.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use serde_json::{Map, Value, json};

use super::Db;
use super::events::{EventActor, session_event};
use super::messages::MessageRow;
use crate::attachments::ReviewAttachment;
use crate::reviews::parse_datetime;

/// The repository a chat's agent works in, and the one it moves to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatRepo {
    pub repo: String,
    /// the branch
    pub reference: Option<String>,
    pub folder: String,
    /// whether the person chose to keep the session as a chat
    pub kept: bool,
}

impl ChatRepo {
    pub fn to_json(&self) -> Value {
        json!({
            "repo": self.repo,
            "ref": self.reference,
            "folder": self.folder,
            "kept": self.kept,
        })
    }
}

/// What pinning or unpinning a session did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pinned {
    /// pinned or unpinned, with the event's id
    Changed(i64),
    /// no such session
    Missing,
    /// the session is archived, and is not pinned
    Archived,
}

/// One session, with what its questions and reviews hold and wait for.
#[derive(Debug, Clone, PartialEq)]
pub struct SessionRow {
    pub agent: String,
    /// Pinrail's id for the session, `ses_` and a ULID
    pub id: String,
    /// the agent's own id for the session, once the agent reported it
    pub agent_session: Option<String>,
    /// the project, the branch and the folder the agent last reported
    pub repo: Option<String>,
    pub reference: Option<String>,
    pub folder: Option<String>,
    pub first_at: DateTime<Utc>,
    pub last_at: DateTime<Utc>,
    pub questions: usize,
    pub reviews: usize,
    pub waiting_questions: usize,
    pub waiting_reviews: usize,
    /// what the agent last said it is doing
    pub status: Option<StatusRow>,
    /// the stage the agent last said it started
    pub title: Option<String>,
    /// the name the person gave the session, if they did
    pub name: Option<String>,
    /// the name Pinrail derives from the session's id, such as Happy
    /// Hydrogen, and the atomic number of its element
    pub generated_name: String,
    pub element: u32,
    /// when the session was archived, if it is
    pub archived_at: Option<DateTime<Utc>>,
    /// when the person pinned the session, if they did
    pub pinned_at: Option<DateTime<Utc>>,
    /// whether it is a chat: it has no repository, and its folder is one
    /// Pinrail made for it
    pub chat: bool,
    /// the repository a chat's agent was last seen working in
    pub chat_repo: Option<ChatRepo>,
    /// the project its repository is in
    pub project: Option<super::ProjectRef>,
    /// what its agent's hooks reported, if they ever did
    pub presence: Option<super::PresenceRow>,
    /// the attention it asks of the person: needs_you, finished, working,
    /// idle, stopped or unknown
    pub attention: String,
    /// the session of the agent that started its first run, as `(agent,
    /// id)`, when an agent started it
    pub parent: Option<(String, String)>,
    /// the server its latest run is on, or `None` on this computer
    pub host: Option<String>,
    /// how its latest run ended: `reason`, `exit_code` and `exit_signal`;
    /// `None` while it runs, or when Pinrail never ran the session
    pub run_end: Option<Value>,
}

/// What a status says: a step of the agent's work, the start of a task,
/// which names it, the end of the agent's work, or a note, a Markdown
/// message that only informs the person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatusKind {
    Step,
    Start,
    Done,
    Note,
}

impl StatusKind {
    pub fn as_str(self) -> &'static str {
        match self {
            StatusKind::Step => "step",
            StatusKind::Start => "start",
            StatusKind::Done => "done",
            StatusKind::Note => "note",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "step" => Some(StatusKind::Step),
            "start" => Some(StatusKind::Start),
            "done" => Some(StatusKind::Done),
            "note" => Some(StatusKind::Note),
            _ => None,
        }
    }
}

/// The stage open in a session. A note neither starts nor ends a stage, and
/// a status after the end says the agent is working on it again.
fn open_stage(conn: &Connection, agent: &str, id: &str) -> rusqlite::Result<Option<OpenStage>> {
    let latest: Option<String> = conn
        .query_row(
            "SELECT kind FROM session_statuses
             WHERE agent = ?1 AND session = ?2 AND kind <> 'note'
             ORDER BY id DESC LIMIT 1",
            params![agent, id],
            |row| row.get(0),
        )
        .optional()?;
    if latest.as_deref() == Some(StatusKind::Done.as_str()) {
        return Ok(None);
    }
    conn.query_row(
        "SELECT text, created_at FROM session_statuses
         WHERE agent = ?1 AND session = ?2 AND kind = 'start'
         ORDER BY id DESC LIMIT 1",
        params![agent, id],
        |row| {
            let at: String = row.get(1)?;
            Ok(OpenStage {
                text: row.get(0)?,
                at: parse_datetime(&at).unwrap_or_else(Utc::now),
            })
        },
    )
    .optional()
}

/// What an agent said it is doing, with `pinrail status`.
#[derive(Debug, Clone, PartialEq)]
pub struct StatusRow {
    pub id: i64,
    pub text: String,
    pub kind: StatusKind,
    pub at: DateTime<Utc>,
    /// the files a note carries, by name
    pub attachments: Vec<ReviewAttachment>,
}

impl StatusRow {
    pub fn to_json(&self) -> Value {
        let mut json = json!({
            "id": self.id,
            "text": self.text,
            "kind": self.kind.as_str(),
            "at": crate::reviews::iso(self.at),
        });
        if self.kind == StatusKind::Note {
            json["attachments"] = self
                .attachments
                .iter()
                .map(|a| json!({ "name": a.name, "size": a.size, "media_type": a.media_type }))
                .collect();
        }
        json
    }
}

/// The session and its new status, as a `session_status` notice carries
/// them. A note's Markdown is left out: the thread reads it.
pub fn status_notice(agent: &str, id: &str, status: &StatusRow) -> Value {
    let mut status = status.to_json();
    if status["kind"] == "note" {
        status["text"] = json!("");
    }
    json!({ "agent": agent, "id": id, "status": status })
}

/// The session and the messages a status handed to the agent, as a
/// `session_messages_delivered` notice carries them.
pub fn delivered_notice(agent: &str, id: &str, messages: &[MessageRow]) -> Value {
    let messages: Vec<Value> = messages.iter().map(MessageRow::to_json).collect();
    json!({ "agent": agent, "id": id, "messages": messages })
}

/// A status as it was recorded: the status and its event, and the
/// person's messages it claimed for the agent.
#[derive(Debug, Clone)]
pub struct Added {
    pub status: StatusRow,
    pub event_id: i64,
    pub messages: Vec<MessageRow>,
    /// the stage open once the status is recorded
    pub stage: Option<OpenStage>,
}

/// The stage an agent is in: the newest it started, unless it has reported
/// that it finished since.
#[derive(Debug, Clone)]
pub struct OpenStage {
    pub text: String,
    pub at: DateTime<Utc>,
}

impl OpenStage {
    pub fn to_json(&self) -> Value {
        json!({ "text": self.text, "at": crate::reviews::iso(self.at) })
    }
}

/// A stage an agent started, as a search finds it: the start status and
/// its session.
#[derive(Debug, Clone)]
pub struct StageRow {
    pub id: i64,
    pub agent: String,
    pub session: String,
    pub text: String,
    pub at: DateTime<Utc>,
    pub repo: Option<String>,
}

impl StageRow {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "agent": self.agent,
            "session": self.session,
            "text": self.text,
            "at": crate::reviews::iso(self.at),
            "repo": self.repo,
        })
    }
}

/// Which sessions a listing gives.
#[derive(Debug, Clone, Default)]
pub struct SessionFilters {
    pub agent: Option<String>,
    pub repo: Option<String>,
    /// only the sessions in the repositories of this project, by its id
    pub project: Option<String>,
    /// only the sessions in the repositories of this workspace, by its id,
    /// and those in no repository
    pub workspace: Option<String>,
    /// words found in the agent, the session id, its name or a title in the
    /// session
    pub text: Option<String>,
    /// only the sessions named after this element, by its atomic number
    pub element: Option<u32>,
    /// only the sessions this session started, as `(agent, id)`
    pub parent: Option<(String, String)>,
    /// with `parent`, also the sessions those started, at any depth
    pub nested: bool,
    /// only sessions with something waiting for the person
    pub waiting: bool,
    /// only sessions whose agent runs in Pinrail's terminal host
    pub running: bool,
    /// only sessions that ask one of these attentions of the person
    pub attention: Vec<String>,
    /// those that need the person first, then those finished unseen,
    /// working, idle and the rest, rather than waiting first then newest
    pub priority: bool,
    /// the archived sessions too, which a listing leaves out otherwise
    pub include_archived: bool,
    pub limit: usize,
    pub offset: usize,
}

/// A session's latest activity, as every time is stored: to the
/// microsecond, which orders the sessions where two requests in a row can
/// share a millisecond.
pub(super) fn activity(at: DateTime<Utc>) -> String {
    crate::reviews::iso(at)
}

/// Keeps a session that works in the repository `inside` there, when
/// `origin` comes from a checkout nested in one of that repository, such as
/// a clone in a `vendor` folder: puts the session's own repository, branch
/// and folder in `origin`. `inside` is what the CLI found; it leaves it out
/// for a repository the agent named itself.
pub(super) fn stay(
    conn: &Connection,
    agent: &str,
    id: &str,
    inside: &str,
    origin: &mut Map<String, Value>,
) -> rusqlite::Result<()> {
    let repo = super::repos::name_of("repo_id");
    let place: Option<[Option<String>; 3]> = conn
        .query_row(
            &format!("SELECT {repo}, ref, folder FROM sessions WHERE agent = ?1 AND id = ?2"),
            params![agent, id],
            |r| Ok([r.get(0)?, r.get(1)?, r.get(2)?]),
        )
        .optional()?;
    if let Some(place) = place.filter(|[repo, _, _]| repo.as_deref() == Some(inside)) {
        for (key, value) in ["repo", "ref", "folder"].into_iter().zip(place) {
            match value {
                Some(value) => origin.insert(key.to_string(), Value::String(value)),
                None => origin.remove(key),
            };
        }
    }
    Ok(())
}

/// `origin` as the hooks report it, after [`stay`]. A chat keeps its own
/// folder, and takes no repository: the one it reports is recorded, for the
/// person to move the chat to.
pub(super) fn settled(
    conn: &Connection,
    agent: &str,
    id: &str,
    origin: &Map<String, Value>,
) -> rusqlite::Result<Map<String, Value>> {
    let mut settled = origin.clone();
    if is_chat(conn, agent, id)? {
        record_repo(conn, agent, id, origin)?;
        for key in ["repo", "ref", "folder", "inside"] {
            settled.remove(key);
        }
    } else if let Some(inside) = origin.get("inside").and_then(Value::as_str) {
        stay(conn, agent, id, inside, &mut settled)?;
    }
    Ok(settled)
}

/// Records the repository a chat's agent works in, unless it is in the
/// chat's own folder, or around it, as when the home folder is a repository.
fn record_repo(
    conn: &Connection,
    agent: &str,
    id: &str,
    origin: &Map<String, Value>,
) -> rusqlite::Result<()> {
    let field = |key: &str| {
        let value = origin.get(key).and_then(Value::as_str);
        value.filter(|v| !v.is_empty())
    };
    let (Some(repo), Some(folder)) = (field("repo"), field("folder")) else {
        return Ok(());
    };
    if in_chat_folder(id, folder) {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO chat_repos (agent, session, repo, ref, folder)
         SELECT agent, id, ?3, ?4, ?5 FROM sessions
         WHERE agent = ?1 AND id = ?2
           AND substr(COALESCE(folder, ''), 1, length(?5)) <> ?5
         ON CONFLICT (agent, session) DO UPDATE SET
           repo = excluded.repo, ref = excluded.ref, folder = excluded.folder",
        params![agent, id, repo, field("ref"), folder],
    )?;
    Ok(())
}

/// Why a chat does not move to a folder in its own.
pub const IN_CHAT_FOLDER: &str = "This folder is in the one that Pinrail deletes with the chat. Move the repository to another folder first.";

/// Whether `folder` is the one Pinrail made for the chat `id`, or in it: it
/// is deleted with the session, so the session does not move there. The
/// chat's folder is named by the session's id.
pub fn in_chat_folder(id: &str, folder: &str) -> bool {
    folder.split(['/', '\\']).any(|part| part == id)
}

/// Whether the session is a chat, which has no repository whatever its
/// agent reports.
fn is_chat(conn: &Connection, agent: &str, id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sessions WHERE agent = ?1 AND id = ?2 AND chat = 1)",
        params![agent, id],
        |r| r.get(0),
    )
}

/// Creates the session, or records what it reports now: the project, the
/// branch and the folder it gives, and its activity at `at`. A session
/// known only from its hooks is shown from then on. A folder outside any
/// checkout, such as one a command ran from, is kept only while the
/// session has no folder: it never replaces the session's checkout.
pub(super) fn touch(
    conn: &Connection,
    agent: &str,
    id: &str,
    origin: &Map<String, Value>,
    at: DateTime<Utc>,
) -> rusqlite::Result<()> {
    let origin = settled(conn, agent, id, origin)?;
    let field = |key: &str| origin.get(key).and_then(Value::as_str);
    let repo_id = super::repos::ensure(conn, field("repo"), at)?;
    let folder = field("folder");
    let in_checkout = |f: &&str| pinrail_runtime::checkout::in_checkout(std::path::Path::new(f));
    let checkout = folder.filter(in_checkout);
    let loose = folder.filter(|f| !in_checkout(f));
    conn.execute(
        "INSERT INTO sessions (agent, id, repo_id, ref, folder, first_at, last_at)
         VALUES (?1, ?2, ?3, ?4, COALESCE(?5, ?8), ?6, ?7)
         ON CONFLICT (agent, id) DO UPDATE SET
           repo_id = COALESCE(excluded.repo_id, repo_id),
           ref = COALESCE(excluded.ref, ref),
           folder = COALESCE(?5, folder, ?8),
           last_at = MAX(last_at, excluded.last_at),
           archived_at = NULL,
           hidden = 0",
        params![
            agent,
            id,
            repo_id,
            field("ref"),
            checkout,
            crate::reviews::iso(at),
            activity(at),
            loose,
        ],
    )?;
    Ok(())
}

/// The session the agent names by its own id, by Pinrail's id, if Pinrail
/// knows it.
pub(super) fn find(
    conn: &Connection,
    agent: &str,
    agent_session: &str,
) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT id FROM sessions WHERE agent = ?1 AND agent_session = ?2",
        params![agent, agent_session],
        |r| r.get(0),
    )
    .optional()
}

/// The session the agent names by its own id, by Pinrail's id, created
/// hidden when it is new; and whether it was.
pub(super) fn find_or_create(
    conn: &Connection,
    agent: &str,
    agent_session: &str,
    at: DateTime<Utc>,
) -> rusqlite::Result<(String, bool)> {
    if let Some(id) = find(conn, agent, agent_session)? {
        return Ok((id, false));
    }
    let id = crate::id::next_session();
    conn.execute(
        "INSERT INTO sessions (agent, id, agent_session, first_at, last_at, hidden)
         VALUES (?1, ?2, ?3, ?4, ?5, 1)",
        params![
            agent,
            id,
            agent_session,
            crate::reviews::iso(at),
            activity(at)
        ],
    )?;
    Ok((id, true))
}

/// Shows a session known only from its agent's hooks, from now on: it
/// needs the person, the person messaged it, or it worked on an item.
pub(super) fn reveal(conn: &Connection, agent: &str, id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE sessions SET hidden = 0 WHERE agent = ?1 AND id = ?2 AND hidden = 1",
        params![agent, id],
    )?;
    Ok(())
}

/// Records activity in the session of the review, if it names one.
pub(super) fn touch_review(conn: &Connection, review_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE sessions SET last_at = MAX(last_at, ?1)
         WHERE (agent, id) = (SELECT requested_by, session FROM reviews WHERE id = ?2)",
        params![activity(Utc::now()), review_id],
    )?;
    Ok(())
}

impl Db {
    /// The agents with sessions that began since `since`, the agent with
    /// the most sessions first. Of two agents with as many sessions, the
    /// one used last comes first.
    pub fn agents_by_use(&self, since: DateTime<Utc>) -> rusqlite::Result<Vec<String>> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT agent FROM sessions WHERE first_at >= ?1
             GROUP BY agent ORDER BY COUNT(*) DESC, MAX(last_at) DESC, agent",
        )?;
        stmt.query_map(params![crate::reviews::iso(since)], |r| r.get(0))?
            .collect()
    }

    /// Keeps the session in its repository, as [`stay`] says.
    pub fn stay(
        &self,
        agent: &str,
        id: &str,
        inside: &str,
        origin: &mut Map<String, Value>,
    ) -> rusqlite::Result<()> {
        stay(&self.read(), agent, id, inside, origin)
    }

    /// The session an agent names by its own id, by Pinrail's id: created,
    /// hidden, when Pinrail does not know it yet; and whether it was. A
    /// report sent with a run token resolves through
    /// [`Db::resolve_run_session`] instead.
    pub fn resolve_session(
        &self,
        agent: &str,
        agent_session: &str,
        now: DateTime<Utc>,
    ) -> rusqlite::Result<(String, bool)> {
        find_or_create(&self.conn(), agent, agent_session, now)
    }

    /// Creates a chat in `folder` on `host`, hidden until its run is
    /// recorded.
    pub fn create_chat(
        &self,
        agent: &str,
        id: &str,
        folder: &str,
        host: &str,
        now: DateTime<Utc>,
    ) -> rusqlite::Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO sessions (agent, id, folder, first_at, last_at, hidden, chat)
             VALUES (?1, ?2, ?3, ?4, ?4, 1, 1)",
            params![agent, id, folder, activity(now)],
        )?;
        if host != crate::runtime::LOCAL {
            tx.execute(
                "INSERT INTO chat_folders (session, host_id) VALUES (?1, ?2)",
                params![id, host],
            )?;
        }
        tx.commit()
    }

    /// The chats whose session is gone, however it went, and whose folder
    /// is still on `host`.
    pub fn chats_to_remove(&self, host: &str) -> rusqlite::Result<Vec<String>> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT session FROM chat_folders WHERE host_id = ?1
             AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = chat_folders.session)",
        )?;
        stmt.query_map([host], |r| r.get(0))?.collect()
    }

    /// Records that a chat's folder on its host is gone.
    pub fn chat_removed(&self, session: &str) -> rusqlite::Result<()> {
        self.conn()
            .execute("DELETE FROM chat_folders WHERE session = ?1", [session])?;
        Ok(())
    }

    /// Whether the session is a chat.
    pub fn is_chat(&self, agent: &str, id: &str) -> rusqlite::Result<bool> {
        is_chat(&self.read(), agent, id)
    }

    /// Whether Pinrail knows a session of any agent with Pinrail's `id`.
    pub fn has_session_id(&self, id: &str) -> rusqlite::Result<bool> {
        self.read().query_row(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE id = ?1)",
            params![id],
            |r| r.get(0),
        )
    }

    /// Whether Pinrail knows the session of `agent` with Pinrail's `id`.
    pub fn has_session(&self, agent: &str, id: &str) -> rusqlite::Result<bool> {
        self.read().query_row(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE agent = ?1 AND id = ?2)",
            params![agent, id],
            |r| r.get(0),
        )
    }

    /// Whether the session is archived.
    pub fn is_archived(&self, agent: &str, id: &str) -> rusqlite::Result<bool> {
        self.read().query_row(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE agent = ?1 AND id = ?2 AND archived_at IS NOT NULL)",
            params![agent, id],
            |r| r.get(0),
        )
    }

    /// The session an agent names by its own id, by Pinrail's id, if Pinrail
    /// knows it.
    pub fn find_session(
        &self,
        agent: &str,
        agent_session: &str,
    ) -> rusqlite::Result<Option<String>> {
        find(&self.read(), agent, agent_session)
    }

    /// A session as `(agent, id)`, by Pinrail's id, named by Pinrail's id,
    /// or with its agent by the agent's own id.
    pub fn known_session(
        &self,
        agent: Option<&str>,
        session: &str,
    ) -> rusqlite::Result<Option<(String, String)>> {
        self.read()
            .query_row(
                "SELECT agent, id FROM sessions
                 WHERE (?1 IS NULL OR agent = ?1)
                   AND (id = ?2 OR (?1 IS NOT NULL AND agent_session = ?2))",
                params![agent, session],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
    }

    /// The session an agent names by its own id, among those of any agent,
    /// for a request that does not name its agent: the most recently
    /// active one.
    pub fn find_session_of_any_agent(
        &self,
        agent_session: &str,
    ) -> rusqlite::Result<Option<(String, String)>> {
        self.read()
            .query_row(
                "SELECT agent, id FROM sessions WHERE agent_session = ?1
                 ORDER BY last_at DESC LIMIT 1",
                params![agent_session],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
    }

    /// The sessions that the session started, and those they started in
    /// turn, that are not archived, as `(agent, id)`: each one after the
    /// sessions it started.
    pub fn unarchived_descendants(
        &self,
        agent: &str,
        id: &str,
    ) -> rusqlite::Result<Vec<(String, String)>> {
        let conn = self.read();
        // a session's parent is that of its first run, as the lists show it
        let mut children = conn.prepare(
            "SELECT DISTINCT s.agent, s.id, s.archived_at IS NOT NULL
             FROM run_parents rp
             JOIN run_sessions b ON b.run_id = rp.run_id
             JOIN sessions s ON s.agent = b.agent AND s.id = b.session
             WHERE rp.agent = ?1 AND rp.session = ?2
               AND b.run_id = (SELECT f.run_id FROM run_sessions f
                 JOIN run_parents fp ON fp.run_id = f.run_id
                 WHERE f.agent = s.agent AND f.session = s.id
                 ORDER BY f.bound_at LIMIT 1)",
        )?;
        let mut found = vec![((agent.to_string(), id.to_string()), true)];
        let mut next = 0;
        while next < found.len() {
            let (agent, id) = found[next].0.clone();
            next += 1;
            let rows = children.query_map(params![agent, id], |r| {
                Ok(((r.get(0)?, r.get(1)?), r.get(2)?))
            })?;
            for row in rows {
                let (session, archived): ((String, String), bool) = row?;
                if !found.iter().any(|(known, _)| *known == session) {
                    found.push((session, archived));
                }
            }
        }
        // the session itself is first, and is not one of them
        Ok(found
            .into_iter()
            .skip(1)
            .rev()
            .filter(|(_, archived)| !archived)
            .map(|(session, _)| session)
            .collect())
    }

    /// Archives the session at `at`, keeping an earlier time, or brings it
    /// back with `None`, and records the event: its id, or `None` for a
    /// session that does not exist. `by` is the session whose agent did it,
    /// as `(agent, id)`, rather than the person.
    pub fn set_archived(
        &self,
        agent: &str,
        id: &str,
        at: Option<DateTime<Utc>>,
        by: Option<&(String, String)>,
    ) -> rusqlite::Result<Option<i64>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let changed = tx.execute(
            "UPDATE sessions SET archived_at = CASE WHEN ?3 IS NULL THEN NULL
               ELSE COALESCE(archived_at, ?3) END,
               pinned_at = CASE WHEN ?3 IS NULL THEN pinned_at ELSE NULL END
             WHERE agent = ?1 AND id = ?2",
            params![agent, id, at.map(crate::reviews::iso)],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        if let Some(at) = at {
            super::item_work::release_session_claims(&tx, agent, id, "archived", at)?;
        }
        let kind = if at.is_some() {
            crate::events::SESSION_ARCHIVED
        } else {
            crate::events::SESSION_UNARCHIVED
        };
        let attrs = json!({ "agent": agent, "id": id });
        let actor = match by {
            Some((name, session)) => EventActor::Agent {
                name: name.clone(),
                session: Some(session.clone()),
            },
            None => EventActor::person(Some("person")),
        };
        let event_id = session_event(&tx, id, kind, actor, &attrs)?;
        tx.commit()?;
        Ok(Some(event_id))
    }

    /// Pins the session at `at`, keeping an earlier time, or unpins it with
    /// `None`, and records the event. An archived session is not pinned.
    pub fn set_pinned(
        &self,
        agent: &str,
        id: &str,
        at: Option<DateTime<Utc>>,
    ) -> rusqlite::Result<Pinned> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let archived: Option<bool> = tx
            .query_row(
                "SELECT archived_at IS NOT NULL FROM sessions WHERE agent = ?1 AND id = ?2",
                params![agent, id],
                |r| r.get(0),
            )
            .optional()?;
        match archived {
            None => return Ok(Pinned::Missing),
            Some(true) if at.is_some() => return Ok(Pinned::Archived),
            Some(_) => {}
        }
        tx.execute(
            "UPDATE sessions SET pinned_at = CASE WHEN ?3 IS NULL THEN NULL
               ELSE COALESCE(pinned_at, ?3) END
             WHERE agent = ?1 AND id = ?2",
            params![agent, id, at.map(crate::reviews::iso)],
        )?;
        let kind = if at.is_some() {
            crate::events::SESSION_PINNED
        } else {
            crate::events::SESSION_UNPINNED
        };
        let attrs = json!({ "agent": agent, "id": id });
        let event_id = session_event(&tx, id, kind, EventActor::person(Some("person")), &attrs)?;
        tx.commit()?;
        Ok(Pinned::Changed(event_id))
    }

    /// Renames a session to `name`, the person's, or with `None` gives it
    /// back the name Pinrail gave it. The event's id and what it says: the
    /// session and the person's name for it; `None` when there is no such
    /// session.
    pub fn rename_session(
        &self,
        agent: &str,
        id: &str,
        name: Option<&str>,
    ) -> rusqlite::Result<Option<(i64, Value)>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let changed = tx.execute(
            "UPDATE sessions SET name = ?3 WHERE agent = ?1 AND id = ?2",
            params![agent, id, name],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        let attrs = json!({ "agent": agent, "id": id, "name": name });
        let actor = EventActor::person(Some("person"));
        let event_id = session_event(&tx, id, crate::events::SESSION_RENAMED, actor, &attrs)?;
        tx.commit()?;
        Ok(Some((event_id, attrs)))
    }

    /// Moves the session to `folder`, the one the person chose to resume
    /// it in when its own was gone.
    pub fn set_session_folder(&self, agent: &str, id: &str, folder: &str) -> rusqlite::Result<()> {
        self.conn().execute(
            "UPDATE sessions SET folder = ?3, chat = 0 WHERE agent = ?1 AND id = ?2",
            params![agent, id, folder],
        )?;
        Ok(())
    }

    /// Moves a chat to the repository `to` names, or with `None` records
    /// that the person keeps it as a chat. The event's id; `None` when
    /// there is no such chat.
    pub fn move_chat(
        &self,
        agent: &str,
        id: &str,
        to: Option<&ChatRepo>,
    ) -> rusqlite::Result<Option<i64>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if !is_chat(&tx, agent, id)? {
            return Ok(None);
        }
        if let Some(to) = to {
            let repo_id = super::repos::ensure(&tx, Some(&to.repo), Utc::now())?;
            tx.execute(
                "UPDATE sessions SET chat = 0, repo_id = ?3, ref = ?4, folder = ?5
                 WHERE agent = ?1 AND id = ?2",
                params![agent, id, repo_id, to.reference, to.folder],
            )?;
            tx.execute(
                "DELETE FROM chat_repos WHERE agent = ?1 AND session = ?2",
                params![agent, id],
            )?;
        } else {
            tx.execute(
                "UPDATE chat_repos SET kept = 1 WHERE agent = ?1 AND session = ?2",
                params![agent, id],
            )?;
        }
        let attrs = json!({ "agent": agent, "id": id });
        let actor = EventActor::person(Some("person"));
        let event_id = session_event(&tx, id, crate::events::SESSION_MOVED, actor, &attrs)?;
        tx.commit()?;
        Ok(Some(event_id))
    }

    /// The session's name: the person's, else the one Pinrail derives;
    /// `None` when there is no such session.
    pub fn session_name(&self, agent: &str, id: &str) -> rusqlite::Result<Option<String>> {
        let name: Option<Option<String>> = self
            .read()
            .query_row(
                "SELECT name FROM sessions WHERE agent = ?1 AND id = ?2",
                params![agent, id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(name.map(|name| name.unwrap_or_else(|| crate::elements::name_of(agent, id).1)))
    }

    /// How many sessions each element names, archived ones included, by
    /// atomic number.
    pub fn element_counts(&self) -> rusqlite::Result<std::collections::HashMap<u32, usize>> {
        self.read()
            .prepare("SELECT session_element(agent, id) AS e, COUNT(*) FROM sessions GROUP BY e")?
            .query_map([], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? as usize)))?
            .collect()
    }

    /// What names the session where it is shown: the name the person gave
    /// it, else the stage it is on, else the name Pinrail gave it.
    pub fn session_label(&self, agent: &str, id: &str) -> rusqlite::Result<Option<String>> {
        self.read()
            .query_row(
                &format!(
                    "SELECT COALESCE(s.name, {title}, session_generated_name(s.agent, s.id))
                     FROM sessions s WHERE s.agent = ?1 AND s.id = ?2",
                    title = title()
                ),
                params![agent, id],
                |r| r.get(0),
            )
            .optional()
            .map(Option::flatten)
    }

    /// The session whose agent started the session's first run, as `(agent,
    /// id)`, when an agent started it.
    pub fn session_parent(
        &self,
        agent: &str,
        id: &str,
    ) -> rusqlite::Result<Option<(String, String)>> {
        self.read()
            .query_row(
                "SELECT rp.agent, rp.session
                 FROM run_sessions b JOIN run_parents rp ON rp.run_id = b.run_id
                 WHERE b.agent = ?1 AND b.session = ?2
                 ORDER BY b.bound_at LIMIT 1",
                params![agent, id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
    }

    /// The projects of all the sessions, sorted, and whether a session has
    /// none: what the project filter offers, whatever it filters by.
    pub fn session_projects(&self) -> rusqlite::Result<(Vec<String>, bool)> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT g.name FROM sessions s JOIN repos g ON g.id = s.repo_id
             WHERE s.hidden = 0 ORDER BY 1",
        )?;
        let repos = stmt
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<String>>>()?;
        let unassigned = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE repo_id IS NULL AND hidden = 0)",
            [],
            |row| row.get(0),
        )?;
        Ok((repos, unassigned))
    }

    /// The sessions the filters admit, those waiting for the person first,
    /// then the newest; and how many there are in all.
    pub fn sessions(
        &self,
        filters: &SessionFilters,
        now: DateTime<Utc>,
    ) -> rusqlite::Result<(Vec<SessionRow>, usize)> {
        let mut args: Vec<String> = vec![crate::reviews::iso(now)];
        // a session known only from its hooks is in no list until it shows
        let mut wheres = vec!["s.hidden = 0".to_string()];
        if let Some(agent) = &filters.agent {
            args.push(agent.clone());
            wheres.push(format!("s.agent = ?{}", args.len()));
        }
        match filters.repo.as_deref() {
            Some(super::NO_PROJECT) => wheres.push("s.repo_id IS NULL".to_string()),
            Some(repo) => {
                args.push(repo.to_string());
                wheres.push(super::repos::named("s.repo_id", args.len()));
            }
            None => {}
        }
        if let Some(project) = &filters.project {
            args.push(project.clone());
            wheres.push(super::projects::in_project("s.repo_id", args.len()));
        }
        if let Some(workspace) = &filters.workspace {
            args.push(workspace.clone());
            wheres.push(super::workspaces::in_workspace("s.repo_id", args.len()));
        }
        if !filters.include_archived {
            wheres.push("s.archived_at IS NULL".to_string());
        }
        if let Some(element) = filters.element {
            args.push(element.to_string());
            wheres.push(format!(
                "session_element(s.agent, s.id) = CAST(?{} AS INTEGER)",
                args.len()
            ));
        }
        if let Some((agent, id)) = &filters.parent {
            args.push(agent.clone());
            args.push(id.clone());
            let (agent, id) = (args.len() - 1, args.len());
            wheres.push(if filters.nested {
                format!(
                    "(s.agent, s.id) IN (
                       WITH RECURSIVE below(agent, id) AS (
                         VALUES (?{agent}, ?{id})
                         UNION
                         SELECT b.agent, b.session FROM below
                         JOIN run_parents rp ON rp.agent = below.agent AND rp.session = below.id
                         JOIN run_sessions b ON b.run_id = rp.run_id
                       )
                       SELECT agent, id FROM below WHERE NOT (agent = ?{agent} AND id = ?{id}))"
                )
            } else {
                format!(
                    "EXISTS (SELECT 1 FROM run_sessions b JOIN run_parents rp ON rp.run_id = b.run_id
                     WHERE b.agent = s.agent AND b.session = s.id
                       AND rp.agent = ?{agent} AND rp.session = ?{id})"
                )
            });
        }
        if let Some(text) = &filters.text {
            for word in text.split_whitespace() {
                let escaped = word
                    .replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_");
                args.push(format!("%{escaped}%"));
                let n = args.len();
                wheres.push(format!(
                    "(EXISTS (SELECT 1 FROM reviews r WHERE r.requested_by = s.agent \
                       AND r.session = s.id AND r.title LIKE ?{n} ESCAPE '\\') \
                     OR s.agent LIKE ?{n} ESCAPE '\\' OR s.id LIKE ?{n} ESCAPE '\\' \
                     OR s.agent_session LIKE ?{n} ESCAPE '\\' \
                     OR s.name LIKE ?{n} ESCAPE '\\' \
                     OR session_generated_name(s.agent, s.id) LIKE ?{n} ESCAPE '\\' \
                     OR {title} LIKE ?{n} ESCAPE '\\')",
                    title = title()
                ));
            }
        }
        if filters.waiting {
            wheres.push(format!("{WAITING} > 0"));
        }
        if filters.running {
            wheres.push(
                "EXISTS (SELECT 1 FROM run_sessions b JOIN runs r ON r.id = b.run_id
                 WHERE b.agent = s.agent AND b.session = s.id AND b.unbound_at IS NULL
                   AND r.state != 'ended')"
                    .to_string(),
            );
        }
        if !filters.attention.is_empty() {
            let mut slots = Vec::new();
            for attention in &filters.attention {
                args.push(attention.clone());
                slots.push(format!("?{}", args.len()));
            }
            let mut asked = format!("({ATTENTION}) IN ({})", slots.join(", "));
            // one whose agent exited is stopped too while its last turn
            // shows as finished
            if filters.attention.iter().any(|a| a == "stopped") {
                asked =
                    format!("({asked} OR (p.state = 'stopped' AND ({ATTENTION}) = 'finished'))");
            }
            wheres.push(asked);
        }
        let wheres = format!(" WHERE {}", wheres.join(" AND "));
        let sessions = format!("{}{wheres}", select(false));
        let conn = self.read();
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM ({sessions})"),
            params_from_iter(args.iter()),
            |row| row.get(0),
        )?;
        let order = if filters.priority {
            format!(
                "CASE ({ATTENTION}) WHEN 'needs_you' THEN 0 WHEN 'finished' THEN 1 \
                 WHEN 'working' THEN 2 WHEN 'idle' THEN 3 ELSE 4 END, s.last_at DESC"
            )
        } else {
            format!("{WAITING} > 0 DESC, s.last_at DESC")
        };
        // the pinned sessions first, in the order they were pinned
        let mut sql = format!("{sessions} ORDER BY s.pinned_at IS NULL, s.pinned_at, {order}");
        if filters.limit > 0 {
            sql.push_str(&format!(
                " LIMIT {} OFFSET {}",
                filters.limit, filters.offset
            ));
        }
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(args.iter()), row_to_session)?;
        Ok((rows.collect::<Result<_, _>>()?, total as usize))
    }

    /// One session, when anything was sent from it.
    pub fn session(
        &self,
        agent: &str,
        id: &str,
        now: DateTime<Utc>,
    ) -> rusqlite::Result<Option<SessionRow>> {
        let sql = format!("{} WHERE s.agent = ?2 AND s.id = ?3", select(true));
        let conn = self.read();
        conn.prepare_cached(&sql)?
            .query_row(params![crate::reviews::iso(now), agent, id], row_to_session)
            .optional()
    }

    /// Records what the agent says it is doing, creating its session if it
    /// sent nothing before, with the files a note carries and the event that
    /// announces it. Returns the status and the event's id, or the name of a
    /// file whose blob is gone.
    pub fn add_status(
        &self,
        agent: &str,
        id: &str,
        text: &str,
        kind: StatusKind,
        origin: &Map<String, Value>,
        attachments: &[ReviewAttachment],
    ) -> rusqlite::Result<Result<Added, String>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let now = Utc::now();
        touch(&tx, agent, id, origin, now)?;
        tx.execute(
            "INSERT INTO session_statuses (agent, session, text, kind, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![agent, id, text, kind.as_str(), crate::reviews::iso(now)],
        )?;
        let status_id = tx.last_insert_rowid();
        for attachment in attachments {
            let inserted = tx.execute(
                "INSERT INTO status_attachments (status_id, name, sha256, size, media_type)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    status_id,
                    attachment.name,
                    attachment.sha256,
                    attachment.size as i64,
                    attachment.media_type
                ],
            );
            // the only foreign key a new note's files can miss is the stored
            // file itself, swept since it was checked
            match inserted {
                Err(rusqlite::Error::SqliteFailure(error, _))
                    if error.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY =>
                {
                    return Ok(Err(attachment.name.clone()));
                }
                inserted => {
                    inserted?;
                }
            }
        }
        let status = StatusRow {
            id: status_id,
            text: text.to_string(),
            kind,
            at: parse_datetime(&crate::reviews::iso(now)).unwrap_or(now),
            attachments: attachments.to_vec(),
        };
        let event_id = session_event(
            &tx,
            id,
            crate::events::SESSION_STATUS,
            EventActor::agent(agent, id),
            &status_notice(agent, id, &status),
        )?;
        // the person's queued messages go to the agent with the status, and
        // are delivered once the CLI acknowledges them
        let messages = super::messages::claim(&tx, agent, id, now)?;
        let stage = open_stage(&tx, agent, id)?;
        tx.commit()?;
        Ok(Ok(Added {
            status,
            event_id,
            messages,
            stage,
        }))
    }

    /// The stages agents started in any session whose names hold every
    /// word of `text`, newest first, at most `limit` of them.
    pub fn stages(&self, text: Option<&str>, limit: usize) -> rusqlite::Result<Vec<StageRow>> {
        let mut args: Vec<String> = Vec::new();
        let mut sql = String::from(
            "SELECT st.id, st.agent, st.session, st.text, st.created_at, g.name
             FROM session_statuses st
             JOIN sessions s ON s.agent = st.agent AND s.id = st.session
             LEFT JOIN repos g ON g.id = s.repo_id
             WHERE st.kind = 'start'",
        );
        for word in text.unwrap_or_default().split_whitespace() {
            let escaped = word
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            args.push(format!("%{escaped}%"));
            sql.push_str(&format!(" AND st.text LIKE ?{} ESCAPE '\\'", args.len()));
        }
        sql.push_str(&format!(" ORDER BY st.id DESC LIMIT {limit}"));
        let conn = self.read();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(args.iter()), |row| {
            Ok(StageRow {
                id: row.get(0)?,
                agent: row.get(1)?,
                session: row.get(2)?,
                text: row.get(3)?,
                at: crate::reviews::parse_datetime(&row.get::<_, String>(4)?).unwrap_or_default(),
                repo: row.get(5)?,
            })
        })?;
        rows.collect()
    }

    /// The session's statuses, oldest first.
    pub fn statuses(&self, agent: &str, id: &str) -> rusqlite::Result<Vec<StatusRow>> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT t.id, t.text, t.kind, t.created_at FROM session_statuses t
             WHERE t.agent = ?1 AND t.session = ?2 ORDER BY t.id",
        )?;
        let rows = stmt.query_map(params![agent, id], |row| {
            Ok(StatusRow {
                id: row.get(0)?,
                text: row.get(1)?,
                kind: kind_of(row.get::<_, String>(2)?),
                at: parse_datetime(&row.get::<_, String>(3)?).unwrap_or_default(),
                attachments: Vec::new(),
            })
        })?;
        let mut statuses: Vec<StatusRow> = rows.collect::<rusqlite::Result<_>>()?;
        // the files of the session's notes, by name
        let mut stmt = conn.prepare(
            "SELECT a.status_id, a.name, a.sha256, a.size, a.media_type FROM status_attachments a
             JOIN session_statuses t ON t.id = a.status_id
             WHERE t.agent = ?1 AND t.session = ?2 ORDER BY a.status_id, a.name",
        )?;
        let files = stmt.query_map(params![agent, id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                ReviewAttachment {
                    name: row.get(1)?,
                    sha256: row.get(2)?,
                    size: row.get::<_, i64>(3)? as u64,
                    media_type: row.get(4)?,
                },
            ))
        })?;
        for file in files {
            let (status_id, attachment) = file?;
            if let Some(status) = statuses.iter_mut().find(|s| s.id == status_id) {
                status.attachments.push(attachment);
            }
        }
        Ok(statuses)
    }

    /// Deletes the sessions with no review left, no message queued and no
    /// activity since `before`, with their statuses, and releases the work
    /// items they held. Returns how many sessions went, and how many items
    /// were released.
    pub fn delete_idle_sessions(&self, before: DateTime<Utc>) -> rusqlite::Result<(usize, usize)> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let idle: Vec<(String, String)> = tx
            .prepare(
                "SELECT agent, id FROM sessions WHERE last_at < ?1 AND NOT EXISTS
                   (SELECT 1 FROM reviews r WHERE r.requested_by = sessions.agent AND r.session = sessions.id)
                 AND NOT EXISTS
                   (SELECT 1 FROM session_messages m WHERE m.agent = sessions.agent
                      AND m.session = sessions.id AND m.state != 'delivered')
                 -- nor one whose agent Pinrail runs, however long it sat idle
                 AND NOT EXISTS
                   (SELECT 1 FROM run_sessions rs JOIN runs r ON r.id = rs.run_id
                     WHERE rs.agent = sessions.agent AND rs.session = sessions.id
                       AND rs.unbound_at IS NULL AND r.state != 'ended')",
            )?
            .query_map(params![activity(before)], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let now = Utc::now();
        let mut released = 0;
        for (agent, id) in &idle {
            released += super::item_work::release_session_claims(&tx, agent, id, "deleted", now)?;
            tx.execute(
                "DELETE FROM sessions WHERE agent = ?1 AND id = ?2",
                params![agent, id],
            )?;
        }
        tx.commit()?;
        Ok((idle.len(), released))
    }
}

/// What deleting a session did: its event, and the event of each of its
/// reviews it withdrew, by the review's id.
pub struct DeletedSession {
    pub event_id: i64,
    pub withdrawn: Vec<(String, i64)>,
}

impl Db {
    /// Deletes a session, in one transaction: withdraws its reviews that
    /// still wait, as `by`, gives up the work items it holds, and deletes it
    /// with its statuses, messages, presence and turns. Its decided reviews
    /// stay, and so do the items' events and comments. `None` when there is
    /// no such session.
    pub fn delete_session(
        &self,
        agent: &str,
        id: &str,
        by: Option<&str>,
        now: DateTime<Utc>,
    ) -> rusqlite::Result<Option<DeletedSession>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let known: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE agent = ?1 AND id = ?2)",
            params![agent, id],
            |r| r.get(0),
        )?;
        if !known {
            return Ok(None);
        }
        let pending: Vec<String> = tx
            .prepare(
                "SELECT r.id FROM reviews r LEFT JOIN outcomes o ON o.review_id = r.id
                 WHERE r.requested_by = ?1 AND r.session = ?2 AND o.review_id IS NULL
                   AND (r.expires_at IS NULL OR r.expires_at > ?3)
                 ORDER BY r.id",
            )?
            .query_map(params![agent, id, crate::reviews::iso(now)], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut withdrawn = Vec::new();
        for review in pending {
            if let Some(event_id) = super::outcomes::withdraw_in(
                &tx,
                &review,
                now,
                by,
                Some("Its session was deleted"),
                Some(crate::reviews::Via::App),
            )? {
                withdrawn.push((review, event_id));
            }
        }
        super::item_work::release_session_claims(&tx, agent, id, "deleted", now)?;
        tx.execute(
            "DELETE FROM sessions WHERE agent = ?1 AND id = ?2",
            params![agent, id],
        )?;
        // the session is gone, and with it its events: this one names none
        let event_id = super::events::insert_event_as(
            &tx,
            &super::events::NewEvent {
                kind: crate::events::SESSION_DELETED,
                subject: None,
                actor: EventActor::person(by),
                attrs: &json!({ "agent": agent, "id": id }),
            },
        )?;
        tx.commit()?;
        Ok(Some(DeletedSession {
            event_id,
            withdrawn,
        }))
    }
}

/// How many of the session's questions and reviews wait for the person.
const WAITING: &str = "(COALESCE(c.waiting_questions, 0) + COALESCE(c.waiting_reviews, 0))";

/// The attention a session asks of the person, as `presence::attention`
/// derives it, for the filter and the Priority sort: a question
/// or a review waiting, or the agent waiting, needs them; a turn that ended
/// done or failed after they last looked is finished; a session that works
/// but reported nothing for 30 minutes is unknown. ?1 is the time now.
const ATTENTION: &str = "CASE \
  WHEN (COALESCE(c.waiting_questions, 0) + COALESCE(c.waiting_reviews, 0)) > 0 \
    OR p.state = 'needs_input' THEN 'needs_you' \
  WHEN p.state IS NULL THEN 'unknown' \
  WHEN p.state = 'working' AND p.updated_at < strftime('%Y-%m-%dT%H:%M:%fZ', ?1, '-30 minutes') \
    THEN 'unknown' \
  WHEN p.state = 'working' THEN 'working' \
  WHEN p.finished_at IS NOT NULL AND (p.seen_at IS NULL OR p.seen_at < p.finished_at) \
    AND (p.state = 'idle' OR (p.state = 'stopped' AND p.stop_reason = 'exited')) \
    THEN 'finished' \
  WHEN p.state = 'idle' THEN 'idle' \
  WHEN p.state = 'stopped' THEN 'stopped' \
  ELSE 'unknown' END";

/// The sessions with what their reviews hold, before the `WHERE`; `?1` is
/// the time now, for what still waits. The reviews are counted once per
/// session, in `c`, and each status is read once per session.
///
/// With `one`, `?2` and `?3` name the session's agent and id, and `c`
/// counts only that session's reviews. SQLite builds `c` in full before it
/// joins it, so without this one session would cost as much as all.
fn select(one: bool) -> String {
    let only = if one {
        " AND r.requested_by = ?2 AND r.session = ?3"
    } else {
        ""
    };
    let pending = "(o.review_id IS NULL AND (r.expires_at IS NULL OR r.expires_at > ?1))";
    // a review counts once, by its newest round
    let newest = "NOT EXISTS (SELECT 1 FROM reviews n WHERE n.revises = r.id)";
    // the latest status is the newest that is not a note
    let status = |column: &str| {
        format!(
            "(SELECT t.{column} FROM session_statuses t \
             WHERE t.agent = s.agent AND t.session = s.id AND t.kind <> 'note' \
             ORDER BY t.id DESC LIMIT 1)"
        )
    };
    format!(
        "WITH c AS (
    SELECT r.requested_by AS agent, r.session AS id,
      SUM(r.kind = 'question') AS questions,
      SUM(r.kind = 'review' AND {newest}) AS reviews,
      SUM(r.kind = 'question' AND {pending}) AS waiting_questions,
      SUM(r.kind = 'review' AND {pending}) AS waiting_reviews
    FROM reviews r LEFT JOIN outcomes o ON o.review_id = r.id
    WHERE r.session IS NOT NULL{only}
    GROUP BY r.requested_by, r.session
  )
  SELECT s.agent, s.id, {repo} AS repo, s.ref, s.folder, s.first_at, s.last_at,
    COALESCE(c.questions, 0) AS questions,
    COALESCE(c.reviews, 0) AS reviews,
    COALESCE(c.waiting_questions, 0) AS waiting_questions,
    COALESCE(c.waiting_reviews, 0) AS waiting_reviews,
    {id} AS status_id, {text} AS status_text, {kind} AS status_kind, {at} AS status_at,
    {title} AS title,
    s.archived_at,
    {project},
    s.pinned_at AS pinned_at, s.chat AS chat,
    q.repo AS q_repo, q.ref AS q_ref, q.folder AS q_folder, q.kept AS q_kept,
    ({attention}) AS attention,
    p.state AS p_state, p.wait_kind AS p_wait_kind, p.wait_tool AS p_wait_tool,
    p.wait_summary AS p_wait_summary, p.stop_reason AS p_stop_reason, p.source AS p_source,
    p.pid AS p_pid, p.event_at AS p_event_at, p.state_since AS p_state_since,
    p.turn AS p_turn, p.turn_started AS p_turn_started, p.finished_at AS p_finished_at,
    p.seen_at AS p_seen_at, p.updated_at AS p_updated_at,
    s.name AS name, s.agent_session AS agent_session,
    (SELECT rp.agent FROM run_sessions b JOIN run_parents rp ON rp.run_id = b.run_id
      WHERE b.agent = s.agent AND b.session = s.id ORDER BY b.bound_at LIMIT 1) AS parent_agent,
    (SELECT rp.session FROM run_sessions b JOIN run_parents rp ON rp.run_id = b.run_id
      WHERE b.agent = s.agent AND b.session = s.id ORDER BY b.bound_at LIMIT 1) AS parent_session,
    (SELECT r.host_id FROM run_sessions b JOIN runs r ON r.id = b.run_id
      WHERE b.agent = s.agent AND b.session = s.id
      ORDER BY r.started_at DESC, r.id DESC LIMIT 1) AS host,
    (SELECT CASE WHEN r.state = 'ended' THEN json_object(
        'reason', r.end_reason, 'exit_code', r.exit_code, 'exit_signal', r.exit_signal) END
      FROM run_sessions b JOIN runs r ON r.id = b.run_id
      WHERE b.agent = s.agent AND b.session = s.id
      ORDER BY r.started_at DESC, r.id DESC LIMIT 1) AS run_end
  FROM sessions s
  LEFT JOIN c ON c.agent = s.agent AND c.id = s.id
  LEFT JOIN session_presence p ON p.agent = s.agent AND p.session = s.id
  LEFT JOIN chat_repos q ON q.agent = s.agent AND q.session = s.id AND s.chat = 1",
        attention = ATTENTION,
        id = status("id"),
        text = status("text"),
        kind = status("kind"),
        at = status("created_at"),
        title = title(),
        project = super::projects::project_json("s.repo_id"),
        repo = super::repos::name_of("s.repo_id"),
    )
}

/// The session's title: the task the agent last said it started.
pub(super) fn title() -> &'static str {
    "(SELECT t.text FROM session_statuses t \
     WHERE t.agent = s.agent AND t.session = s.id AND t.kind = 'start' ORDER BY t.id DESC LIMIT 1)"
}

/// A stored kind, which the core checks before it writes one.
fn kind_of(text: String) -> StatusKind {
    StatusKind::parse(&text).unwrap_or(StatusKind::Step)
}

fn row_to_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionRow> {
    let time = |i: usize| -> rusqlite::Result<DateTime<Utc>> {
        Ok(parse_datetime(&row.get::<_, String>(i)?).unwrap_or_default())
    };
    let count = |i: usize| -> rusqlite::Result<usize> { Ok(row.get::<_, i64>(i)? as usize) };
    let status = match row.get::<_, Option<i64>>(11)? {
        Some(id) => Some(StatusRow {
            id,
            text: row.get(12)?,
            kind: kind_of(row.get::<_, String>(13)?),
            at: time(14)?,
            attachments: Vec::new(),
        }),
        None => None,
    };
    let (agent, id): (String, String) = (row.get(0)?, row.get(1)?);
    let (element, generated_name) = crate::elements::name_of(&agent, &id);
    Ok(SessionRow {
        agent,
        id,
        agent_session: row.get("agent_session")?,
        repo: row.get(2)?,
        reference: row.get(3)?,
        folder: row.get(4)?,
        first_at: time(5)?,
        last_at: time(6)?,
        questions: count(7)?,
        reviews: count(8)?,
        waiting_questions: count(9)?,
        waiting_reviews: count(10)?,
        status,
        title: row.get(15)?,
        name: row.get("name")?,
        generated_name,
        element,
        archived_at: row
            .get::<_, Option<String>>(16)?
            .and_then(|s| parse_datetime(&s)),
        pinned_at: row
            .get::<_, Option<String>>("pinned_at")?
            .and_then(|s| parse_datetime(&s)),
        chat: row.get("chat")?,
        chat_repo: match row.get("q_repo")? {
            None => None,
            Some(repo) => Some(ChatRepo {
                repo,
                reference: row.get("q_ref")?,
                folder: row.get("q_folder")?,
                kept: row.get("q_kept")?,
            }),
        },
        project: super::ProjectRef::from_column(row.get(17)?),
        attention: row.get("attention")?,
        parent: row
            .get::<_, Option<String>>("parent_agent")?
            .zip(row.get("parent_session")?),
        host: row
            .get::<_, Option<String>>("host")?
            .filter(|host| host != crate::runtime::LOCAL),
        run_end: row
            .get::<_, Option<String>>("run_end")?
            .and_then(|end| serde_json::from_str(&end).ok()),
        presence: match row.get::<_, Option<String>>("p_state")? {
            None => None,
            Some(state) => {
                let at = |name: &str| -> rusqlite::Result<Option<DateTime<Utc>>> {
                    Ok(row
                        .get::<_, Option<String>>(name)?
                        .and_then(|s| parse_datetime(&s)))
                };
                Some(super::PresenceRow {
                    state,
                    wait_kind: row.get("p_wait_kind")?,
                    wait_tool: row.get("p_wait_tool")?,
                    wait_summary: row.get("p_wait_summary")?,
                    stop_reason: row.get("p_stop_reason")?,
                    source: row.get("p_source")?,
                    pid: row.get("p_pid")?,
                    event_at: at("p_event_at")?.unwrap_or_default(),
                    state_since: at("p_state_since")?.unwrap_or_default(),
                    turn: row.get("p_turn")?,
                    turn_started: at("p_turn_started")?,
                    finished_at: at("p_finished_at")?,
                    seen_at: at("p_seen_at")?,
                    updated_at: at("p_updated_at")?.unwrap_or_default(),
                })
            }
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agents_come_by_their_sessions_of_the_last_month() {
        let db = Db::in_memory().unwrap();
        let now = Utc::now();
        let day = |n: i64| crate::reviews::iso(now - chrono::Duration::days(n));
        let sessions = [
            ("codex", "s-1", day(1)),
            ("codex", "s-2", day(2)),
            ("claude-code", "s-3", day(3)),
            ("claude-code", "s-4", day(4)),
            // Pi has the most sessions, but none this month
            ("pi", "s-5", day(40)),
            ("pi", "s-6", day(41)),
            ("pi", "s-7", day(42)),
            // Grok was used last, once
            ("grok", "s-8", day(0)),
        ];
        for (agent, id, at) in sessions {
            db.conn()
                .execute(
                    "INSERT INTO sessions (agent, id, first_at, last_at) VALUES (?1, ?2, ?3, ?3)",
                    params![agent, id, at],
                )
                .unwrap();
        }
        let since = now - chrono::Duration::days(30);
        assert_eq!(
            db.agents_by_use(since).unwrap(),
            ["codex", "claude-code", "grok"]
        );
    }
}
