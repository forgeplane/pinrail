//! Browser extensions: pairing one with Pinrail, and the token it then
//! works with.
//!
//! An extension asks to be paired and shows the code it is answered with.
//! The person compares that code with the one the app shows, and approves
//! or denies the pairing. An approved extension collects a token of its
//! own, which allows only the scopes the person granted. The extension
//! never holds the person token.
//!
//! A pairing that waits is kept in memory only. A paired extension is a
//! row in the database, with the SHA-256 digest of its token.
//!
//! The app hears of each pairing, and of how it ends, as a
//! `browser_pairing` notice, and of a change to the paired extensions as
//! `browser_extensions_changed`.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use tokio::sync::Notify;

use crate::db::{BrowserExtension, Db, NewBrowserExtension};
use crate::error::{Error, Violation};
use crate::events::{self, Bus, Notice};
use crate::reviews::iso;
use crate::runtime::digest;

/// How long a pairing waits for the person, in seconds.
pub const PAIRING_SECONDS: i64 = 120;
/// How many pairings may wait for the person at once.
pub const MAX_PAIRINGS: usize = 3;
/// The longest name an extension or its browser can give.
pub const MAX_NAME: usize = 80;
/// How often, at most, the use of a token is recorded.
const RECORD_USE_EVERY: i64 = 60;
/// The schemes of the origins extensions run on.
const EXTENSION_SCHEMES: [&str; 2] = ["chrome-extension://", "moz-extension://"];
/// The characters of a pairing code: none is easily read as another.
const CODE_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// What a browser token can allow.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /// Read sessions, runs, threads, events, run output and screens.
    SessionsRead,
    /// Send, retype and delete a message.
    SessionsMessage,
    /// Save a session file.
    SessionsFiles,
    /// Open the browser link, post picks and share tabs.
    BrowserLink,
    /// Issue a terminal ticket.
    TerminalsAttach,
    /// Start, resume and stop a run.
    RunsControl,
    /// Add a work item.
    ItemsWrite,
    /// Answer a question.
    QuestionsAnswer,
}

impl Scope {
    pub const ALL: [Scope; 8] = [
        Scope::SessionsRead,
        Scope::SessionsMessage,
        Scope::SessionsFiles,
        Scope::BrowserLink,
        Scope::TerminalsAttach,
        Scope::RunsControl,
        Scope::ItemsWrite,
        Scope::QuestionsAnswer,
    ];

    /// The scope's name, as requests and the database give it.
    pub fn name(self) -> &'static str {
        match self {
            Scope::SessionsRead => "sessions:read",
            Scope::SessionsMessage => "sessions:message",
            Scope::SessionsFiles => "sessions:files",
            Scope::BrowserLink => "browser:link",
            Scope::TerminalsAttach => "terminals:attach",
            Scope::RunsControl => "runs:control",
            Scope::ItemsWrite => "items:write",
            Scope::QuestionsAnswer => "questions:answer",
        }
    }

    pub fn parse(name: &str) -> Option<Scope> {
        Scope::ALL.into_iter().find(|scope| scope.name() == name)
    }
}

/// Whether `origin` is the origin of a browser extension.
pub fn is_extension_origin(origin: &str) -> bool {
    EXTENSION_SCHEMES
        .iter()
        .any(|scheme| origin.len() > scheme.len() && origin.starts_with(scheme))
}

/// Why a pairing request was not answered.
#[derive(Debug)]
pub enum PairingError {
    /// As many pairings as may wait at once already do.
    TooMany,
    /// The secret presented is not the one the pairing was requested with.
    WrongSecret,
    Failed(Error),
}

impl From<Error> for PairingError {
    fn from(error: Error) -> Self {
        PairingError::Failed(error)
    }
}

/// How a pairing ended, for the extension that waited for it.
#[derive(Debug)]
pub enum Paired {
    /// The person approved it: the token, and the extension as recorded.
    Approved {
        token: String,
        extension: Value,
    },
    Denied,
}

#[derive(Debug)]
enum Outcome {
    Pending,
    /// Approved, with the token until the extension collects it.
    Approved {
        token: String,
        extension: BrowserExtension,
    },
    Denied,
}

/// A pairing that waits for the person, or for the extension to collect
/// its outcome.
#[derive(Debug)]
struct Pairing {
    id: String,
    name: String,
    browser: String,
    origin: String,
    /// The scopes the extension asked for.
    scopes: Vec<String>,
    /// The SHA-256 digest, in hex, of the secret the extension holds.
    secret_digest: String,
    code: String,
    expires_at: DateTime<Utc>,
    outcome: Outcome,
}

impl Pairing {
    fn to_json(&self) -> Value {
        self.json_as(match self.outcome {
            Outcome::Pending => "pending",
            Outcome::Approved { .. } => "approved",
            Outcome::Denied => "denied",
        })
    }

    /// The pairing in this state.
    fn json_as(&self, state: &str) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "browser": self.browser,
            "origin": self.origin,
            "scopes": self.scopes,
            "code": self.code,
            "expires_at": iso(self.expires_at),
            "state": state,
        })
    }
}

/// Pairing and the paired extensions.
#[derive(Debug)]
pub struct Browser {
    db: Arc<Db>,
    bus: Bus,
    pairings: Mutex<Vec<Pairing>>,
    /// The origins of the paired extensions, which every request is
    /// checked against: read from the database when it changes.
    origins: RwLock<HashSet<String>>,
    /// Wakes the extensions that wait for a pairing when one ends.
    ended: Notify,
}

impl Browser {
    pub(crate) fn new(db: Arc<Db>, bus: Bus) -> Self {
        let browser = Browser {
            db,
            bus,
            pairings: Mutex::default(),
            origins: RwLock::default(),
            ended: Notify::new(),
        };
        if let Err(error) = browser.read_origins() {
            tracing::warn!("the paired browser extensions could not be read: {error}");
        }
        browser
    }

    /// Starts a pairing for the extension at `origin`. The body gives its
    /// `name`, its `browser`, the `scopes` it asks for and `secret_digest`,
    /// the SHA-256 digest in hex of a secret it keeps. Answers the pairing,
    /// with the code to show.
    pub fn request(
        &self,
        body: &Value,
        origin: &str,
        now: DateTime<Utc>,
    ) -> Result<Value, PairingError> {
        let mut violations = Vec::new();
        let name = text(body, "name", &mut violations);
        let browser = text(body, "browser", &mut violations);
        let scopes = match scopes(body.get("scopes")) {
            Ok(scopes) if scopes.is_empty() => {
                violations.push(Violation::new("/scopes", "name at least one scope"));
                scopes
            }
            Ok(scopes) => scopes,
            Err(violation) => {
                violations.push(violation);
                Vec::new()
            }
        };
        let secret_digest = body
            .get("secret_digest")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        if secret_digest.len() != 64 || !secret_digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            violations.push(Violation::new(
                "/secret_digest",
                "must be a SHA-256 digest, as 64 hexadecimal characters",
            ));
        }
        if !violations.is_empty() {
            return Err(Error::Invalid(violations).into());
        }

        let mut pairings = self.pairings(now);
        let waiting = pairings
            .iter()
            .filter(|p| matches!(p.outcome, Outcome::Pending))
            .count();
        if waiting >= MAX_PAIRINGS {
            return Err(PairingError::TooMany);
        }
        let pairing = Pairing {
            id: crate::id::next_pairing(),
            name,
            browser,
            origin: origin.to_string(),
            scopes,
            secret_digest,
            code: new_code(),
            expires_at: now + chrono::Duration::seconds(PAIRING_SECONDS),
            outcome: Outcome::Pending,
        };
        let json = pairing.to_json();
        pairings.push(pairing);
        drop(pairings);
        self.announce(events::BROWSER_PAIRING, &json);
        Ok(json)
    }

    /// Approves a pairing with the `scopes` the body grants, each of which
    /// the extension asked for. Records the extension and answers it. Its
    /// token waits for the extension to collect it.
    pub fn approve(&self, id: &str, body: &Value, now: DateTime<Utc>) -> Result<Value, Error> {
        let mut pairings = self.pairings(now);
        let pairing = pending(&mut pairings, id)?;
        let granted = scopes(body.get("scopes")).map_err(|v| Error::Invalid(vec![v]))?;
        if let Some(extra) = granted.iter().find(|s| !pairing.scopes.contains(s)) {
            return Err(Error::invalid(
                "/scopes",
                format!("the extension did not ask for {extra}"),
            ));
        }
        let token = crate::config::new_token();
        let extension = self.db.add_browser_extension(
            &NewBrowserExtension {
                id: &crate::id::next_browser_extension(),
                name: &pairing.name,
                browser: &pairing.browser,
                origin: &pairing.origin,
                token_digest: &digest(&token),
                scopes: &granted,
            },
            now,
        )?;
        let json = extension.to_json();
        pairing.outcome = Outcome::Approved { token, extension };
        let approved = pairing.to_json();
        drop(pairings);
        self.read_origins()?;
        self.ended.notify_waiters();
        self.announce(events::BROWSER_PAIRING, &approved);
        self.announce(events::BROWSER_EXTENSIONS_CHANGED, &json!({}));
        Ok(json)
    }

    /// Denies a pairing.
    pub fn deny(&self, id: &str, now: DateTime<Utc>) -> Result<(), Error> {
        let mut pairings = self.pairings(now);
        let pairing = pending(&mut pairings, id)?;
        pairing.outcome = Outcome::Denied;
        let denied = pairing.to_json();
        drop(pairings);
        self.ended.notify_waiters();
        self.announce(events::BROWSER_PAIRING, &denied);
        Ok(())
    }

    /// Waits until the pairing ends, for `timeout` at most, and answers how
    /// it ended to the holder of its `secret`, once: `None` while it still
    /// waits for the person. A pairing that expired is not found.
    pub async fn wait(
        &self,
        id: &str,
        secret: &str,
        timeout: Duration,
    ) -> Result<Option<Paired>, PairingError> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            // listening before the look, so an end between the two is heard
            let ended = self.ended.notified();
            tokio::pin!(ended);
            ended.as_mut().enable();
            let now = Utc::now();
            let expires_at = match self.collect(id, secret, now)? {
                Ok(paired) => return Ok(Some(paired)),
                Err(expires_at) => expires_at,
            };
            let left = (expires_at - now).to_std().unwrap_or_default();
            let until = deadline.min(tokio::time::Instant::now() + left);
            if tokio::time::timeout_at(until, ended).await.is_err()
                && tokio::time::Instant::now() >= deadline
            {
                return Ok(None);
            }
        }
    }

    /// How the pairing ended, taking it away, or when it expires while it
    /// still waits for the person.
    fn collect(
        &self,
        id: &str,
        secret: &str,
        now: DateTime<Utc>,
    ) -> Result<Result<Paired, DateTime<Utc>>, PairingError> {
        let mut pairings = self.pairings(now);
        let Some(at) = pairings.iter().position(|p| p.id == id) else {
            return Err(not_found(id).into());
        };
        if digest(secret) != pairings[at].secret_digest {
            return Err(PairingError::WrongSecret);
        }
        if matches!(pairings[at].outcome, Outcome::Pending) {
            return Ok(Err(pairings[at].expires_at));
        }
        Ok(Ok(match pairings.remove(at).outcome {
            Outcome::Approved { token, extension } => Paired::Approved {
                token,
                extension: extension.to_json(),
            },
            _ => Paired::Denied,
        }))
    }

    /// Forgets the pairings that expired, as of `now`.
    pub fn sweep(&self, now: DateTime<Utc>) {
        drop(self.pairings(now));
    }

    /// The paired extensions, newest first.
    pub fn extensions(&self) -> Result<Vec<Value>, Error> {
        let extensions = self.db.browser_extensions()?;
        Ok(extensions.iter().map(BrowserExtension::to_json).collect())
    }

    /// Removes a paired extension: its token is revoked.
    pub fn remove(&self, id: &str, now: DateTime<Utc>) -> Result<(), Error> {
        if !self.db.revoke_browser_extension(id, now)? {
            return Err(Error::NotFound(format!("browser extension {id}")));
        }
        self.read_origins()?;
        self.announce(events::BROWSER_EXTENSIONS_CHANGED, &json!({}));
        Ok(())
    }

    /// The extension a browser token belongs to, unless it is revoked or
    /// the request comes from another origin than the extension's.
    /// Records the use of the token.
    pub fn authorize(
        &self,
        token: &str,
        origin: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<Option<BrowserExtension>, Error> {
        let Some(extension) = self.db.browser_extension_for_token(&digest(token))? else {
            return Ok(None);
        };
        if origin.is_some_and(|origin| origin != extension.origin) {
            return Ok(None);
        }
        let recorded = extension
            .last_used_at
            .is_some_and(|at| now - at < chrono::Duration::seconds(RECORD_USE_EVERY));
        if !recorded {
            self.db.touch_browser_extension(&extension.id, now)?;
        }
        Ok(Some(extension))
    }

    /// Whether a paired extension runs on `origin`.
    pub fn is_paired(&self, origin: &str) -> bool {
        self.origins
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .contains(origin)
    }

    /// Reads the paired extensions' origins again.
    fn read_origins(&self) -> Result<(), Error> {
        let origins = self
            .db
            .browser_extensions()?
            .into_iter()
            .map(|extension| extension.origin)
            .collect();
        *self.origins.write().unwrap_or_else(PoisonError::into_inner) = origins;
        Ok(())
    }

    /// The pairings, without those that expired as of `now`: the
    /// extensions that wait for one of them are woken, and the app hears of
    /// each that the person had not answered.
    fn pairings(&self, now: DateTime<Utc>) -> MutexGuard<'_, Vec<Pairing>> {
        let mut pairings = self.pairings.lock().unwrap_or_else(PoisonError::into_inner);
        let before = pairings.len();
        pairings.retain(|pairing| {
            if pairing.expires_at > now {
                return true;
            }
            if matches!(pairing.outcome, Outcome::Pending) {
                self.announce(events::BROWSER_PAIRING, &pairing.json_as("expired"));
            }
            false
        });
        if pairings.len() < before {
            self.ended.notify_waiters();
        }
        pairings
    }

    /// Records an event and publishes its notice.
    fn announce(&self, kind: &str, attrs: &Value) {
        match self.db.append_event(None, kind, None, attrs) {
            Ok(event_id) => self.bus.publish(Notice::new(event_id, kind, attrs)),
            Err(error) => tracing::warn!("a {kind} event was not recorded: {error}"),
        }
    }
}

fn not_found(id: &str) -> Error {
    Error::NotFound(format!("pairing {id}"))
}

/// The pairing of this id while it waits for the person.
fn pending<'a>(pairings: &'a mut [Pairing], id: &str) -> Result<&'a mut Pairing, Error> {
    let pairing = pairings
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| not_found(id))?;
    match pairing.outcome {
        Outcome::Pending => Ok(pairing),
        Outcome::Approved { .. } => Err(Error::Conflict(
            "This pairing is already approved.".to_string(),
        )),
        Outcome::Denied => Err(Error::Conflict(
            "This pairing is already denied.".to_string(),
        )),
    }
}

/// A name the body gives under `key`, trimmed.
fn text(body: &Value, key: &str, violations: &mut Vec<Violation>) -> String {
    let value = body.get(key).and_then(Value::as_str).unwrap_or("").trim();
    if value.is_empty() {
        violations.push(Violation::new(format!("/{key}"), "is required"));
    } else if value.chars().count() > MAX_NAME {
        violations.push(Violation::new(
            format!("/{key}"),
            format!("must be {MAX_NAME} characters at most"),
        ));
    }
    value.to_string()
}

/// The scopes a body names, each once, in the order of [`Scope::ALL`].
fn scopes(value: Option<&Value>) -> Result<Vec<String>, Violation> {
    let Some(names) = value.and_then(Value::as_array) else {
        return Err(Violation::new("/scopes", "must be a list of scopes"));
    };
    let mut named = Vec::new();
    for (i, name) in names.iter().enumerate() {
        match name.as_str().and_then(Scope::parse) {
            Some(scope) => named.push(scope),
            None => {
                return Err(Violation::new(
                    format!("/scopes/{i}"),
                    "is not a scope a browser token can have",
                ));
            }
        }
    }
    Ok(Scope::ALL
        .into_iter()
        .filter(|scope| named.contains(scope))
        .map(|scope| scope.name().to_string())
        .collect())
}

/// Six random characters for the person to compare.
fn new_code() -> String {
    let mut bytes = [0u8; 6];
    getrandom::fill(&mut bytes).expect("the operating system's random numbers");
    bytes
        .iter()
        .map(|b| CODE_ALPHABET[(b & 31) as usize] as char)
        .collect()
}
