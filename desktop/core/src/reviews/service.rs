//! The reviews service: submit, read, list, decide, withdraw, discard,
//! wait, expire.
//!
//! Writes go to the database, then out on the bus. Status transitions are
//! `pending -> decided | withdrawn | discarded | expired` and nothing else;
//! the database enforces that with the primary key on `outcomes`, so a
//! review ends once, whichever way, and no two racing endings both win.

use crate::telemetry::{self, Event as TelemetryEvent, Name, Telemetry};
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Datelike, Utc};
use serde_json::{Map, Value};

use super::model::{Decision, Kind, Review, Source, Via, parse_datetime};
use super::{feedback, questions};
use crate::attachments::{Attachments, Presence, ReviewAttachment};
use crate::db::{
    Db, Deleted, Event, EventActor, EventSubject, Filters, MessageRow, NewEvent, NotStored,
    OpenStage, SessionFilters, SessionRow, StageRow, StatusKind, StatusRow, delivered_notice,
    message_notice, status_notice,
};
use crate::error::{Error, Violation};
use crate::events::{self, Bus, Notice};
use crate::plugins::{Plugin, Registry};

const DEFAULT_LIMIT: usize = 100;
/// The longest status an agent can report, in characters.
const STATUS_MAX: usize = 200;
/// The longest note, in characters.
const NOTE_MAX: usize = 10_000;
/// The longest message to the agent, in characters.
/// The longest message to an agent's next status.
const MESSAGE_MAX: usize = 4_000;
/// The longest message typed into the terminal of an agent Pinrail runs,
/// which takes a longer prompt than a status prints.
const TYPED_MESSAGE_MAX: usize = 16_000;

/// One page of a listing; see `Reviews::listing`.
#[derive(Debug)]
pub struct Listing {
    pub reviews: Vec<Review>,
    /// every review the filters match, whatever the cursor, offset or limit
    pub total: usize,
    /// whether a next page exists; `next_cursor` fetches it
    pub has_more: bool,
    pub next_cursor: Option<String>,
    /// the filter menus' values, when asked for
    pub facets: Option<crate::db::Facets>,
}
const MAX_LIMIT: usize = 500;

/// What an agent waiting on a review is told when the person deletes its
/// repository from the app.
const DELETED_REASON: &str = "The person deleted this repository from Pinrail, with its reviews.";
/// What an agent waiting on a review is told when the person deletes it.
const REVIEW_DELETED_REASON: &str = "The person deleted this review from Pinrail.";

/// How long a session known only from its hooks stays without a report.
pub const HIDDEN_DAYS: i64 = 7;

#[derive(Debug, Clone)]
pub struct Reviews {
    db: Arc<Db>,
    registry: Arc<Registry>,
    bus: Bus,
    user: String,
    attachments: Attachments,
    telemetry: Arc<Telemetry>,
}

/// A submission that passed every check, ready to store.
struct Checked<'a> {
    attrs: &'a Map<String, Value>,
    origin: Map<String, Value>,
    kind: Kind,
    /// the plugin that renders it; none for questions
    plugin: Option<Arc<Plugin>>,
    payload: Value,
    attachments: Vec<ReviewAttachment>,
    /// the work items it belongs to
    items: Vec<crate::db::ItemTag>,
}

/// The refusal for a round that already has a newer round.
/// The page size a listing asks for, within the server's bounds: the
/// default when none is given.
fn clamp_limit(limit: usize) -> usize {
    match limit {
        0 => DEFAULT_LIMIT,
        n => n.min(MAX_LIMIT),
    }
}

fn already_revised(id: &str, newer: &str) -> String {
    format!("review {id} already has a newer round, {newer}; revise that one")
}

impl Reviews {
    pub(crate) fn new(
        db: Arc<Db>,
        registry: Arc<Registry>,
        bus: Bus,
        user: String,
        attachments: Attachments,
        telemetry: Arc<Telemetry>,
    ) -> Self {
        Reviews {
            db,
            registry,
            bus,
            user,
            attachments,
            telemetry,
        }
    }

    /// Submits a review from a request body. `plugin` and `title` are
    /// required; `origin`, `payload`, `revises`, `expires_at` and
    /// `requested_by` are optional. Every failure is `invalid` with
    /// violations pointing into the body.
    pub fn submit(&self, body: &Value, actor: Option<&str>) -> Result<Review, Error> {
        self.submit_once(body, actor).map(|(review, _)| review)
    }

    /// Why a review from a session holding several items must name the
    /// ones it is for: the keys it holds, and the two ways to say so.
    fn name_the_items(&self, held: &[String]) -> Result<String, Error> {
        let mut keys = Vec::new();
        for id in held {
            if let Ok(item) = self.db.item(&crate::items::ItemRef::Id(id.clone()), None)? {
                keys.push(item.key.to_string());
            }
        }
        keys.sort();
        let listed = match keys.split_last() {
            Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
            _ => keys.join(""),
        };
        Ok(format!(
            "must name the work items it is for, since the session holds {listed}: \
             name them with --item, or send it for none with --no-item"
        ))
    }

    /// The work items a new review belongs to: those `items` names, by
    /// their keys or their numbers in the origin's repository, none for an
    /// empty list; without `items`, those of the round it revises, or else
    /// the item the session holds a claim of. A session that holds several
    /// must name them, since only the agent knows which it is about.
    fn items_for(
        &self,
        attrs: &Map<String, Value>,
        origin: &Map<String, Value>,
    ) -> Result<Vec<crate::db::ItemTag>, Error> {
        let ids: Vec<String> = match attrs.get("items") {
            Some(Value::Array(named)) => {
                let repo = origin.get("repo").and_then(Value::as_str);
                let mut ids = Vec::new();
                for (i, named) in named.iter().enumerate() {
                    let path = format!("/items/{i}");
                    let Some(named) = named.as_str() else {
                        return Err(Error::invalid(
                            path,
                            "must be an item's key, such as PIN-42",
                        ));
                    };
                    let item = crate::items::ItemRef::parse(named)
                        .map_err(|e| Error::invalid(path.clone(), e))?;
                    match self.db.item(&item, repo)? {
                        Ok(found) if !ids.contains(&found.id) => ids.push(found.id),
                        Ok(_) => {}
                        Err(refused) => return Err(Error::invalid(path, refused.to_string())),
                    }
                }
                ids
            }
            Some(_) => {
                return Err(Error::invalid(
                    "/items",
                    "must be a list of item keys, such as [\"PIN-42\"]",
                ));
            }
            None => {
                let revised = attrs.get("revises").and_then(Value::as_str);
                let agent = attrs.get("requested_by").and_then(Value::as_str);
                let session = attrs.get("session").and_then(Value::as_str);
                match (revised, agent, session) {
                    (Some(revised), _, _) => self.db.items_of_review(revised)?,
                    (None, Some(agent), Some(session)) => {
                        // the agent names its session by its own id
                        let held = match self.db.find_session(agent, session)? {
                            Some(session) => self.db.session_claims(agent, &session)?,
                            None => Vec::new(),
                        };
                        // with several, only the agent knows which it is about
                        if held.len() > 1 {
                            return Err(Error::invalid("/items", self.name_the_items(&held)?));
                        }
                        held
                    }
                    _ => Vec::new(),
                }
            }
        };
        let mut found = Vec::new();
        for id in ids {
            if let Ok(w) = self.db.item(&crate::items::ItemRef::Id(id), None)? {
                found.push(w);
            }
        }
        // in the order a read gives them
        found.sort_by(|a, b| (&a.key.prefix, a.key.number).cmp(&(&b.key.prefix, b.key.number)));
        Ok(found
            .into_iter()
            .map(|w| crate::db::ItemTag {
                id: w.id,
                key: w.key.to_string(),
                title: w.title,
            })
            .collect())
    }

    /// The bundle a new review records: the installed one, which for a
    /// linked plugin is its folder as it was captured when it was fetched.
    fn bundle_of(&self, plugin: &crate::plugins::Plugin) -> Result<String, Error> {
        match plugin.install.as_ref() {
            Some(install) => install
                .bundle
                .clone()
                .ok_or_else(|| Error::Internal(format!("{} has no bundle", plugin.name))),
            None => Err(Error::Internal(format!("{} is not installed", plugin.name))),
        }
    }

    /// As `submit`, and whether the review is new: a submission the same as
    /// a review still pending, as an agent that runs its command again
    /// sends, answers that review instead of creating a second one.
    pub fn submit_once(&self, body: &Value, actor: Option<&str>) -> Result<(Review, bool), Error> {
        let Checked {
            attrs,
            origin,
            kind,
            plugin,
            payload,
            attachments,
            items,
        } = self.check(body, Presence::Stored)?;
        let summary = match &plugin {
            Some(plugin) => plugin
                .summary
                .request
                .as_ref()
                .and_then(|rules| rules.derive(&payload)),
            None if kind == Kind::Question => questions::request_summary(&payload),
            None => None,
        };
        let review = Review {
            id: crate::id::next(),
            kind,
            plugin: plugin.as_ref().map(|p| p.name.clone()).unwrap_or_default(),
            plugin_version: plugin
                .as_ref()
                .map(|p| p.version.clone())
                .unwrap_or_default(),
            plugin_bundle: plugin.as_deref().map(|p| self.bundle_of(p)).transpose()?,
            title: attrs["title"].as_str().unwrap_or_default().to_string(),
            origin,
            requested_by: attrs
                .get("requested_by")
                .and_then(Value::as_str)
                .map(str::to_string),
            session: self.session_of(
                attrs.get("requested_by").and_then(Value::as_str),
                attrs.get("session").and_then(Value::as_str),
            )?,
            created_at: Utc::now(),
            expires_at: attrs
                .get("expires_at")
                .and_then(Value::as_str)
                .and_then(parse_datetime),
            revises: attrs
                .get("revises")
                .and_then(Value::as_str)
                .map(str::to_string),
            summary,
            payload: Some(payload),
            decision: None,
            agent_note: None,
            withdrawn_at: None,
            withdrawn_reason: None,
            withdrawn_by: None,
            withdrawn_via: None,
            withdrawn_session: None,
            discarded_at: None,
            discarded_by: None,
            discarded_reason: None,
            discarded_via: None,
            discarded_session: None,
            attachments_total: (
                attachments.len() as u64,
                attachments.iter().map(|a| a.size).sum(),
            ),
            attachments,
            starred_at: None,
            // a new round of a starred review is starred through its last
            starred: match attrs.get("revises").and_then(Value::as_str) {
                Some(last) => self.db.is_starred(last)?,
                None => false,
            },
            project: None,
            items,
        };
        // the notice and the answer name the project as a read would
        let mut review = review;
        if let Some(repo) = review.origin.get("repo").and_then(Value::as_str) {
            review.project = self.db.project_of_repo(repo)?;
        }
        let event_id = match self.db.insert_review_once(&review, actor) {
            Ok(Ok(event_id)) => event_id,
            Ok(Err(NotStored::Twin(existing))) => return Ok((self.get(&existing)?, false)),
            Ok(Err(NotStored::RevisesGone(id))) => {
                return Err(Error::invalid("/revises", format!("unknown review {id}")));
            }
            Ok(Err(NotStored::FileGone(name))) => {
                return Err(Error::invalid(
                    format!("/attachments/{name}/sha256"),
                    "not uploaded: PUT /api/v1/attachments/{sha256} first",
                ));
            }
            // another submission revised the same round a moment earlier
            // (the only unique index a new review can collide on)
            Err(rusqlite::Error::SqliteFailure(error, _))
                if error.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE =>
            {
                let revised = review.revises.clone().unwrap_or_default();
                let newer = self.db.newer_round(&revised)?.unwrap_or_default();
                return Err(Error::invalid(
                    "/revises",
                    already_revised(&revised, &newer),
                ));
            }
            Err(e) => return Err(e.into()),
        };
        self.publish(event_id, events::CREATED, &review);
        // a round still waiting when a newer one arrives is superseded: its
        // waiting agent is told, and the inbox shows only the newer round
        if let Some(revised) = &review.revises {
            let reason = format!("superseded by {}", review.id);
            let by = review.requested_by.as_deref();
            match self.withdrawal(revised, Some(&reason), by, None, review.session.as_deref()) {
                Ok(_) | Err(Error::NotPending(_)) => {}
                Err(e) => return Err(e),
            }
        }
        Ok((review, true))
    }

    /// The session an agent names by its own id, `session`, by Pinrail's
    /// id: created, hidden, when it is new. Without the agent, the session
    /// of any agent with that id, if there is one.
    pub fn session_of(
        &self,
        agent: Option<&str>,
        session: Option<&str>,
    ) -> Result<Option<String>, Error> {
        let Some(session) = session.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(None);
        };
        Ok(match agent.map(str::trim).filter(|a| !a.is_empty()) {
            Some(agent) => Some(self.db.resolve_session(agent, session, Utc::now())?.0),
            None => self
                .db
                .find_session_of_any_agent(session)?
                .map(|(_, id)| id),
        })
    }

    /// The session an agent names by its own id, by Pinrail's id, if Pinrail
    /// knows it.
    pub fn find_session(&self, agent: &str, agent_session: &str) -> Result<Option<String>, Error> {
        Ok(self.db.find_session(agent, agent_session)?)
    }

    /// A session as `(agent, id)`, by Pinrail's id, named by Pinrail's id,
    /// or as `<agent>/<id>` with the agent's own id.
    pub fn known_session(&self, named: &str) -> Result<Option<(String, String)>, Error> {
        Ok(match named.split_once('/') {
            Some((agent, id)) => self.db.known_session(Some(agent), id)?,
            None => self.db.known_session(None, named)?,
        })
    }

    /// The session another agent's session acts from, as `{agent,
    /// session}` names it in `field`: by Pinrail's id or the agent's own.
    /// `None` when the body names none; refused when Pinrail does not know
    /// it.
    pub fn acting_session(
        &self,
        body: &Value,
        field: &str,
    ) -> Result<Option<(String, String)>, Error> {
        let named = match body.get(field) {
            None | Some(Value::Null) => return Ok(None),
            Some(named) => named,
        };
        let (Some(agent), Some(session)) = (named["agent"].as_str(), named["session"].as_str())
        else {
            return Err(Error::invalid(
                format!("/{field}"),
                "must name an agent and its session",
            ));
        };
        match self.db.known_session(Some(agent), session)? {
            Some(found) => Ok(Some(found)),
            None => Err(Error::invalid(
                format!("/{field}"),
                format!("names a session of {agent} that Pinrail does not know"),
            )),
        }
    }

    /// Runs every check a submission gets and stores nothing: the plugin
    /// that would render the review, none for questions, or the violations
    /// `submit` would give. Attachments are checked as described, not for
    /// being uploaded, so a dry run can come before the uploads.
    pub fn validate(&self, body: &Value) -> Result<Option<Arc<Plugin>>, Error> {
        self.check(body, Presence::Described)
            .map(|checked| checked.plugin)
    }

    fn check<'a>(&self, body: &'a Value, presence: Presence) -> Result<Checked<'a>, Error> {
        let Value::Object(attrs) = body else {
            return Err(Error::invalid("", "must be a JSON object"));
        };
        let kind = self.envelope_violations(attrs)?;
        let payload = attrs
            .get("payload")
            .cloned()
            .unwrap_or(Value::Object(Map::new()));
        let plugin = match kind {
            Kind::Review => {
                let plugin_name = attrs["plugin"].as_str().unwrap_or_default();
                self.capture(plugin_name)?;
                Some(self.registry.fetch(plugin_name)?)
            }
            Kind::Question | Kind::Feedback => None,
        };
        let violations: Vec<Violation> = match (&plugin, kind) {
            (Some(plugin), _) => plugin.validate_payload(&payload),
            (None, Kind::Feedback) => feedback::check_payload(&payload),
            (None, _) => questions::check_payload(&payload),
        }
        .into_iter()
        .map(|v| Violation::new(format!("/payload{}", v.path), v.message))
        .collect();
        if !violations.is_empty() {
            return Err(Error::Invalid(violations));
        }
        let attachments = match kind {
            Kind::Question => {
                self.attachments
                    .check_questions(attrs.get("attachments"), &payload, presence)?
            }
            Kind::Feedback => self
                .attachments
                .check_feedback(attrs.get("attachments"), presence)?,
            Kind::Review => self.attachments.check(
                attrs.get("attachments"),
                plugin.as_ref().and_then(|p| p.attachments.as_ref()),
                &payload,
                presence,
            )?,
        };
        let text = |key: &str| attrs.get(key).and_then(Value::as_str);
        let origin = match (text("requested_by"), text("session")) {
            (Some(agent), Some(session)) => {
                let session = self.db.known_session(Some(agent.trim()), session.trim())?;
                let session = session.as_ref().map(|(_, id)| id.as_str());
                let mut origin = self.origin_of(attrs.get("origin"), agent.trim(), session)?;
                // what a chat sends is in no repository
                if let Some(session) = session
                    && self.db.is_chat(agent.trim(), session)?
                {
                    origin.remove("repo");
                    origin.remove("ref");
                }
                origin
            }
            _ => Review::normalize_origin(attrs.get("origin")),
        };
        let items = self.items_for(attrs, &origin)?;
        Ok(Checked {
            attrs,
            origin,
            kind,
            plugin,
            payload,
            attachments,
            items,
        })
    }

    /// The `origin` of a request as it is kept, with the session's own
    /// repository when it comes from a clone nested in the session's
    /// checkout.
    fn origin_of(
        &self,
        given: Option<&Value>,
        agent: &str,
        session: Option<&str>,
    ) -> Result<Map<String, Value>, Error> {
        let mut origin = Review::normalize_origin(given);
        let inside = given.and_then(|o| o.get("inside")).and_then(Value::as_str);
        if let (Some(inside), Some(session)) = (inside, session) {
            self.db.stay(agent, session, inside, &mut origin)?;
        }
        Ok(origin)
    }

    /// The sessions the filters admit, those waiting for the person first,
    /// and how many there are in all.
    pub fn sessions(&self, filters: &SessionFilters) -> Result<(Vec<SessionRow>, usize), Error> {
        Ok(self.db.sessions(filters, Utc::now())?)
    }

    /// The projects of all the sessions, and whether a session has none.
    pub fn session_projects(&self) -> Result<(Vec<String>, bool), Error> {
        Ok(self.db.session_projects()?)
    }

    /// A session and what was sent from it, oldest first: its questions
    /// with their payloads, which the thread shows, and its reviews without.
    pub fn session(&self, agent: &str, id: &str) -> Result<(SessionRow, Vec<Review>), Error> {
        let session = self.session_row(agent, id)?;
        let items = self.session_items(agent, id, None)?;
        Ok((session, items))
    }

    /// A session, without what was sent from it.
    pub fn session_row(&self, agent: &str, id: &str) -> Result<SessionRow, Error> {
        self.db
            .session(agent, id, Utc::now())?
            .ok_or_else(|| Error::NotFound(format!("session {id} of {agent}")))
    }

    /// Waits up to `timeout` for the session to reach what `wait` asks for,
    /// and answers it then, or `None` when the time runs out. The session
    /// is read again on every notice, since its attention follows its
    /// reports, reviews, statuses and runs, and every few seconds, since it
    /// also follows the time.
    pub async fn wait_session(
        &self,
        agent: &str,
        id: &str,
        wait: &SessionWait,
        timeout: Duration,
    ) -> Result<Option<SessionRow>, Error> {
        const RECHECK: Duration = Duration::from_secs(5);
        let mut rx = self.bus.subscribe();
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let session = self.session_row(agent, id)?;
            let message = match wait.message {
                None => None,
                Some(message) => Some(self.message(agent, id, message)?.ok_or_else(|| {
                    Error::NotFound(format!("message {message} of session {id}"))
                })?),
            };
            if wait.reached(&session, message.as_ref()) {
                return Ok(Some(session));
            }
            let now = tokio::time::Instant::now();
            if now >= deadline {
                return Ok(None);
            }
            tokio::select! {
                notice = rx.recv() => {
                    if let Err(tokio::sync::broadcast::error::RecvError::Closed) = notice {
                        return Ok(None);
                    }
                }
                _ = tokio::time::sleep_until(deadline.min(now + RECHECK)) => {}
            }
        }
    }

    /// The news of `sessions`, or of every session that `waiter` started
    /// when it is `None`, that `waiter` was not told of: waits for some, at
    /// most `timeout`, and answers `None` when none came. Each session comes
    /// with its news. When no agent of theirs runs, nothing can come, and it
    /// answers none at once. [`Self::news_told`] marks them as told.
    pub async fn wait_news(
        &self,
        waiter: &(String, String),
        sessions: Option<&[(String, String)]>,
        timeout: Duration,
    ) -> Result<Option<Vec<(SessionRow, crate::db::SessionNews)>>, Error> {
        const RECHECK: Duration = Duration::from_secs(5);
        let mut rx = self.bus.subscribe();
        let deadline = tokio::time::Instant::now() + timeout;
        // the whole story of a session it started, and of another from now on
        if let Some(sessions) = sessions {
            let children = self.db.child_sessions(waiter)?;
            for (_, session) in sessions.iter().filter(|s| !children.contains(s)) {
                self.db.follow_news(&waiter.1, session)?;
            }
        }
        loop {
            let watched = match sessions {
                Some(sessions) => sessions.to_vec(),
                None => self.db.child_sessions(waiter)?,
            };
            let mut found = Vec::new();
            let mut runs = false;
            for (agent, session) in &watched {
                // read first, so that the news of its end is not missed
                runs = self.db.session_runs(session)? || runs;
                let news = self.db.session_news(&waiter.1, session)?;
                if !news.news.is_empty() {
                    found.push((self.session_row(agent, session)?, news));
                }
            }
            if !found.is_empty() || !runs {
                return Ok(Some(found));
            }
            let now = tokio::time::Instant::now();
            if now >= deadline {
                return Ok(None);
            }
            tokio::select! {
                notice = rx.recv() => {
                    if let Err(tokio::sync::broadcast::error::RecvError::Closed) = notice {
                        return Ok(None);
                    }
                }
                _ = tokio::time::sleep_until(deadline.min(now + RECHECK)) => {}
            }
        }
    }

    /// Records that `waiter` was told of the news of a session up to an
    /// event.
    pub fn news_told(&self, waiter: &str, session: &str, event: i64) -> Result<(), Error> {
        Ok(self.db.news_told(waiter, session, event)?)
    }

    /// The handle that `parent` gave `session`, by Pinrail's id.
    pub fn handle_of(
        &self,
        parent: &(String, String),
        session: &str,
    ) -> Result<Option<String>, Error> {
        Ok(self.db.handle_of(parent, session)?)
    }

    /// What was sent from a session, oldest first: its questions with their
    /// payloads and its reviews without; with `only`, those of these ids.
    pub fn session_items(
        &self,
        agent: &str,
        id: &str,
        only: Option<&[String]>,
    ) -> Result<Vec<Review>, Error> {
        let now = Utc::now();
        let filters = Filters {
            agent: Some(agent.to_string()),
            session: Some(id.to_string()),
            include_revised: true,
            oldest_first: true,
            ..Filters::default()
        };
        self.db
            .list(&filters, now)?
            .into_iter()
            .filter(|review| only.is_none_or(|ids| ids.contains(&review.id)))
            .map(|review| match review.kind {
                Kind::Question | Kind::Feedback => self.get(&review.id),
                Kind::Review => Ok(review),
            })
            .collect()
    }

    /// Records what the session's hooks report at `now`, creating the
    /// session, hidden, when it is new, and announces what changed: the
    /// session's presence and its turns. Returns whether the report set the
    /// session's state, rather than arriving after a newer one or being one
    /// the presence service ignores.
    pub fn report(
        &self,
        agent: &str,
        session: &str,
        report: &crate::db::Report,
        keep_texts: bool,
        now: DateTime<Utc>,
    ) -> Result<bool, Error> {
        if agent.trim().is_empty() || session.trim().is_empty() {
            return Err(Error::invalid("session", "name the agent and the session"));
        }
        let transition = |event: &crate::db::ReportEvent,
                          stored: Option<&crate::db::StoredState>,
                          process: Option<&(i64, String)>| {
            crate::presence::next(event, stored, process, &crate::presence::alive)
        };
        let recorded =
            self.db
                .record_report(agent, session, report, keep_texts, now, &transition)?;
        for (event, attrs, kind) in [
            recorded
                .presence
                .map(|(e, a)| (e, a, events::SESSION_PRESENCE)),
            recorded.turn.map(|(e, a)| (e, a, events::SESSION_TURN)),
        ]
        .into_iter()
        .flatten()
        {
            self.bus.publish(Notice::new(event, kind, &attrs));
        }
        Ok(recorded.taken)
    }

    /// Records that the person saw the session now, or with `false`, marks
    /// it unread, and announces it. A session its hooks never reported has
    /// nothing to see, and is left as it is.
    pub fn set_seen(&self, agent: &str, session: &str, seen: bool) -> Result<(), Error> {
        let now = Utc::now();
        match self.db.set_seen(agent, session, seen.then_some(now), now)? {
            None => Err(Error::NotFound(format!("session {session} of {agent}"))),
            Some(None) => Ok(()),
            Some(Some((event, attrs))) => {
                self.bus
                    .publish(Notice::new(event, events::SESSION_SEEN, &attrs));
                Ok(())
            }
        }
    }

    /// Looks again at each session whose agent works or waits on the person,
    /// for what no hook reports: an agent whose process is gone, or whose
    /// run on a server has ended, has stopped, and a Claude Code session
    /// whose own status file says it is idle since after its state began was
    /// interrupted, which runs no hook. `home` is where the agents keep
    /// their files.
    pub fn check_presence(&self, home: &std::path::Path, now: DateTime<Utc>) -> Result<(), Error> {
        let env = |key: &str| std::env::var(key).ok();
        for crate::db::ActiveSession {
            agent,
            id,
            agent_session,
            state,
            pid,
            started,
            since,
            server_run_ended,
        } in self.db.active_sessions()?
        {
            let gone = server_run_ended.unwrap_or_else(|| !crate::presence::alive(pid, &started));
            let event = if gone {
                crate::db::ReportEvent::Ended {
                    reason: Some("exited".to_string()),
                }
            } else if server_run_ended.is_some() {
                // the agent's own files are on the server
                continue;
            } else {
                // the agent's own files name the session by the agent's id
                let hint = pinrail_runtime::adapter(&agent).and_then(|adapter| {
                    adapter.presence_hint(
                        home,
                        &env,
                        u32::try_from(pid).ok()?,
                        agent_session.as_deref()?,
                    )
                });
                match hint {
                    Some(hint)
                        if state == "working"
                            && hint.status == pinrail_runtime::HintStatus::Idle
                            && hint.since_ms > since.timestamp_millis() =>
                    {
                        crate::db::ReportEvent::TurnEnded {
                            end: "interrupted".to_string(),
                            reply: None,
                        }
                    }
                    _ => continue,
                }
            };
            let report = crate::db::Report {
                event,
                at: now,
                process: Some((pid, started)),
                origin: Default::default(),
                transcript_path: None,
                agent_turn: None,
                cut: false,
                source: crate::db::Source::Process,
            };
            self.report(&agent, &id, &report, false, now)?;
        }
        Ok(self.db.forget_outside(&crate::presence::alive)?)
    }

    /// Deletes the sessions known only from their hooks that reported
    /// nothing for 7 days. Returns how many went.
    pub fn sweep_hidden_sessions(&self) -> Result<usize, Error> {
        Ok(self
            .db
            .delete_hidden_sessions(Utc::now() - chrono::Duration::days(HIDDEN_DAYS))?)
    }

    /// Records what the agent says it is doing in its session, which it
    /// names by its own id, `agent_session`: one line of text, which may be
    /// empty only when the agent says it has finished, or a note, Markdown
    /// of several lines. The start of a task names it, and so the session.
    /// Returns the session by Pinrail's id, the person's queued messages,
    /// which the status hands to the agent, and the stage now open.
    pub fn status(
        &self,
        agent: &str,
        agent_session: &str,
        text: &str,
        kind: StatusKind,
        origin: Option<&Value>,
        attachments: Option<&Value>,
    ) -> Result<(String, Vec<MessageRow>, Option<OpenStage>), Error> {
        let session = agent_session;
        let text = text.trim();
        if agent.trim().is_empty() || session.trim().is_empty() {
            return Err(Error::invalid("session", "name the agent and the session"));
        }
        let note = kind == StatusKind::Note;
        if !note && text.contains(['\n', '\r']) {
            return Err(Error::invalid("text", "must be one line"));
        }
        let max = if note { NOTE_MAX } else { STATUS_MAX };
        if text.chars().count() > max {
            return Err(Error::invalid(
                "text",
                format!("must be at most {max} characters"),
            ));
        }
        match kind {
            StatusKind::Note if text.is_empty() => {
                return Err(Error::invalid("text", "write the note"));
            }
            StatusKind::Step if text.is_empty() => {
                return Err(Error::invalid("text", "say what the agent is doing"));
            }
            StatusKind::Start if text.is_empty() => {
                return Err(Error::invalid("text", "name the task the agent starts"));
            }
            _ => {}
        }
        // only a note carries files
        let attachments = if note {
            self.attachments
                .check_note(attachments, text, ("/text", "the note"))?
        } else if attachments.is_some_and(|a| !a.is_null()) {
            return Err(Error::invalid("attachments", "only a note carries files"));
        } else {
            Vec::new()
        };
        let (session, first) = self.db.resolve_session(agent, session, Utc::now())?;
        let session = session.as_str();
        let origin = self.origin_of(origin, agent, Some(session))?;
        let added = match self
            .db
            .add_status(agent, session, text, kind, &origin, &attachments)?
        {
            Ok(added) => added,
            Err(name) => {
                return Err(Error::invalid(
                    "attachments",
                    format!("{name} was deleted before the note was stored: upload it again"),
                ));
            }
        };
        self.bus.publish(Notice::new(
            added.event_id,
            events::SESSION_STATUS,
            &status_notice(agent, session, &added.status),
        ));
        if first {
            self.telemetry.record(TelemetryEvent::SessionStarted {
                agent: Name::of(agent),
            });
        }
        Ok((session.to_string(), added.messages, added.stage))
    }

    /// Delivers the messages among `ids` that a status handed to the
    /// agent, once the CLI acknowledges that it printed them. The agent
    /// names its session by its own id, `agent_session`.
    pub fn acknowledge_messages(
        &self,
        agent: &str,
        agent_session: &str,
        ids: &[i64],
    ) -> Result<(), Error> {
        let Some(session) = self.db.find_session(agent, agent_session)? else {
            return Ok(());
        };
        let session = session.as_str();
        if let Some((messages, event_id)) =
            self.db
                .acknowledge_messages(agent, session, ids, chrono::Utc::now())?
        {
            self.bus.publish(Notice::new(
                event_id,
                events::SESSION_MESSAGES_DELIVERED,
                &delivered_notice(agent, session, &messages),
            ));
        }
        Ok(())
    }

    /// Queues a message from the person to the agent of a session, by
    /// `route`: `type`, into the terminal of the run Pinrail runs it in, or
    /// `queue`, for the agent's next status. `copy_of` is the message it
    /// copies, for one sent to a session and the agents under it.
    #[allow(clippy::too_many_arguments)]
    pub fn send_message(
        &self,
        agent: &str,
        session: &str,
        text: &str,
        from: Option<&(String, String)>,
        local_id: Option<&str>,
        route: &str,
        copy_of: Option<i64>,
    ) -> Result<MessageRow, Error> {
        let text = text.trim();
        if text.is_empty() {
            return Err(Error::invalid("text", "write the message"));
        }
        let max = if route == "type" {
            TYPED_MESSAGE_MAX
        } else {
            MESSAGE_MAX
        };
        if text.chars().count() > max {
            return Err(Error::invalid(
                "text",
                format!("must be at most {max} characters"),
            ));
        }
        let Some((message, event_id)) = self.db.add_message(
            agent, session, text, &self.user, from, local_id, route, copy_of,
        )?
        else {
            return Err(Error::NotFound(format!("session {session} of {agent}")));
        };
        // a message sent again with its local_id was announced the first time
        let Some(event_id) = event_id else {
            return Ok(message);
        };
        self.bus.publish(Notice::new(
            event_id,
            events::SESSION_MESSAGE_SENT,
            &message_notice(agent, session, &message),
        ));
        self.telemetry.record(TelemetryEvent::FeatureUsed {
            feature: telemetry::SESSION_MESSAGE,
        });
        Ok(message)
    }

    /// The sessions that got a copy of the message.
    pub fn copies(&self, message: i64) -> Result<Vec<crate::db::Named>, Error> {
        Ok(self.db.copies(message)?)
    }

    /// The session with the names it goes by.
    pub fn named(&self, session: &(String, String)) -> Result<crate::db::Named, Error> {
        Ok(self.db.named(session)?)
    }

    /// The sessions under `session` that Pinrail runs, at any depth.
    pub fn running_under(
        &self,
        session: &(String, String),
    ) -> Result<Vec<crate::db::Named>, Error> {
        let running = self.db.running_under(session)?;
        Ok(running
            .iter()
            .map(|s| self.db.named(s))
            .collect::<Result<_, _>>()?)
    }

    /// The person's messages to the agents the session started that it was
    /// not told of yet, oldest first, each with its session.
    pub fn untold_messages(
        &self,
        parent: &(String, String),
    ) -> Result<Vec<(crate::db::Named, MessageRow)>, Error> {
        Ok(self.db.untold_messages(parent)?)
    }

    /// Records that the session, named by the agent's own id, was told of
    /// the messages `ids` to the agents it started.
    pub fn parent_told(&self, agent: &str, agent_session: &str, ids: &[i64]) -> Result<(), Error> {
        if let Some(session) = self.db.find_session(agent, agent_session)? {
            self.db.parent_told(&(agent.to_string(), session), ids)?;
        }
        Ok(())
    }

    /// One of the session's messages to the agent.
    pub fn message(
        &self,
        agent: &str,
        session: &str,
        message: i64,
    ) -> Result<Option<MessageRow>, Error> {
        Ok(self.db.message(agent, session, message)?)
    }

    /// A message by its id alone, with the session it was sent to, and when
    /// it was withdrawn if it was.
    pub fn find_message(
        &self,
        message: i64,
    ) -> Result<(crate::db::SentMessage, Option<String>), Error> {
        self.db
            .find_message(message)?
            .ok_or_else(|| Error::NotFound(format!("message {message}")))
    }

    /// Deletes a message the agent has not received yet.
    pub fn delete_message(&self, agent: &str, session: &str, message: i64) -> Result<(), Error> {
        match self.db.delete_message(agent, session, message)? {
            Deleted::Yes(event_id, deleted) => {
                self.bus.publish(Notice::new(
                    event_id,
                    events::SESSION_MESSAGE_DELETED,
                    &message_notice(agent, session, &deleted),
                ));
                Ok(())
            }
            Deleted::Delivered => Err(Error::Conflict(
                "The agent has already received this message.".to_string(),
            )),
            Deleted::Missing => Err(Error::NotFound(format!(
                "message {message} of session {session}"
            ))),
        }
    }

    /// The messages the session's agent sent other sessions, oldest first,
    /// each with the session it went to.
    pub fn sent_messages(
        &self,
        agent: &str,
        session: &str,
    ) -> Result<Vec<crate::db::SentMessage>, Error> {
        Ok(self.db.sent_messages(agent, session)?)
    }

    /// The session's messages to the agent, oldest first.
    pub fn messages(&self, agent: &str, session: &str) -> Result<Vec<MessageRow>, Error> {
        Ok(self.db.messages(agent, session)?)
    }

    /// The session's statuses, oldest first.
    /// Archives a session, or brings it back. Archiving an archived session
    /// keeps its first time. `by` is the session whose agent does it, rather
    /// than the person.
    pub fn archive_session(
        &self,
        agent: &str,
        id: &str,
        archived: bool,
        by: Option<&(String, String)>,
    ) -> Result<(), Error> {
        let at = archived.then(Utc::now);
        let Some(event_id) = self.db.set_archived(agent, id, at, by)? else {
            return Err(Error::NotFound(format!("session {id} of {agent}")));
        };
        let kind = if archived {
            events::SESSION_ARCHIVED
        } else {
            events::SESSION_UNARCHIVED
        };
        self.bus.publish(Notice::new(
            event_id,
            kind,
            &serde_json::json!({ "agent": agent, "id": id }),
        ));
        Ok(())
    }

    /// The session named in `by`, as `<agent>/<id>`, whose agent archives
    /// the session or brings it back; `None` when the person does. An agent
    /// may only do so to a session it started.
    pub fn archiving_session(
        &self,
        agent: &str,
        id: &str,
        by: Option<&str>,
    ) -> Result<Option<(String, String)>, Error> {
        let Some(by) = by else { return Ok(None) };
        let known = self.known_session(by)?;
        match known {
            Some(by) if self.db.session_parent(agent, id)?.as_ref() == Some(&by) => Ok(Some(by)),
            _ => Err(Error::Forbidden(format!(
                "this agent did not start session {id}: an agent archives and unarchives only \
                 the sessions it started"
            ))),
        }
    }

    /// The sessions the session started, at any depth, that are not
    /// archived: each one after the sessions it started.
    pub fn unarchived_descendants(
        &self,
        agent: &str,
        id: &str,
    ) -> Result<Vec<(String, String)>, Error> {
        Ok(self.db.unarchived_descendants(agent, id)?)
    }

    /// Pins a session, or unpins it. Pinning a pinned session keeps its
    /// first time, and an archived session is not pinned.
    pub fn pin_session(&self, agent: &str, id: &str, pinned: bool) -> Result<(), Error> {
        let event_id = match self.db.set_pinned(agent, id, pinned.then(Utc::now))? {
            crate::db::Pinned::Changed(event_id) => event_id,
            crate::db::Pinned::Missing => {
                return Err(Error::NotFound(format!("session {id} of {agent}")));
            }
            crate::db::Pinned::Archived => {
                return Err(Error::invalid("", "an archived session is not pinned"));
            }
        };
        let kind = if pinned {
            events::SESSION_PINNED
        } else {
            events::SESSION_UNPINNED
        };
        self.bus.publish(Notice::new(
            event_id,
            kind,
            &serde_json::json!({ "agent": agent, "id": id }),
        ));
        Ok(())
    }

    /// Deletes a session, for the person: its reviews that still wait are
    /// withdrawn, the work items it holds given up, and it goes with its
    /// statuses, messages, presence and turns; see [`crate::db::Db::delete_session`].
    pub fn delete_session(&self, agent: &str, id: &str) -> Result<(), Error> {
        let Some(deleted) = self
            .db
            .delete_session(agent, id, Some(&self.user), Utc::now())?
        else {
            return Err(Error::NotFound(format!("session {id} of {agent}")));
        };
        for (review, event_id) in &deleted.withdrawn {
            if let Ok(review) = self.get(review) {
                self.publish(*event_id, events::WITHDRAWN, &review);
            }
        }
        self.bus.publish(Notice::new(
            deleted.event_id,
            events::SESSION_DELETED,
            &serde_json::json!({ "agent": agent, "id": id }),
        ));
        Ok(())
    }

    /// Renames a session, for the person: a name of 1 to 60 characters on
    /// one line, without the spaces around it, or `None` to give it back
    /// the name Pinrail gave it.
    pub fn rename_session(&self, agent: &str, id: &str, name: Option<&str>) -> Result<(), Error> {
        let name = name.map(str::trim);
        if let Some(name) = name {
            if name.is_empty() || name.chars().count() > 60 {
                return Err(Error::invalid(
                    "/name",
                    "must be 1 to 60 characters, or null",
                ));
            }
            if name.contains(['\n', '\r']) {
                return Err(Error::invalid("/name", "must be on one line"));
            }
        }
        let Some((event_id, attrs)) = self.db.rename_session(agent, id, name)? else {
            return Err(Error::NotFound(format!("session {id} of {agent}")));
        };
        self.bus
            .publish(Notice::new(event_id, events::SESSION_RENAMED, &attrs));
        Ok(())
    }

    /// Moves a chat to a repository, or with `None` keeps it as a chat, and
    /// stops offering to move it.
    pub fn move_chat(
        &self,
        agent: &str,
        id: &str,
        to: Option<&crate::db::ChatRepo>,
    ) -> Result<(), Error> {
        let Some(event_id) = self.db.move_chat(agent, id, to)? else {
            return Err(Error::invalid("", "only a chat moves to a repository"));
        };
        self.bus.publish(Notice::new(
            event_id,
            events::SESSION_MOVED,
            &serde_json::json!({ "agent": agent, "id": id }),
        ));
        Ok(())
    }

    /// How many sessions each element names, archived ones included.
    pub fn element_counts(&self) -> Result<std::collections::HashMap<u32, usize>, Error> {
        Ok(self.db.element_counts()?)
    }

    /// What names the session where it is shown: the person's name for it,
    /// its stage, or Pinrail's name for it.
    pub fn session_label(&self, agent: &str, id: &str) -> Result<Option<String>, Error> {
        Ok(self.db.session_label(agent, id)?)
    }

    /// The session `from`, as the sender of a message to the session `to`.
    pub fn sender(
        &self,
        from: &(String, String),
        to: (&str, &str),
    ) -> Result<crate::db::Sender, Error> {
        Ok(self.db.sender(from, to)?)
    }

    /// The session's name, if there is such a session.
    pub fn session_name(&self, agent: &str, id: &str) -> Result<Option<String>, Error> {
        Ok(self.db.session_name(agent, id)?)
    }

    /// The stages agents started whose names hold every word of `text`,
    /// newest first.
    pub fn stages(&self, text: Option<&str>, limit: usize) -> Result<Vec<StageRow>, Error> {
        Ok(self.db.stages(text, limit)?)
    }

    /// The session's turns, oldest first, with their excerpts.
    pub fn turns(&self, agent: &str, session: &str) -> Result<Vec<crate::db::TurnRow>, Error> {
        Ok(self.db.turns(agent, session)?)
    }

    pub fn statuses(&self, agent: &str, session: &str) -> Result<Vec<StatusRow>, Error> {
        Ok(self.db.statuses(agent, session)?)
    }

    pub fn get(&self, id: &str) -> Result<Review, Error> {
        self.db
            .get_review(id)?
            .ok_or_else(|| Error::NotFound(format!("review {id}")))
    }

    pub fn list(&self, filters: &Filters) -> Result<Vec<Review>, Error> {
        let mut filters = filters.clone();
        filters.limit = clamp_limit(filters.limit);
        Ok(self.db.list(&filters, Utc::now())?)
    }

    /// One page of a listing, newest first unless the filters ask for the
    /// oldest: the reviews, how many match in
    /// all, whether there is more and the cursor to it, and, when asked, the
    /// values the filter menus can offer. A page follows from `cursor` (the
    /// way to walk everything) or from `offset` (numbered pages).
    pub fn listing(&self, filters: &Filters, facets: bool) -> Result<Listing, Error> {
        let now = Utc::now();
        let mut filters = filters.clone();
        filters.limit = clamp_limit(filters.limit);
        let limit = filters.limit;
        // one row past the page says whether there is another
        filters.limit = limit + 1;
        let mut reviews = self.db.list(&filters, now)?;
        let has_more = reviews.len() > limit;
        reviews.truncate(limit);
        Ok(Listing {
            next_cursor: has_more
                .then(|| reviews.last().map(|r| r.id.clone()))
                .flatten(),
            has_more,
            total: self.db.count(&filters, now)?,
            facets: if facets {
                Some(self.db.facets(&filters, now)?)
            } else {
                None
            },
            reviews,
        })
    }

    pub fn rounds(&self, id: &str) -> Result<Vec<Review>, Error> {
        let rounds = self.db.rounds(id)?;
        if rounds.is_empty() {
            return Err(Error::NotFound(format!("review {id}")));
        }
        Ok(rounds)
    }

    pub fn events(&self, id: &str) -> Result<Vec<Event>, Error> {
        if !self.db.exists(id)? {
            return Err(Error::NotFound(format!("review {id}")));
        }
        Ok(self.db.events_for(id)?)
    }

    /// Records the decision, made by the configured user. `data` is validated
    /// against the decision schema of the plugin version the review was
    /// submitted under.
    /// Records the person's decision, checked by the version of the plugin
    /// the review records. `shown` is the bundle the person's view showed:
    /// when the review has moved to another since, the decision is refused
    /// as a conflict, to be made again on the review as it is.
    pub fn decide(
        &self,
        id: &str,
        data: &Value,
        agent_note: Option<&str>,
        shown: Option<&str>,
        source: &Source,
    ) -> Result<Review, Error> {
        let review = self.get(id)?;
        if !review.is_pending(Utc::now()) {
            return Err(Error::NotPending(id.to_string()));
        }
        let moved = |id: &str| {
            Error::Conflict(format!(
                "review {id} moved to another version of its plugin; open it again"
            ))
        };
        if shown.is_some() && shown != review.plugin_bundle.as_deref() {
            return Err(moved(id));
        }
        let summary = self.judge(&review, data)?;
        let decision = Decision {
            decided_by: self.attributed(source),
            decided_at: Utc::now(),
            data: data.clone(),
            summary,
            via: Some(source.via),
            session: source.session.clone(),
        };
        let note = agent_note.map(str::trim).filter(|n| !n.is_empty());
        let Some(event_id) =
            self.db
                .insert_decision(id, &decision, note, review.plugin_bundle.as_deref())?
        else {
            // ended meanwhile, or moved by an opening of the review
            return Err(match self.get(id)?.is_pending(Utc::now()) {
                true => moved(id),
                false => Error::NotPending(id.to_string()),
            });
        };
        let review = self.get(id)?;
        self.publish(event_id, events::DECIDED, &review);
        self.count_decision(&review)?;
        Ok(review)
    }

    /// A review as the app opens it, with the plugin version it renders
    /// with. A pending review moves first to the version of its plugin
    /// installed now, a linked folder as it is now, when that version takes
    /// its payload and its files; when it does not, the review stays, and
    /// `refused` says why. An ended review keeps its version.
    pub fn open(&self, id: &str) -> Result<Opened, Error> {
        let review = self.get(id)?;
        if !review.kind.has_plugin() {
            return Err(Error::NotFound(format!(
                "a view for {id}: {} are shown with the app's own form",
                plural(review.kind)
            )));
        }
        let mut refused = None;
        if review.is_pending(Utc::now()) {
            self.capture(&review.plugin)?;
            if let Some(installed) = self.registry.get(&review.plugin).filter(|p| p.usable())
                && let Some(bundle) = installed.install.as_ref().and_then(|i| i.bundle.clone())
                && review.plugin_bundle.as_deref() != Some(bundle.as_str())
            {
                match self.takes(&installed, &review) {
                    Ok(summary) => {
                        let attrs = serde_json::json!({
                            "from": review.plugin_version,
                            "to": installed.version,
                        });
                        if let Some(event_id) = self.db.move_review(
                            id,
                            review.plugin_bundle.as_deref(),
                            &bundle,
                            &installed.version,
                            summary.as_ref(),
                            &attrs,
                        )? {
                            self.publish(event_id, events::PLUGIN_CHANGED, &self.get(id)?);
                        }
                    }
                    Err(why) => {
                        refused = Some(format!(
                            "{} {} does not take this review: {why}",
                            installed.name, installed.version
                        ))
                    }
                }
            }
        }
        let review = self.get(id)?;
        let plugin = self
            .registry
            .fetch_review(&review.plugin, review.plugin_bundle.as_deref())?;
        let installed = self
            .registry
            .get(&review.plugin)
            .and_then(|p| p.install.as_ref()?.bundle.clone());
        Ok(Opened {
            review,
            plugin,
            refused,
            installed,
        })
    }

    /// Whether `plugin` takes a review's payload and files, as a submission
    /// to it would be checked: the request summary it would give, or why not.
    fn takes(&self, plugin: &Plugin, review: &Review) -> Result<Option<Value>, String> {
        let payload = review.payload.clone().unwrap_or(Value::Object(Map::new()));
        let declared: Map<String, Value> = review
            .attachments
            .iter()
            .map(|a| {
                (
                    a.name.clone(),
                    serde_json::json!({ "sha256": a.sha256, "size": a.size, "media_type": a.media_type }),
                )
            })
            .collect();
        let mut violations: Vec<Violation> = plugin
            .validate_payload(&payload)
            .into_iter()
            .map(|v| Violation::new(format!("/payload{}", v.path), v.message))
            .collect();
        if let Err(Error::Invalid(more)) = self.attachments.check(
            (!declared.is_empty()).then_some(&Value::Object(declared)),
            plugin.attachments.as_ref(),
            &payload,
            Presence::Stored,
        ) {
            violations.extend(more);
        }
        if !violations.is_empty() {
            return Err(violations
                .iter()
                .map(|v| format!("{}: {}", v.path, v.message))
                .collect::<Vec<_>>()
                .join("; "));
        }
        Ok(plugin
            .summary
            .request
            .as_ref()
            .and_then(|rules| rules.derive(&payload)))
    }

    /// What `decide` would say of a decision, deciding nothing: the
    /// review is there and the data passes its plugin's decision schema,
    /// or answers its questions.
    pub fn check_decision(&self, id: &str, data: &Value) -> Result<(), Error> {
        let review = self.get(id)?;
        self.judge(&review, data).map(|_| ())
    }

    /// Checks a decision on `review`, by the plugin version it records or
    /// against its questions, and gives the decision's summary.
    fn judge(&self, review: &Review, data: &Value) -> Result<Option<Value>, Error> {
        let (violations, summary) = match review.kind {
            Kind::Question => {
                let payload = review.payload.as_ref().unwrap_or(&Value::Null);
                (
                    questions::check_decision(payload, data),
                    questions::outcome_summary(data),
                )
            }
            Kind::Feedback => {
                let files: Vec<&str> = review.attachments.iter().map(|a| a.name.as_str()).collect();
                (feedback::check_decision(&files, data), None)
            }
            Kind::Review => {
                let plugin = self
                    .registry
                    .fetch_review(&review.plugin, review.plugin_bundle.as_deref())?;
                let summary = plugin
                    .summary
                    .outcome
                    .as_ref()
                    .and_then(|rules| rules.derive(data));
                (plugin.validate_decision(data), summary)
            }
        };
        if violations.is_empty() {
            Ok(summary)
        } else {
            Err(Error::Invalid(violations))
        }
    }

    /// Counts a decision in the usage data: a set of questions, with how
    /// many were left unanswered and whether the reply was the one the agent
    /// suggested, or a review, with its outcome, its rounds and how long it
    /// waited.
    fn count_decision(&self, review: &Review) -> Result<(), Error> {
        if !self.telemetry.usage_on() {
            return Ok(());
        }
        let Some(decision) = &review.decision else {
            return Ok(());
        };
        let event = match review.kind {
            Kind::Feedback => return Ok(()),
            Kind::Question => {
                let payload = review.payload.as_ref().unwrap_or(&Value::Null);
                let answers = decision.data["answers"].as_array();
                let unanswered =
                    answers.map_or(0, |a| a.iter().filter(|a| a["unanswered"] == true).count());
                let suggested = payload["suggested_reply"].as_str();
                TelemetryEvent::QuestionsAnswered {
                    questions: payload["questions"].as_array().map_or(0, Vec::len) as u32,
                    unanswered: unanswered as u32,
                    suggested_reply_used: suggested.is_some()
                        && review.agent_note.as_deref().map(str::trim) == suggested,
                }
            }
            Kind::Review => TelemetryEvent::ReviewDecided {
                plugin: Name::of(&review.plugin),
                outcome: telemetry::outcome_of(decision.summary.as_ref()),
                rounds: self.db.rounds(&review.id)?.len() as u32,
                seconds_waiting: (decision.decided_at - review.created_at)
                    .num_seconds()
                    .max(0) as u64,
            },
        };
        self.telemetry.record(event);
        Ok(())
    }

    /// The requester gives up.
    pub fn withdraw(
        &self,
        id: &str,
        reason: Option<&str>,
        source: &Source,
    ) -> Result<Review, Error> {
        let by = self.attributed(source);
        self.withdrawal(
            id,
            reason,
            by.as_deref(),
            Some(source.via),
            source.session.as_deref(),
        )
    }

    fn withdrawal(
        &self,
        id: &str,
        reason: Option<&str>,
        by: Option<&str>,
        via: Option<Via>,
        session: Option<&str>,
    ) -> Result<Review, Error> {
        let review = self.get(id)?;
        if !review.is_pending(Utc::now()) {
            return Err(Error::NotPending(id.to_string()));
        }
        let reason = reason.map(str::trim).filter(|r| !r.is_empty());
        let Some(event_id) = self
            .db
            .insert_withdrawal(id, Utc::now(), by, reason, via, session)?
        else {
            return Err(Error::NotPending(id.to_string()));
        };
        let review = self.get(id)?;
        self.publish(event_id, events::WITHDRAWN, &review);
        Ok(review)
    }

    /// The person's "no, and stop": nothing is decided, the review leaves
    /// the inbox, and the agent waiting on it is told, reason included.
    pub fn discard(
        &self,
        id: &str,
        reason: Option<&str>,
        source: &Source,
    ) -> Result<Review, Error> {
        let review = self.get(id)?;
        if !review.is_pending(Utc::now()) {
            return Err(Error::NotPending(id.to_string()));
        }
        let by = self.attributed(source);
        let by = by.as_deref();
        let reason = reason.map(str::trim).filter(|r| !r.is_empty());
        let Some(event_id) = self.db.insert_discard(id, Utc::now(), by, reason, source)? else {
            return Err(Error::NotPending(id.to_string()));
        };
        let review = self.get(id)?;
        self.publish(event_id, events::DISCARDED, &review);
        self.telemetry.record(TelemetryEvent::ReviewDiscarded {
            plugin: Name::of(&review.plugin),
        });
        Ok(review)
    }

    /// Who a decision, a discard or a withdrawal is recorded as made by: the person, the
    /// server's user, when it came from the app; otherwise only whoever the
    /// client named, since nothing says a person was there.
    fn attributed(&self, source: &Source) -> Option<String> {
        match source.via {
            Via::App => Some(self.user.clone()),
            Via::Cli | Via::Api => source
                .by
                .as_deref()
                .map(str::trim)
                .filter(|b| !b.is_empty())
                .map(str::to_string),
        }
    }

    /// Logs that a person opened the review and announces it, so the
    /// notification that announced the review can close.
    /// Stars a round of a review, or removes its star. Starring a starred
    /// round again keeps its first time. Questions cannot be starred.
    pub fn star(&self, id: &str, starred: bool) -> Result<(), Error> {
        let review = self.get(id)?;
        if !review.kind.has_plugin() {
            return Err(Error::invalid(
                "/kind",
                format!("{} cannot be starred", plural(review.kind)),
            ));
        }
        self.db.set_star(id, starred.then(Utc::now))?;
        let kind = if starred {
            events::STARRED
        } else {
            events::UNSTARRED
        };
        let event_id = self.db.append_event_as(&NewEvent {
            kind,
            subject: Some(EventSubject::Review(id.to_string())),
            actor: EventActor::Person(self.user.clone()),
            attrs: &Value::Null,
        })?;
        self.publish(event_id, kind, &self.get(id)?);
        if starred {
            self.telemetry.record(TelemetryEvent::FeatureUsed {
                feature: telemetry::ROUND_STARRED,
            });
        }
        Ok(())
    }

    pub fn mark_viewed(&self, id: &str) -> Result<(), Error> {
        if self.db.exists(id)? {
            let event_id = self.db.append_event_as(&NewEvent {
                kind: events::VIEWED,
                subject: Some(EventSubject::Review(id.to_string())),
                actor: EventActor::Person(self.user.clone()),
                attrs: &Value::Null,
            })?;
            self.publish(event_id, events::VIEWED, &self.get(id)?);
        }
        Ok(())
    }

    /// Finds reviews whose expiry passed without a decision, logs `expired`
    /// once for each and notifies. Status is derived, so they already read as
    /// expired; this makes waiters and the inbox notice.
    pub fn sweep_expired(&self) -> Result<Vec<Review>, Error> {
        let expired = self.db.newly_expired(Utc::now())?;
        for review in &expired {
            let event_id = self.db.append_event_as(&NewEvent {
                kind: events::EXPIRED,
                subject: Some(EventSubject::Review(review.id.clone())),
                actor: EventActor::System,
                attrs: &Value::Null,
            })?;
            self.db
                .item_review_expired(&review.id, review.expires_at.unwrap_or_else(Utc::now))?;
            self.publish(event_id, events::EXPIRED, review);
        }
        Ok(expired)
    }

    /// Deletes the reviews that ended more than `keep_days` ago, with their
    /// events and outcomes, and the plugin lines nothing renders with any
    /// more. `None` keeps everything, and so does 0, which the settings
    /// refuse. Returns how many reviews went.
    pub fn sweep_history(&self, keep_days: Option<u32>) -> Result<usize, Error> {
        // a limit too far back to subtract from today keeps everything
        let before = keep_days
            .filter(|days| *days > 0)
            .and_then(|days| chrono::Duration::try_days(days.into()))
            .and_then(|kept| Utc::now().checked_sub_signed(kept));
        match before {
            Some(before) => self.sweep_history_before(before),
            None => Ok(0),
        }
    }

    /// Deletes a repository from the app, as the person asked: what waits
    /// from it is discarded first, so the agents waiting on it are told to
    /// stop, then every round of its reviews and its sessions are deleted,
    /// and it leaves its project. Returns what went.
    pub fn delete_repo(&self, repo: &str, source: &Source) -> Result<Value, Error> {
        let repo = repo.trim();
        if repo.is_empty() {
            return Err(Error::invalid("/repo", "is empty"));
        }
        let mut discarded = 0;
        for id in self.db.pending_in_repo(repo, Utc::now())? {
            match self.discard(&id, Some(DELETED_REASON), source) {
                Ok(_) => discarded += 1,
                // decided or withdrawn meanwhile: it goes with the rest
                Err(Error::NotPending(_) | Error::NotFound(_)) => {}
                Err(e) => return Err(e),
            }
        }
        let (reviews, sessions, items, event_id) = self.db.delete_repo(repo)?;
        self.publish_plain(event_id, events::REPOSITORY_DELETED);
        Ok(serde_json::json!({
            "repo": repo,
            "reviews": reviews,
            "sessions": sessions,
            "items": items,
            "discarded": discarded,
        }))
    }

    /// Deletes a review with every round of it, as the person asked: a
    /// round still waiting is discarded first, so the agent waiting on it
    /// is told to stop. Returns the ids that went.
    pub fn delete_review(&self, id: &str, source: &Source) -> Result<Vec<String>, Error> {
        let ids: Vec<String> = self.rounds(id)?.into_iter().map(|r| r.id).collect();
        for round in &ids {
            match self.discard(round, Some(REVIEW_DELETED_REASON), source) {
                Ok(_) | Err(Error::NotPending(_) | Error::NotFound(_)) => {}
                Err(e) => return Err(e),
            }
        }
        let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
        self.db.delete_reviews(&refs)?;
        let event_id = self.db.append_event_as(&NewEvent {
            kind: events::REVIEW_DELETED,
            subject: None,
            actor: EventActor::Person(self.user.clone()),
            attrs: &serde_json::json!({ "ids": ids }),
        })?;
        self.publish_plain(event_id, events::REVIEW_DELETED);
        Ok(ids)
    }

    /// `sweep_history` with the moment spelled out.
    pub fn sweep_history_before(&self, before: DateTime<Utc>) -> Result<usize, Error> {
        let ended = self.db.ended_before(before)?;
        let ids: Vec<&str> = ended.iter().map(|(id, _, _)| id.as_str()).collect();
        let count = if ids.is_empty() {
            0
        } else {
            self.db.delete_reviews(&ids)?
        };
        // and the sessions that hold nothing more, and did nothing since,
        // with the claims they held
        let (_, released) = self.db.delete_idle_sessions(before)?;
        if count == 0 && released == 0 {
            return Ok(0);
        }
        // the bundles only these reviews kept go with the bundles' sweep
        let event_id = self.db.append_event_as(&NewEvent {
            kind: events::HISTORY_SWEPT,
            subject: None,
            actor: EventActor::System,
            attrs: &serde_json::json!({ "count": count, "released": released }),
        })?;
        self.publish_plain(event_id, events::HISTORY_SWEPT);
        Ok(count)
    }

    /// Blocks until the review leaves pending, or `timeout` passes.
    pub async fn wait(&self, id: &str, timeout: Duration) -> Result<Option<Review>, Error> {
        let mut rx = self.bus.subscribe();
        let deadline = tokio::time::Instant::now() + timeout;
        let mut review = self.get(id)?;
        loop {
            let now = Utc::now();
            if !review.is_pending(now) {
                return Ok(Some(review));
            }
            let until_expiry = review.expires_at.map(|at| {
                let ms = (at - now).num_milliseconds().max(0) as u64 + 50;
                Duration::from_millis(ms)
            });
            let wake = match until_expiry {
                Some(d) => deadline.min(tokio::time::Instant::now() + d),
                None => deadline,
            };
            if wake <= tokio::time::Instant::now() && tokio::time::Instant::now() >= deadline {
                return Ok(None);
            }
            tokio::select! {
                notice = rx.recv() => {
                    match notice {
                        Ok(n) if n.review_id.as_deref() == Some(id) => match self.get(id) {
                            Ok(read) => review = read,
                            // discarded and deleted at once, as the waiting
                            // rounds of a deleted review or repository are:
                            // the waiter is told of the discard it was sent
                            Err(Error::NotFound(_)) if n.kind == events::DISCARDED => {
                                return Ok(Some(discarded_from(review, &n)));
                            }
                            Err(e) => return Err(e),
                        },
                        Ok(_) => {}
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => review = self.get(id)?,
                        Err(_) => return Ok(None),
                    }
                }
                _ = tokio::time::sleep_until(wake) => {
                    review = self.get(id)?;
                    if tokio::time::Instant::now() >= deadline && review.is_pending(Utc::now()) {
                        return Ok(None);
                    }
                }
            }
        }
    }

    /// Stores a linked plugin's folder when it changed, and tells the app
    /// its plugins changed.
    fn capture(&self, plugin: &str) -> Result<(), Error> {
        if self.registry.capture(plugin)? {
            let event_id =
                self.db
                    .append_event(None, events::PLUGINS_RELOADED, None, &Value::Null)?;
            self.publish_plain(event_id, events::PLUGINS_RELOADED);
        }
        Ok(())
    }

    fn publish_plain(&self, event_id: i64, kind: &str) {
        self.bus.publish(Notice::new(event_id, kind, &Value::Null));
    }

    /// Announces a change to a review, with the review and what names its
    /// session, which a notification shows.
    fn publish(&self, event_id: i64, kind: &str, review: &Review) {
        let mut json = review.to_json(false);
        if let (Some(agent), Some(session)) = (&review.requested_by, &review.session)
            && let Ok(Some(name)) = self.db.session_label(agent, session)
        {
            json["session_name"] = Value::String(name);
        }
        self.bus.publish(
            Notice::new(event_id, kind, &Value::Null).about(Some(review.id.clone()), Some(json)),
        );
    }

    /// Envelope checks that run before the plugin's schema, all at once.
    /// The envelope's violations, or the kind of review it submits.
    fn envelope_violations(&self, attrs: &Map<String, Value>) -> Result<Kind, Error> {
        let mut violations = Vec::new();
        let kind = match attrs.get("kind") {
            None | Some(Value::Null) => Some(Kind::Review),
            Some(value) => value.as_str().and_then(Kind::parse),
        };
        // an unknown kind is said alone: whether a plugin is needed depends on it
        let required: &[&str] = match kind {
            Some(Kind::Review) => &["plugin", "title"],
            Some(Kind::Question | Kind::Feedback) => &["title"],
            None => {
                violations.push(Violation::new(
                    "/kind",
                    "must be review, question or feedback",
                ));
                &["title"]
            }
        };
        let kind = kind.unwrap_or_default();
        for key in required {
            match attrs.get(*key) {
                Some(Value::String(s)) if !s.is_empty() => {}
                _ => violations.push(Violation::new(format!("/{key}"), "is required")),
            }
        }
        if !kind.has_plugin() {
            let what = plural(kind);
            if attrs.get("plugin").is_some_and(|p| !p.is_null()) {
                violations.push(Violation::new(
                    "/plugin",
                    format!("is not taken by {what}, which the app shows with its own form"),
                ));
            }
            if attrs.get("revises").is_some_and(|r| !r.is_null()) {
                violations.push(Violation::new(
                    "/revises",
                    match kind {
                        Kind::Feedback => "is not taken by feedback reports",
                        _ => "is not taken by questions; withdraw them and ask again",
                    },
                ));
            }
        }
        match attrs.get("expires_at") {
            None | Some(Value::Null) => {}
            // stored as text and compared as text, so only years that are
            // written with four digits in UTC compare as the times they are
            Some(Value::String(s))
                if parse_datetime(s).is_some_and(|at| (1..=9999).contains(&at.year())) => {}
            Some(_) => violations.push(Violation::new(
                "/expires_at",
                "must be an ISO 8601 datetime between the years 1 and 9999 in UTC",
            )),
        }
        // the rounds of a review form one line, all with one plugin: a new
        // round revises the latest round, never one that has a newer round
        match attrs.get("revises") {
            None | Some(Value::Null) => {}
            Some(_) if !kind.has_plugin() => {}
            Some(Value::String(id)) => match self.db.plugin_of(id)? {
                None => {
                    violations.push(Violation::new("/revises", format!("unknown review {id}")));
                }
                Some(revised) => {
                    if let Some(plugin) = attrs.get("plugin").and_then(Value::as_str)
                        && plugin != revised
                    {
                        violations.push(Violation::new(
                            "/revises",
                            format!(
                                "review {id} uses the {revised} plugin; a new round must use the same plugin"
                            ),
                        ));
                    }
                    if let Some(newer) = self.db.newer_round(id)? {
                        violations.push(Violation::new("/revises", already_revised(id, &newer)));
                    }
                }
            },
            Some(_) => violations.push(Violation::new("/revises", "must be a review id")),
        }
        // the plugin sums a review up; an agent's summary is refused, not
        // dropped unseen
        if attrs.contains_key("summary") {
            violations.push(Violation::new(
                "/summary",
                "summary is not accepted; the plugin derives it from the payload",
            ));
        }
        match attrs.get("session") {
            None | Some(Value::Null) => {}
            Some(Value::String(s)) if s.len() <= 200 => {}
            Some(_) => violations.push(Violation::new(
                "/session",
                "must be a string of at most 200 characters",
            )),
        }
        for key in ["origin", "payload"] {
            if let Some(v) = attrs.get(key)
                && !v.is_null()
                && !v.is_object()
            {
                violations.push(Violation::new(format!("/{key}"), "must be an object"));
            }
        }
        // the app shows origin.url as a link, so it must be a web address
        if let Some(Value::String(url)) = attrs.get("origin").and_then(|o| o.get("url")) {
            let lower = url.trim().to_ascii_lowercase();
            if !lower.is_empty() && !lower.starts_with("http://") && !lower.starts_with("https://")
            {
                violations.push(Violation::new(
                    "/origin/url",
                    "must be an http or https URL",
                ));
            }
        }
        if violations.is_empty() {
            Ok(kind)
        } else {
            Err(Error::Invalid(violations))
        }
    }
}

/// A review as the app opens it: the review, the plugin version it renders
/// with, and, when the version installed now does not take it, why.
#[derive(Debug)]
pub struct Opened {
    pub review: Review,
    pub plugin: Arc<Plugin>,
    pub refused: Option<String>,
    /// the bundle its plugin's installation holds now
    pub installed: Option<String>,
}

/// The review as its discard's notice describes it, for a waiter whose
/// review was deleted right after, with its repository or by itself: the
/// person discarded it, when and why.
fn discarded_from(mut review: Review, notice: &Notice) -> Review {
    let field = |key: &str| {
        notice
            .review
            .as_ref()
            .and_then(|r| r.get(key))
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    review.discarded_at = Some(
        field("discarded_at")
            .and_then(|at| parse_datetime(&at))
            .unwrap_or_else(Utc::now),
    );
    review.discarded_by = field("discarded_by");
    review.discarded_reason = field("discarded_reason");
    review
}

/// What a wait on a session waits for: one of the states of attention in
/// `until`. With a `message`, the agent must have received that message
/// and reported since, so that a state from before it does not count.
/// With `after_turn`, idle and finished count only once a turn numbered
/// above it has started, so that a session that starts idle does not count
/// before its first prompt; needing the person and stopping count at once.
#[derive(Debug, Clone, Default)]
pub struct SessionWait {
    pub until: Vec<crate::presence::Attention>,
    pub message: Option<i64>,
    pub after_turn: Option<i64>,
}

impl SessionWait {
    fn reached(&self, session: &SessionRow, message: Option<&MessageRow>) -> bool {
        use crate::presence::Attention;
        let Some(attention) = Attention::parse(&session.attention) else {
            return false;
        };
        let presence = session.presence.as_ref();
        // a session whose agent exited is stopped, also while its last turn
        // shows as finished or something waits for the person
        let stopped = self.until.contains(&Attention::Stopped)
            && presence.is_some_and(|p| p.state == "stopped");
        if !stopped && !self.until.contains(&attention) {
            return false;
        }
        if let Some(message) = message {
            // an agent with no prompt hook never confirms a typed one
            let received = match message.state.as_str() {
                "typed" => Some(message.sent_at),
                _ => message.delivered_at,
            };
            // the terminal's work can deliver a typed message just before
            // the hook reports the turn it starts, so only a report since
            // then shows the state that follows it
            let reported_since =
                received.is_some_and(|at| presence.is_some_and(|p| p.updated_at > at));
            // an agent that exited since the message was sent does not read it
            let exited_since = stopped && presence.is_some_and(|p| p.state_since > message.sent_at);
            if !reported_since && !exited_since {
                return false;
            }
        }
        match (self.after_turn, attention) {
            (Some(turn), Attention::Idle | Attention::Finished) if !stopped => {
                presence.is_some_and(|p| p.turn > turn)
            }
            _ => true,
        }
    }
}

/// How errors name the reviews of a kind that has no plugin.
fn plural(kind: Kind) -> &'static str {
    match kind {
        Kind::Feedback => "feedback reports",
        _ => "questions",
    }
}
