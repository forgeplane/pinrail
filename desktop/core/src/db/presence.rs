//! What an agent's hooks report about its session: the state it is in now,
//! one row per session, and its turns, with the prompt and the reply of
//! each when the person keeps them. A session known first from a report is
//! hidden until it reports a status, asks or submits.

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};

use super::events::{EventActor, session_event};

use super::Db;
use super::sessions::activity;

/// The longest prompt and reply kept of a turn, in characters.
pub const PROMPT_CHARS: usize = 4_000;
pub const REPLY_CHARS: usize = 32_000;

/// One report, as the core received it.
#[derive(Debug, Clone, PartialEq)]
pub struct Report {
    pub event: ReportEvent,
    /// When the agent's hook fired, which orders two reports that arrive
    /// close together, and dates the turn it starts or ends.
    pub at: DateTime<Utc>,
    /// The agent's process: its pid and when it started.
    pub process: Option<(i64, String)>,
    /// Where the session works: `repo`, `ref` and `folder`, as a status's
    /// origin gives them, used when the report creates the session.
    pub origin: Map<String, Value>,
    /// The agent's own transcript of the session.
    pub transcript_path: Option<String>,
    /// The agent's own id for the turn the report is about.
    pub agent_turn: Option<String>,
    /// Whether the report's prompt or reply was cut to its excerpt.
    pub cut: bool,
    /// Where the report comes from.
    pub source: Source,
}

/// Where a report comes from, which decides whether it may set the
/// session's state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Source {
    /// The agent's hooks.
    #[default]
    Hook,
    /// The OSC 7501 records of the terminal a hosted run's agent runs in.
    /// Once they set a session's state, hooks no longer do.
    Terminal,
    /// The host: a hosted run's agent exited.
    Host,
    /// The core's check that an external session's process still runs.
    Process,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Hook => "hook",
            Source::Terminal => "terminal",
            Source::Host => "host",
            Source::Process => "process",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum ReportEvent {
    /// The session started, or was resumed, cleared, compacted or forked.
    Started {
        source: Option<String>,
    },
    Prompt {
        prompt: Option<String>,
    },
    Working,
    /// A message the person sent while the agent works on a turn, which the
    /// turn keeps.
    Queued {
        prompt: Option<String>,
    },
    NeedsInput {
        kind: String,
        tool: Option<String>,
        summary: Option<String>,
    },
    TurnEnded {
        end: String,
        reply: Option<String>,
    },
    Ended {
        reason: Option<String>,
    },
}

/// A session's presence, as stored.
#[derive(Debug, Clone, PartialEq)]
pub struct PresenceRow {
    pub state: String,
    pub wait_kind: Option<String>,
    pub wait_tool: Option<String>,
    pub wait_summary: Option<String>,
    pub stop_reason: Option<String>,
    pub source: String,
    pub pid: Option<i64>,
    pub event_at: DateTime<Utc>,
    pub state_since: DateTime<Utc>,
    pub turn: i64,
    pub turn_started: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
    pub seen_at: Option<DateTime<Utc>>,
    pub updated_at: DateTime<Utc>,
}

/// A session whose agent works or waits on the person, with its process.
#[derive(Debug, Clone, PartialEq)]
pub struct ActiveSession {
    pub agent: String,
    pub id: String,
    /// the agent's own id for the session, once the agent reported it
    pub agent_session: Option<String>,
    pub state: String,
    pub pid: i64,
    /// the process's start time, as `pinrail_runtime::process` reads it
    pub started: String,
    /// when its state began
    pub since: DateTime<Utc>,
    /// for a session whose latest run is on a server, whether that run has
    /// ended: its process is the server's, not this computer's to look at
    pub server_run_ended: Option<bool>,
}

/// A session's latest turn, as the core compares it with the agent's
/// transcript.
#[derive(Debug, Clone, PartialEq)]
pub struct LatestTurn {
    /// The agent's own id for the turn.
    pub agent_turn: Option<String>,
    pub ended: bool,
    /// The agent's transcript of the session, when a hook gave it.
    pub transcript: Option<String>,
}

/// A turn of a session, with its texts when they were kept.
#[derive(Debug, Clone, PartialEq)]
pub struct TurnRow {
    pub turn: i64,
    /// The agent's own id for the turn, which places it in the transcript.
    pub agent_turn: Option<String>,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    pub end_kind: Option<String>,
    pub prompt: Option<String>,
    pub prompt_cut: bool,
    /// The agent's replies, oldest first: more than one when the turn went
    /// on after it finished.
    pub replies: Vec<TurnReply>,
    /// The messages the person queued in the terminal while the agent
    /// worked on the turn, oldest first, each with when it was queued.
    pub queued: Vec<TurnReply>,
}

impl TurnRow {
    /// The latest reply, where the turn ended.
    pub fn reply(&self) -> Option<&str> {
        self.replies.last().map(|r| r.text.as_str())
    }
}

/// One reply of a turn, or a message queued in it: when it came, its
/// text, whether it was cut, and when a queued message was taken.
#[derive(Debug, Clone, PartialEq)]
pub struct TurnReply {
    pub at: DateTime<Utc>,
    pub text: String,
    pub cut: bool,
    /// When the agent took a queued message; `None` for a reply.
    pub taken_at: Option<DateTime<Utc>>,
}

/// How long after the last report a new one is taken whatever its hook's
/// time says: hooks run as separate processes, so two reports that arrive
/// closer than this may arrive out of order, and later ones are newer.
const WINDOW_MICROS: i64 = 2_000_000;

/// The state stored before a report, as the presence service decides
/// from it.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredState {
    pub state: String,
    pub wait_kind: Option<String>,
    pub wait_tool: Option<String>,
    pub wait_summary: Option<String>,
    pub stop_reason: Option<String>,
    pub pid: Option<i64>,
    pub proc_started: Option<String>,
    /// The other agents in the session when a report ends one of them.
    pub others: Vec<OtherAgent>,
}

/// Another agent in the session of the one that ended.
#[derive(Debug, Clone, PartialEq)]
pub enum OtherAgent {
    /// A live run of Pinrail's, with its process once it is known. The host
    /// reports its end, and on a server only the host can see its process.
    Run(Option<(i64, String)>),
    /// A process outside Pinrail, which may have ended without saying so.
    Outside((i64, String)),
}

impl StoredState {
    /// The session's agent process, as reported: its pid and start time.
    pub fn process(&self) -> Option<(i64, &str)> {
        Some((self.pid?, self.proc_started.as_deref()?))
    }
}

/// What a report needs of the presence stored before it.
struct Stored {
    state: StoredState,
    source: String,
    event_at: String,
    state_at: String,
    state_since: String,
}

/// The state a report sets: the state, what it waits for (its kind, tool and
/// summary), why it stopped.
#[derive(Debug, Clone, PartialEq)]
pub struct Next {
    pub state: String,
    pub wait: Option<(String, Option<String>, Option<String>)>,
    pub stop_reason: Option<String>,
    /// The process that has the session from now on, when it is not the one
    /// that reported.
    pub process: Option<(i64, String)>,
}

/// How the presence service moves a session's state on a report: from the
/// event, the state stored, and the report's process. `None` means the
/// report changes nothing.
pub type Transition<'a> =
    &'a dyn Fn(&ReportEvent, Option<&StoredState>, Option<&(i64, String)>) -> Option<Next>;

/// What a report changed, with the events stored for it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Recorded {
    /// Whether it set the session's state, rather than arriving after a
    /// newer report or being ignored.
    pub taken: bool,
    /// `session_presence`, when the state, the wait or the finish changed.
    pub presence: Option<(i64, Value)>,
    /// `session_turn`, when a turn opened or ended.
    pub turn: Option<(i64, Value)>,
}

/// A reply as it is kept: at most its excerpt, and whether it was longer.
struct Excerpt {
    text: Option<String>,
    cut: bool,
}

/// Whether a text is longer than `n` characters.
fn longer(text: &Option<String>, n: usize) -> bool {
    text.as_ref().is_some_and(|t| t.chars().nth(n).is_some())
}

/// At most `n` characters of a text.
fn cut(text: &Option<String>, n: usize) -> Option<String> {
    text.as_ref().map(|t| t.chars().take(n).collect())
}

/// Microseconds between two stored times, `b` after `a`.
fn micros_between(a: &str, b: &str) -> i64 {
    match (
        crate::reviews::parse_datetime(a),
        crate::reviews::parse_datetime(b),
    ) {
        (Some(a), Some(b)) => (b - a).num_microseconds().unwrap_or(i64::MAX),
        _ => i64::MAX,
    }
}

impl Db {
    /// Records a report of the session's hooks at `now`, creating the
    /// session, hidden, if it is new. Returns whether it set the session's
    /// state: a report that arrives within 2 seconds of the one that set it
    /// but fired before that one does not. Turns are kept whatever the order: a prompt
    /// opens one and counts as the session's activity, and the end of a
    /// turn or of the session closes the turn that was open when it fired.
    /// The texts are kept when `keep_texts` is set.
    pub fn record_report(
        &self,
        agent: &str,
        id: &str,
        report: &Report,
        keep_texts: bool,
        now: DateTime<Utc>,
        transition: Transition,
    ) -> rusqlite::Result<Recorded> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let now_at = activity(now);
        // a hook's clock is never later than the core's
        let at = activity(report.at.min(now));
        create_hidden(&tx, agent, id, &report.origin, now)?;
        let mut stored = tx
            .query_row(
                "SELECT state, wait_kind, wait_tool, wait_summary, stop_reason, event_at,
                   state_at, state_since, pid, proc_started, source
                 FROM session_presence WHERE agent = ?1 AND session = ?2",
                params![agent, id],
                |r| {
                    Ok(Stored {
                        state: StoredState {
                            state: r.get(0)?,
                            wait_kind: r.get(1)?,
                            wait_tool: r.get(2)?,
                            wait_summary: r.get(3)?,
                            stop_reason: r.get(4)?,
                            pid: r.get(8)?,
                            proc_started: r.get(9)?,
                            others: Vec::new(),
                        },
                        source: r.get(10)?,
                        event_at: r.get(5)?,
                        state_at: r.get(6)?,
                        state_since: r.get(7)?,
                    })
                },
            )
            .optional()?;
        let outside = match &report.process {
            Some(process) => is_outside(&tx, process)?,
            None => false,
        };
        if let (ReportEvent::Ended { .. }, Some(process)) = (&report.event, &report.process) {
            tx.execute(
                "DELETE FROM outside_processes
                 WHERE pid = ?1 AND proc_started = ?2 AND agent = ?3 AND session = ?4",
                params![process.0, process.1, agent, id],
            )?;
            if let Some(stored) = &mut stored {
                stored.state.others = other_agents(&tx, agent, id, process, outside)?;
            }
        }
        let before = read_presence(&tx, agent, id)?;
        let newer = stored.as_ref().is_none_or(|s| {
            at >= s.event_at || micros_between(&s.state_at, &now_at) > WINDOW_MICROS
        });
        // once a hosted run's terminal sets the state, its hooks add turns
        // and detail only; the prompt that opens a turn and the end that
        // closes it still set it
        let by_terminal = stored
            .as_ref()
            .is_some_and(|s| s.source == Source::Terminal.as_str());
        let held = report.source == Source::Hook
            && by_terminal
            && !matches!(
                report.event,
                ReportEvent::Prompt { .. } | ReportEvent::TurnEnded { .. }
            );
        // the terminal's work after the hooks closed the turn is the agent's
        // background, such as a shell Claude Code left running: its prompt
        // takes the next message, until a prompt opens the next turn
        let background = report.source == Source::Terminal
            && report.event == ReportEvent::Working
            && tx
                .query_row(
                    "SELECT ended_at IS NOT NULL FROM session_turns
                     WHERE agent = ?1 AND session = ?2
                     ORDER BY started_at DESC, turn DESC LIMIT 1",
                    params![agent, id],
                    |r| r.get::<_, bool>(0),
                )
                .optional()?
                .unwrap_or(false);
        let sets_state = newer && !held && !background;
        // the presence service decides the state; a report it ignores
        // changes nothing at all
        let Some(next) = transition(
            &report.event,
            stored.as_ref().map(|s| &s.state),
            report.process.as_ref(),
        ) else {
            tx.commit()?;
            return Ok(Recorded::default());
        };

        if let Some(path) = &report.transcript_path {
            tx.execute(
                "UPDATE sessions SET transcript_path = ?3 WHERE agent = ?1 AND id = ?2",
                params![agent, id, path],
            )?;
        }
        // a session that needs the person shows from now on, archived or not
        if matches!(report.event, ReportEvent::NeedsInput { .. }) {
            super::sessions::reveal(&tx, agent, id)?;
            tx.execute(
                "UPDATE sessions SET archived_at = NULL WHERE agent = ?1 AND id = ?2",
                params![agent, id],
            )?;
        }
        let turned = record_turns(&tx, agent, id, report, &at, &now_at, keep_texts, !newer)?;

        let finished = matches!(
            &report.event,
            ReportEvent::TurnEnded { end, .. } if end == "done" || end == "failed"
        );
        let (pid, started) = next
            .process
            .clone()
            .or_else(|| report.process.clone())
            .map(|(pid, started)| (Some(pid), Some(started)))
            .unwrap_or((None, None));
        let (turn, turn_started): (i64, Option<String>) = tx
            .query_row(
                "SELECT turn, started_at FROM session_turns WHERE agent = ?1 AND session = ?2
                 ORDER BY started_at DESC, turn DESC LIMIT 1",
                params![agent, id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .unwrap_or((0, None));

        match (&stored, sets_state) {
            // older than the state: only the turns, the finish and the
            // process change, and what a wait still lacks. The process of
            // an agent outside Pinrail does not replace the one that set
            // the state, which can be a run's
            (Some(s), false) => {
                let fills = match &report.event {
                    ReportEvent::NeedsInput {
                        kind,
                        tool,
                        summary,
                    } if s.state.state == "needs_input"
                        && s.state.wait_kind.as_deref() == Some(kind)
                        && s.state.wait_tool.is_none()
                        && s.state.wait_summary.is_none() =>
                    {
                        (tool.clone(), summary.clone())
                    }
                    _ => (None, None),
                };
                tx.execute(
                    "UPDATE session_presence SET turn = ?3, turn_started = ?4,
                       finished_at = CASE WHEN ?5 THEN ?6 ELSE finished_at END,
                       pid = CASE WHEN ?11 THEN COALESCE(pid, ?7) ELSE COALESCE(?7, pid) END,
                       proc_started = CASE WHEN ?11 THEN COALESCE(proc_started, ?8)
                         ELSE COALESCE(?8, proc_started) END,
                       wait_tool = COALESCE(wait_tool, ?9),
                       wait_summary = COALESCE(wait_summary, ?10),
                       updated_at = ?6
                     WHERE agent = ?1 AND session = ?2",
                    params![
                        agent,
                        id,
                        turn,
                        turn_started,
                        finished,
                        now_at,
                        pid,
                        started,
                        fills.0,
                        fills.1,
                        outside,
                    ],
                )?;
            }
            _ => {
                let wait_kind = next.wait.as_ref().map(|w| w.0.clone());
                // the state keeps its start while it stays the same
                let state_since = match &stored {
                    Some(s) if s.state.state == next.state && s.state.wait_kind == wait_kind => {
                        s.state_since.clone()
                    }
                    _ => now_at.clone(),
                };
                let (wait_tool, wait_summary) = next
                    .wait
                    .clone()
                    .map(|w| (w.1, w.2))
                    .unwrap_or((None, None));
                tx.execute(
                    "INSERT INTO session_presence (agent, session, state, wait_kind, wait_tool,
                       wait_summary, stop_reason, source, pid, proc_started, event_at,
                       state_at, state_since, turn, turn_started, finished_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?16, ?8, ?9, ?10, ?15, ?11, ?12,
                       ?13, CASE WHEN ?14 THEN ?15 END, ?15)
                     ON CONFLICT (agent, session) DO UPDATE SET
                       state = excluded.state, wait_kind = excluded.wait_kind,
                       wait_tool = excluded.wait_tool, wait_summary = excluded.wait_summary,
                       stop_reason = excluded.stop_reason, source = excluded.source,
                       pid = COALESCE(excluded.pid, pid),
                       proc_started = COALESCE(excluded.proc_started, proc_started),
                       event_at = excluded.event_at, state_at = excluded.state_at,
                       state_since = excluded.state_since,
                       turn = excluded.turn, turn_started = excluded.turn_started,
                       finished_at = CASE WHEN ?14 THEN ?15 ELSE finished_at END,
                       updated_at = excluded.updated_at",
                    params![
                        agent,
                        id,
                        next.state,
                        wait_kind,
                        wait_tool,
                        wait_summary,
                        next.stop_reason,
                        pid,
                        started,
                        at,
                        state_since,
                        turn,
                        turn_started,
                        finished,
                        now_at,
                        report.source.as_str(),
                    ],
                )?;
            }
        }
        // the events of what changed, stored with it
        let mut recorded = Recorded {
            taken: sets_state,
            ..Recorded::default()
        };
        // announced when anything the window shows changed: the state, the
        // wait and what it is about, the turn, the finish
        let row = read_presence(&tx, agent, id)?;
        let shown = |p: &PresenceRow| {
            (
                p.state.clone(),
                p.wait_kind.clone(),
                p.wait_tool.clone(),
                p.wait_summary.clone(),
                p.stop_reason.clone(),
                p.turn,
                p.turn_started,
                p.finished_at,
            )
        };
        let changed = match (&before, &row) {
            (Some(b), Some(r)) => shown(b) != shown(r),
            _ => true,
        };
        if let Some(row) = row.filter(|_| changed) {
            let attrs = presence_attrs(&tx, agent, id, &row, now)?;
            // the agent reports through its hooks and its terminal; the host
            // and the core's process check report for it when it is gone
            let actor = match report.source {
                Source::Hook | Source::Terminal => EventActor::agent(agent, id),
                Source::Host | Source::Process => EventActor::System,
            };
            let event = session_event(&tx, id, crate::events::SESSION_PRESENCE, actor, &attrs)?;
            recorded.presence = Some((event, attrs));
        }
        if let Some((turn, end_kind)) = turned {
            let attrs = json!({"agent": agent, "id": id, "turn": turn, "end_kind": end_kind});
            let actor = EventActor::agent(agent, id);
            let event = session_event(&tx, id, crate::events::SESSION_TURN, actor, &attrs)?;
            recorded.turn = Some((event, attrs));
        }
        tx.commit()?;
        Ok(recorded)
    }

    /// Records that the person saw the session at `at`, or, with `None`,
    /// that they marked it unread. Returns `None` when there is no such
    /// session, `Some(None)` when its agent's hooks never reported, which
    /// leaves nothing to see, and otherwise the `session_seen` event with its
    /// attributes.
    #[allow(clippy::type_complexity)]
    pub fn set_seen(
        &self,
        agent: &str,
        id: &str,
        at: Option<DateTime<Utc>>,
        now: DateTime<Utc>,
    ) -> rusqlite::Result<Option<Option<(i64, Value)>>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE agent = ?1 AND id = ?2)",
            params![agent, id],
            |r| r.get(0),
        )?;
        if !exists {
            return Ok(None);
        }
        let changed = tx.execute(
            "UPDATE session_presence SET seen_at = ?3 WHERE agent = ?1 AND session = ?2",
            params![agent, id, at.map(activity)],
        )?;
        let Some(row) = read_presence(&tx, agent, id)?.filter(|_| changed > 0) else {
            return Ok(Some(None));
        };
        let attrs = presence_attrs(&tx, agent, id, &row, now)?;
        let actor = EventActor::person(Some("person"));
        let event = session_event(&tx, id, crate::events::SESSION_SEEN, actor, &attrs)?;
        tx.commit()?;
        Ok(Some(Some((event, attrs))))
    }

    /// The sessions whose agent works or waits on the person, with the
    /// process their hooks reported.
    pub fn active_sessions(&self) -> rusqlite::Result<Vec<ActiveSession>> {
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT p.agent, p.session, p.state, p.pid, p.proc_started, p.state_since,
               s.agent_session,
               CASE WHEN r.host_id != 'local' THEN r.state = 'ended' END
             FROM session_presence p JOIN sessions s ON s.agent = p.agent AND s.id = p.session
             LEFT JOIN runs r ON r.id = (
               SELECT b.run_id FROM run_sessions b JOIN runs l ON l.id = b.run_id
               WHERE b.agent = p.agent AND b.session = p.session
               ORDER BY l.started_at DESC, l.id DESC LIMIT 1)
             WHERE p.state IN ('working', 'needs_input')
               AND p.pid IS NOT NULL AND p.proc_started IS NOT NULL",
        )?;
        stmt.query_map([], |r| {
            Ok(ActiveSession {
                agent: r.get(0)?,
                id: r.get(1)?,
                state: r.get(2)?,
                pid: r.get(3)?,
                started: r.get(4)?,
                since: crate::reviews::parse_datetime(&r.get::<_, String>(5)?).unwrap_or_default(),
                agent_session: r.get(6)?,
                server_run_ended: r.get(7)?,
            })
        })?
        .collect()
    }

    /// Records whether the agent process that reported the session runs
    /// outside Pinrail. A process has one session at a time, the last it
    /// reported. With `ending`, a session it moved to since stays.
    pub fn set_outside(
        &self,
        agent: &str,
        id: &str,
        process: &(i64, String),
        outside: bool,
        ending: bool,
    ) -> rusqlite::Result<()> {
        let conn = self.conn();
        if outside {
            conn.execute(
                "INSERT INTO outside_processes (pid, proc_started, agent, session)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (pid, proc_started) DO UPDATE
                   SET agent = excluded.agent, session = excluded.session
                   WHERE NOT ?5 AND (agent, session) != (excluded.agent, excluded.session)",
                params![process.0, process.1, agent, id, ending],
            )?;
        } else {
            conn.execute(
                "DELETE FROM outside_processes WHERE pid = ?1 AND proc_started = ?2",
                params![process.0, process.1],
            )?;
        }
        Ok(())
    }

    /// Forgets the processes outside Pinrail that `alive` says have ended.
    pub fn forget_outside(&self, alive: &dyn Fn(i64, &str) -> bool) -> rusqlite::Result<()> {
        let every: Vec<(i64, String)> = self
            .read()
            .prepare("SELECT pid, proc_started FROM outside_processes")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        for (pid, started) in every.iter().filter(|(pid, started)| !alive(*pid, started)) {
            self.conn().execute(
                "DELETE FROM outside_processes WHERE pid = ?1 AND proc_started = ?2",
                params![pid, started],
            )?;
        }
        Ok(())
    }

    /// The process the session's hooks last reported, as its pid and start
    /// time, unless the session stopped.
    pub fn session_process(
        &self,
        agent: &str,
        id: &str,
    ) -> rusqlite::Result<Option<(i64, String)>> {
        self.read()
            .query_row(
                "SELECT pid, proc_started FROM session_presence
                 WHERE agent = ?1 AND session = ?2 AND state != 'stopped'
                   AND pid IS NOT NULL AND proc_started IS NOT NULL",
                params![agent, id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
    }

    /// The session's presence, if its hooks ever reported.
    pub fn presence(&self, agent: &str, id: &str) -> rusqlite::Result<Option<PresenceRow>> {
        read_presence(&self.read(), agent, id)
    }

    /// The agent's own transcript path for the session, when a hook gave it.
    pub fn transcript_path(&self, agent: &str, id: &str) -> rusqlite::Result<Option<String>> {
        Ok(self
            .read()
            .query_row(
                "SELECT transcript_path FROM sessions WHERE agent = ?1 AND id = ?2",
                params![agent, id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten())
    }

    /// The session's turns, oldest first, with their texts.
    /// The session's latest turn, with the agent's transcript of the
    /// session when a hook gave it. `None` for a session with no turn.
    pub fn latest_turn(&self, agent: &str, id: &str) -> rusqlite::Result<Option<LatestTurn>> {
        let conn = self.conn();
        conn.query_row(
            "SELECT t.agent_turn, t.ended_at IS NOT NULL, s.transcript_path
             FROM session_turns t JOIN sessions s ON s.agent = t.agent AND s.id = t.session
             WHERE t.agent = ?1 AND t.session = ?2
             ORDER BY t.started_at DESC, t.turn DESC LIMIT 1",
            params![agent, id],
            |r| {
                Ok(LatestTurn {
                    agent_turn: r.get(0)?,
                    ended: r.get(1)?,
                    transcript: r.get(2)?,
                })
            },
        )
        .optional()
    }

    pub fn turns(&self, agent: &str, id: &str) -> rusqlite::Result<Vec<TurnRow>> {
        let time = |s: String| crate::reviews::parse_datetime(&s).unwrap_or_default();
        let conn = self.read();
        let mut stmt = conn.prepare(
            "SELECT t.id, t.turn, t.agent_turn, t.started_at, t.ended_at, t.end_kind
             FROM session_turns t
             WHERE t.agent = ?1 AND t.session = ?2 ORDER BY t.started_at, t.turn",
        )?;
        let mut messages = conn.prepare(
            "SELECT kind, at, text, cut, taken_at FROM session_turn_messages
             WHERE turn_id = ?1 ORDER BY seq",
        )?;
        let rows: Vec<(i64, TurnRow)> = stmt
            .query_map(params![agent, id], |r| {
                Ok((
                    r.get(0)?,
                    TurnRow {
                        turn: r.get(1)?,
                        agent_turn: r.get(2)?,
                        started_at: time(r.get(3)?),
                        ended_at: r.get::<_, Option<String>>(4)?.map(time),
                        end_kind: r.get(5)?,
                        prompt: None,
                        prompt_cut: false,
                        replies: Vec::new(),
                        queued: Vec::new(),
                    },
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        rows.into_iter()
            .map(|(turn_id, mut row)| {
                let said = messages.query_map(params![turn_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        TurnReply {
                            at: time(r.get(1)?),
                            text: r.get(2)?,
                            cut: r.get(3)?,
                            taken_at: r.get::<_, Option<String>>(4)?.map(time),
                        },
                    ))
                })?;
                for message in said {
                    let (kind, message) = message?;
                    match kind.as_str() {
                        "prompt" => {
                            row.prompt = Some(message.text);
                            row.prompt_cut = message.cut;
                        }
                        "queued" => row.queued.push(message),
                        "reply" => row.replies.push(message),
                        // a kind of a newer build, which this one does not show
                        _ => {}
                    }
                }
                Ok(row)
            })
            .collect()
    }

    /// Deletes the sessions known only from their hooks that reported
    /// nothing since `before`, with all that hangs off them, unless they
    /// hold a work item's claim. Returns how many went.
    pub fn delete_hidden_sessions(&self, before: DateTime<Utc>) -> rusqlite::Result<usize> {
        self.conn().execute(
            "DELETE FROM sessions WHERE hidden = 1 AND COALESCE(
               (SELECT p.updated_at FROM session_presence p
                WHERE p.agent = sessions.agent AND p.session = sessions.id),
               last_at) < ?1
               -- its agent may come back to the item, as one the upgrade
               -- from 0.6.0 hid does
               AND NOT EXISTS (SELECT 1 FROM work_items w
                                WHERE w.claim_agent = sessions.agent AND w.claim_session = sessions.id)",
            params![activity(before)],
        )
    }
}

/// What a presence event carries: the session and its presence, with the
/// attention it asks of the person, which a question or a review waiting
/// on them raises to `needs_you` whatever the agent does.
fn presence_attrs(
    conn: &Connection,
    agent: &str,
    id: &str,
    row: &PresenceRow,
    now: DateTime<Utc>,
) -> rusqlite::Result<Value> {
    let waiting: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM reviews r LEFT JOIN outcomes o ON o.review_id = r.id
           WHERE r.requested_by = ?1 AND r.session = ?2 AND o.review_id IS NULL
             AND (r.expires_at IS NULL OR r.expires_at > ?3))",
        params![agent, id, activity(now)],
        |r| r.get(0),
    )?;
    let attention = crate::presence::attention(Some(row), waiting, now);
    Ok(json!({
        "agent": agent,
        "id": id,
        "presence": crate::presence::to_json(row, attention),
    }))
}

/// The session's presence, as `conn` sees it.
fn read_presence(
    conn: &Connection,
    agent: &str,
    id: &str,
) -> rusqlite::Result<Option<PresenceRow>> {
    let time = |s: String| crate::reviews::parse_datetime(&s).unwrap_or_default();
    conn.query_row(
        "SELECT state, wait_kind, wait_tool, wait_summary, stop_reason, source, pid,
           event_at, state_since, turn, turn_started, finished_at, seen_at, updated_at
         FROM session_presence WHERE agent = ?1 AND session = ?2",
        params![agent, id],
        |r| {
            Ok(PresenceRow {
                state: r.get(0)?,
                wait_kind: r.get(1)?,
                wait_tool: r.get(2)?,
                wait_summary: r.get(3)?,
                stop_reason: r.get(4)?,
                source: r.get(5)?,
                pid: r.get(6)?,
                event_at: time(r.get(7)?),
                state_since: time(r.get(8)?),
                turn: r.get(9)?,
                turn_started: r.get::<_, Option<String>>(10)?.map(time),
                finished_at: r.get::<_, Option<String>>(11)?.map(time),
                seen_at: r.get::<_, Option<String>>(12)?.map(time),
                updated_at: time(r.get(13)?),
            })
        },
    )
    .optional()
}

/// Creates the session the report names, hidden, if there is none yet.
/// A session that exists takes the repository, the branch and the folder
/// the report gives only where it has none, as one Pinrail started with
/// only a folder: what the agent reported itself stays.
fn create_hidden(
    conn: &Connection,
    agent: &str,
    id: &str,
    origin: &Map<String, Value>,
    at: DateTime<Utc>,
) -> rusqlite::Result<()> {
    let origin = super::sessions::settled(conn, agent, id, origin)?;
    let field = |key: &str| origin.get(key).and_then(Value::as_str);
    let repo_id = super::repos::ensure(conn, field("repo"), at)?;
    conn.execute(
        "INSERT INTO sessions (agent, id, repo_id, ref, folder, first_at, last_at, hidden)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, 1)
         ON CONFLICT (agent, id) DO UPDATE SET
           repo_id = COALESCE(repo_id, excluded.repo_id),
           ref = CASE WHEN repo_id IS NULL THEN COALESCE(ref, excluded.ref) ELSE ref END,
           folder = COALESCE(folder, excluded.folder)",
        params![
            agent,
            id,
            repo_id,
            field("ref"),
            field("folder"),
            activity(at)
        ],
    )?;
    Ok(())
}

/// Whether the process is one of an agent that runs outside Pinrail.
fn is_outside(conn: &Connection, process: &(i64, String)) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM outside_processes WHERE pid = ?1 AND proc_started = ?2)",
        params![process.0, process.1],
        |r| r.get(0),
    )
}

/// The agents the session has beside `process`, which ended: its live run
/// first, unless `process` is not `outside` Pinrail and so is that run's own.
fn other_agents(
    conn: &Connection,
    agent: &str,
    id: &str,
    process: &(i64, String),
    outside: bool,
) -> rusqlite::Result<Vec<OtherAgent>> {
    let mut others = Vec::new();
    if outside {
        others = conn
            .prepare(
                "SELECT r.pid, r.proc_started FROM run_sessions b JOIN runs r ON r.id = b.run_id
                 WHERE b.agent = ?1 AND b.session = ?2 AND b.unbound_at IS NULL
                   AND r.state != 'ended'",
            )?
            .query_map(params![agent, id], |r| {
                let pid: Option<i64> = r.get(0)?;
                Ok(OtherAgent::Run(pid.zip(r.get(1)?)))
            })?
            .collect::<Result<_, _>>()?;
    }
    let mut stmt = conn.prepare(
        "SELECT pid, proc_started FROM outside_processes
         WHERE agent = ?1 AND session = ?2 AND NOT (pid = ?3 AND proc_started = ?4)
         ORDER BY rowid DESC",
    )?;
    let processes = stmt.query_map(params![agent, id, process.0, process.1], |r| {
        Ok(OtherAgent::Outside((r.get(0)?, r.get(1)?)))
    })?;
    for process in processes {
        others.push(process?);
    }
    Ok(others)
}

/// Keeps the session's turns as the report says, whenever it fired: a
/// prompt opens a turn and ends one still open before it as interrupted,
/// since hooks report no interrupt; the end of a turn closes the latest
/// turn that started before it, even one that already ended, whose end and
/// reply it then replaces; the end of the session closes the open turn as
/// `ended`.
#[allow(clippy::too_many_arguments)]
fn record_turns(
    conn: &Connection,
    agent: &str,
    id: &str,
    report: &Report,
    at: &str,
    now: &str,
    keep_texts: bool,
    late: bool,
) -> rusqlite::Result<Option<(i64, Option<String>)>> {
    let changed = match &report.event {
        // a prompt whose turn the session has is that turn's prompt, as one
        // the core took from the transcript before its slow hook came, or a
        // message the person queued while the agent works on the turn,
        // which the turn keeps
        ReportEvent::Prompt { prompt }
            if report.agent_turn.is_some()
                && conn
                    .query_row(
                        "SELECT 1 FROM session_turns
                         WHERE agent = ?1 AND session = ?2 AND agent_turn = ?3",
                        params![agent, id, report.agent_turn],
                        |_| Ok(()),
                    )
                    .optional()?
                    .is_some() =>
        {
            // a queued message is news for the thread at once
            let queued = keep_texts
                && match prompt {
                    Some(prompt) => {
                        let turn = report.agent_turn.as_deref();
                        queue_prompt(conn, agent, id, turn, report, prompt, at)?
                    }
                    None => false,
                };
            match queued {
                true => Some((latest_turn(conn, agent, id)?, None)),
                false => None,
            }
        }
        ReportEvent::Prompt { prompt } => {
            conn.execute(
                "UPDATE session_turns SET ended_at = ?3, end_kind = 'interrupted'
                 WHERE agent = ?1 AND session = ?2 AND ended_at IS NULL AND started_at <= ?3",
                params![agent, id, at],
            )?;
            conn.execute(
                "INSERT INTO session_turns (agent, session, turn, agent_turn, started_at)
                 VALUES (?1, ?2, (SELECT COALESCE(MAX(turn), 0) + 1 FROM session_turns
                                  WHERE agent = ?1 AND session = ?2), ?4, ?3)",
                params![agent, id, at, report.agent_turn],
            )?;
            let turn_id = conn.last_insert_rowid();
            if keep_texts && prompt.is_some() {
                add_message(
                    conn,
                    turn_id,
                    "prompt",
                    at,
                    cut(prompt, PROMPT_CHARS).as_deref().unwrap_or_default(),
                    report.cut || longer(prompt, PROMPT_CHARS),
                )?;
            }
            late_prompt(conn, agent, id, turn_id, at, late)?;
            let number: i64 = conn.query_row(
                "SELECT turn FROM session_turns WHERE id = ?1",
                [turn_id],
                |r| r.get(0),
            )?;
            // a new turn is the session's activity, and brings it back from
            // the archive
            conn.execute(
                "UPDATE sessions SET last_at = MAX(last_at, ?3), archived_at = NULL
                 WHERE agent = ?1 AND id = ?2",
                params![agent, id, now],
            )?;
            Some((number, None))
        }
        ReportEvent::TurnEnded { end, reply } => {
            // only work that finished continues a turn that already ended:
            // an interrupt, such as Claude Code's idle prompt a minute
            // later, leaves a finished turn as it was
            let continued = end != "interrupted";
            // the agent's own turn id finds its turn exactly; without one,
            // the turn that ran when the end fired
            // an interrupt and a failure of one turn, as Cursor reports
            // Ctrl+C in either order, end it as interrupted
            let interrupt = end == "interrupted";
            let named: Option<(i64, Option<String>)> = match &report.agent_turn {
                Some(turn) => conn
                    .query_row(
                        "SELECT id, end_kind FROM session_turns
                         WHERE agent = ?1 AND session = ?2 AND agent_turn = ?3
                           AND (?4 OR ended_at IS NULL OR end_kind = 'interrupted'
                                OR (?5 AND end_kind = 'failed'))",
                        params![agent, id, turn, continued, interrupt],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?,
                None => None,
            };
            if end == "failed"
                && named
                    .as_ref()
                    .is_some_and(|(_, kind)| kind.as_deref() == Some("interrupted"))
            {
                return Ok(None);
            }
            let named = named.map(|(turn, _)| turn);
            let turn = match named {
                Some(turn) => Some(turn),
                // the terminal's end carries no reply: it closes only a turn
                // still open, and leaves one a hook ended with its reply
                None if report.source == Source::Terminal => conn
                    .query_row(
                        "SELECT id FROM session_turns
                         WHERE agent = ?1 AND session = ?2 AND ended_at IS NULL
                         ORDER BY started_at DESC, turn DESC LIMIT 1",
                        params![agent, id],
                        |r| r.get(0),
                    )
                    .optional()?,
                None => turn_at(conn, agent, id, at, continued)?,
            };
            match turn {
                Some(turn) => {
                    let excerpt = Excerpt {
                        text: cut(reply, REPLY_CHARS),
                        cut: report.cut || longer(reply, REPLY_CHARS),
                    };
                    close(conn, turn, end, at, excerpt, keep_texts)?;
                    Some((number_of(conn, turn)?, Some(end.clone())))
                }
                None => None,
            }
        }
        ReportEvent::Ended { .. } => match turn_at(conn, agent, id, at, false)? {
            Some(turn) => {
                let excerpt = Excerpt {
                    text: None,
                    cut: false,
                };
                close(conn, turn, "ended", at, excerpt, false)?;
                Some((number_of(conn, turn)?, Some("ended".to_string())))
            }
            None => None,
        },
        // a message the agent says it queued goes to its latest turn
        ReportEvent::Queued { prompt } => {
            let queued = keep_texts
                && match prompt {
                    Some(prompt) => queue_prompt(conn, agent, id, None, report, prompt, at)?,
                    None => false,
                };
            match queued {
                true => Some((latest_turn(conn, agent, id)?, None)),
                false => None,
            }
        }
        ReportEvent::Started { .. } | ReportEvent::Working | ReportEvent::NeedsInput { .. } => None,
    };
    // the agent takes the messages queued before a tool call finished, as
    // Claude Code does, and the rest when its turn ends
    let taken = match &report.event {
        ReportEvent::Working if report.source == Source::Hook => {
            take_queued(conn, agent, id, at, false)?
        }
        ReportEvent::TurnEnded { .. } => take_queued(conn, agent, id, at, true)?,
        _ => false,
    };
    if changed.is_none() && taken {
        return Ok(Some((latest_turn(conn, agent, id)?, None)));
    }
    Ok(changed)
}

/// The number of a turn, by its row id.
fn number_of(conn: &Connection, turn_id: i64) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT turn FROM session_turns WHERE id = ?1",
        [turn_id],
        |r| r.get(0),
    )
}

/// Puts a prompt that arrived after reports that fired later in its place:
/// an end that arrived before it, and fired after it, is its turn's, and a
/// turn that started after it ends it. The turns are numbered again in the
/// order they started.
///
/// An end that arrived before its prompt had first closed the turn before,
/// replacing that turn's end and reply, which cannot be restored: the turn
/// before is left ending where this one began, with no reply. Claude Code
/// runs its hooks one at a time, so this needs a turn that ends within
/// moments of its prompt and hooks that run apart, as Codex's do.
fn late_prompt(
    conn: &Connection,
    agent: &str,
    id: &str,
    turn_id: i64,
    at: &str,
    late: bool,
) -> rusqlite::Result<()> {
    // a turn before it that a later prompt cut short was cut short here
    conn.execute(
        "UPDATE session_turns SET ended_at = ?4
         WHERE agent = ?1 AND session = ?2 AND id <> ?3 AND started_at < ?4
           AND end_kind = 'interrupted' AND ended_at > ?4",
        params![agent, id, turn_id, at],
    )?;
    // the turn before it, if an end that fired after this prompt closed it.
    // Only a prompt that arrived after a newer report is late: one whose
    // hook clock merely stepped back leaves the turns as they are
    if !late {
        return renumber_after(conn, agent, id, turn_id, at);
    }
    let before: Option<(i64, String, String)> = conn
        .query_row(
            "SELECT id, ended_at, end_kind FROM session_turns
             WHERE agent = ?1 AND session = ?2 AND id <> ?3 AND started_at < ?4
               AND ended_at > ?4 AND end_kind <> 'interrupted'
             ORDER BY started_at DESC LIMIT 1",
            params![agent, id, turn_id, at],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    if let Some((previous, ended_at, end_kind)) = before {
        conn.execute(
            "UPDATE session_turns SET ended_at = ?2, end_kind = ?3 WHERE id = ?1",
            params![turn_id, ended_at, end_kind],
        )?;
        // its own end is not known any more: it was cut short here
        conn.execute(
            "UPDATE session_turns SET ended_at = ?2, end_kind = 'interrupted' WHERE id = ?1",
            params![previous, at],
        )?;
        // the reply goes with its end, after what the turn says already
        let replies: Vec<i64> = conn
            .prepare(
                "SELECT id FROM session_turn_messages WHERE turn_id = ?1 AND kind = 'reply'
                 ORDER BY seq",
            )?
            .query_map(params![previous], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for reply in replies {
            conn.execute(
                "UPDATE session_turn_messages SET turn_id = ?2, seq = ?3 WHERE id = ?1",
                params![reply, turn_id, next_seq(conn, turn_id)?],
            )?;
        }
    }
    renumber_after(conn, agent, id, turn_id, at)
}

/// Ends the turn where a later one starts, if one does, and numbers the
/// turns again in the order they started.
fn renumber_after(
    conn: &Connection,
    agent: &str,
    id: &str,
    turn_id: i64,
    at: &str,
) -> rusqlite::Result<()> {
    let next: Option<String> = conn
        .query_row(
            "SELECT MIN(started_at) FROM session_turns
             WHERE agent = ?1 AND session = ?2 AND started_at > ?3",
            params![agent, id, at],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    if let Some(next) = next {
        conn.execute(
            "UPDATE session_turns SET ended_at = ?2, end_kind = 'interrupted'
             WHERE id = ?1 AND ended_at IS NULL",
            params![turn_id, next],
        )?;
        conn.execute(
            "UPDATE session_turns SET turn = -turn WHERE agent = ?1 AND session = ?2",
            params![agent, id],
        )?;
        conn.execute(
            "UPDATE session_turns SET turn = (
               SELECT COUNT(*) FROM session_turns t
               WHERE t.agent = session_turns.agent AND t.session = session_turns.session
                 AND (t.started_at < session_turns.started_at
                      OR (t.started_at = session_turns.started_at AND t.id <= session_turns.id)))
             WHERE agent = ?1 AND session = ?2",
            params![agent, id],
        )?;
    }
    Ok(())
}

/// The turn that ran at `at`: the latest that started by then. With
/// `continued`, also one that already ended, since work that went on after
/// its end, such as a subagent's result handed back, belongs to it; without,
/// only one still open, or ended as interrupted by a later prompt.
fn turn_at(
    conn: &Connection,
    agent: &str,
    id: &str,
    at: &str,
    continued: bool,
) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        "SELECT id FROM session_turns
         WHERE agent = ?1 AND session = ?2 AND started_at < ?3
           AND (?4 OR ended_at IS NULL OR (end_kind = 'interrupted' AND ended_at >= ?3))
         ORDER BY started_at DESC, turn DESC LIMIT 1",
        params![agent, id, at, continued],
        |r| r.get(0),
    )
    .optional()
}

/// Ends the turn as `end` at `at`, with the agent's reply when the texts are
/// kept.
fn close(
    conn: &Connection,
    turn_id: i64,
    end: &str,
    at: &str,
    reply: Excerpt,
    keep_texts: bool,
) -> rusqlite::Result<()> {
    let went_on: bool = conn.query_row(
        "SELECT COALESCE(end_kind = 'done', 0) FROM session_turns WHERE id = ?1",
        params![turn_id],
        |r| r.get(0),
    )?;
    conn.execute(
        "UPDATE session_turns SET ended_at = ?2, end_kind = ?3 WHERE id = ?1",
        params![turn_id, at, end],
    )?;
    // A turn that finished and finishes again went on, as when a background
    // job ends: its new reply is another message, after the first. Any other
    // end, such as a failed turn that then finished, takes the turn's reply
    // over, none included.
    if !(went_on && end == "done") {
        conn.execute(
            "DELETE FROM session_turn_messages WHERE turn_id = ?1 AND kind = 'reply'",
            params![turn_id],
        )?;
    }
    if keep_texts && let Some(text) = &reply.text {
        add_message(conn, turn_id, "reply", at, text, reply.cut)?;
    }
    Ok(())
}

/// The number the turn's next message takes.
fn next_seq(conn: &Connection, turn_id: i64) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM session_turn_messages WHERE turn_id = ?1",
        params![turn_id],
        |r| r.get(0),
    )
}

/// Adds a message of `kind` to the turn, after what it says already.
fn add_message(
    conn: &Connection,
    turn_id: i64,
    kind: &str,
    at: &str,
    text: &str,
    cut: bool,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO session_turn_messages (turn_id, seq, kind, at, text, cut)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![turn_id, next_seq(conn, turn_id)?, kind, at, text, cut],
    )?;
    Ok(())
}

/// Keeps `prompt` as a message queued in the turn the agent's `turn` id
/// names, or without one in the session's latest turn, unless it is the
/// turn's own prompt or the message the turn queued last. Answers whether
/// it kept it.
fn queue_prompt(
    conn: &Connection,
    agent: &str,
    id: &str,
    turn: Option<&str>,
    report: &Report,
    prompt: &str,
    at: &str,
) -> rusqlite::Result<bool> {
    let found: Option<(i64, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT t.id,
               (SELECT m.text FROM session_turn_messages m
                WHERE m.turn_id = t.id AND m.kind = 'prompt'),
               (SELECT m.text FROM session_turn_messages m
                WHERE m.turn_id = t.id AND m.kind = 'queued' ORDER BY m.seq DESC LIMIT 1)
             FROM session_turns t
             WHERE t.agent = ?1 AND t.session = ?2 AND (?3 IS NULL OR t.agent_turn = ?3)
             ORDER BY t.started_at DESC, t.turn DESC LIMIT 1",
            params![agent, id, turn],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((turn_id, own, last)) = found else {
        return Ok(false);
    };
    let whole = Some(prompt.to_string());
    let text = cut(&whole, PROMPT_CHARS).unwrap_or_default();
    // the transcript's prompt has no preamble, and the hook's may have one
    let own =
        own.is_some_and(|own| crate::preamble::without(&own) == crate::preamble::without(prompt));
    if own || last.as_deref() == Some(text.as_str()) {
        return Ok(false);
    }
    let cut = report.cut || longer(&whole, PROMPT_CHARS);
    add_message(conn, turn_id, "queued", at, &text, cut)?;
    Ok(true)
}

/// Marks the session's messages queued before `at`, or also at `at` with
/// `including`, as taken then. Answers whether any was.
fn take_queued(
    conn: &Connection,
    agent: &str,
    id: &str,
    at: &str,
    including: bool,
) -> rusqlite::Result<bool> {
    let taken = conn.execute(
        "UPDATE session_turn_messages SET taken_at = ?3
         WHERE kind = 'queued' AND taken_at IS NULL AND (at < ?3 OR (?4 AND at = ?3))
           AND turn_id IN (SELECT id FROM session_turns WHERE agent = ?1 AND session = ?2)",
        params![agent, id, at, including],
    )?;
    Ok(taken > 0)
}

/// The number of the session's latest turn.
fn latest_turn(conn: &Connection, agent: &str, id: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COALESCE(MAX(turn), 0) FROM session_turns WHERE agent = ?1 AND session = ?2",
        params![agent, id],
        |r| r.get(0),
    )
}
