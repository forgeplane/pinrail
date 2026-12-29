//! The browser link: the connection a paired extension keeps open to the
//! core while it shares tabs, the tabs shared with each session, and what
//! the core holds of them.
//!
//! A tab can be shared with several sessions. What the core holds of it is
//! the tab's, read by each of its sessions; each session has its own
//! options, whether its agent may change the page and whether cookie and
//! authorization headers are hidden from it.
//!
//! The extension opens the link with a ticket, since a browser cannot set
//! `Authorization` on a WebSocket. Messages are JSON with a `t` field. Each
//! side first says `hello` with the protocol version `v`. The extension
//! then sends:
//!
//! - `tabs`, the whole list of the tabs it shares, whenever it changes;
//! - `events`, the console and network events of one shared tab;
//! - `reply`, its answer to a command, followed by a binary message when
//!   `binary` is true, as for a screenshot;
//! - `ping` every 20 seconds, which the core answers with `pong`.
//!
//! Each tab of `tabs` lists its `sessions`, each with its `agent`, its
//! `session`, `actions` and `redact`.
//!
//! The core sends `command` with an `id`, `refused` for a session it does
//! not take a tab for, `unshare` when the person stops sharing a tab with a
//! session in the app, and `activity` for each read an agent makes from the
//! core's buffers, so the extension can list what the agent did. Each names
//! the session it is for by its `agent` and `session`.
//!
//! Console messages and network requests are kept per tab in memory, up to
//! a limit, oldest dropped first. They are never written to the database
//! or the log. A tab's buffers go when the tab is no longer shared, when
//! its extension is removed, and when the core quits. They stay while the
//! link is down, so an agent can read them without the browser.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use futures_util::{Sink, SinkExt, Stream, StreamExt};
use serde_json::{Map, Value, json};
use tokio::sync::{Notify, mpsc, oneshot};

use crate::db::Db;
use crate::error::Error;
use crate::events::{self, Bus, Notice};
use crate::reviews::iso;

/// The link protocol's version. The core also takes the one before it,
/// since a released extension can be older than the app.
pub const VERSION: u64 = 1;
/// The oldest version the core takes.
pub const OLDEST_VERSION: u64 = 1;
/// How many console entries a tab keeps.
pub const MAX_CONSOLE: usize = 2_000;
/// How many network requests a tab keeps.
pub const MAX_NETWORK: usize = 1_000;
/// The most WebSocket frames a tab keeps of one socket.
pub const MAX_FRAMES: usize = 200;
/// The most bytes of a WebSocket message's text that are kept.
pub const MAX_FRAME_TEXT: usize = 4 * 1024;
/// The most bytes of one console message.
pub const MAX_MESSAGE: usize = 8 * 1024;
/// The most frames of a stack trace.
pub const MAX_STACK: usize = 20;
/// How many tabs can be shared with one session.
pub const MAX_TABS: usize = 10;
/// How many entries a listing gives unless asked otherwise, and at most.
pub const DEFAULT_LIMIT: usize = 50;
pub const MAX_LIMIT: usize = 500;
/// The largest message the extension may send: a screenshot is 4 MB at most.
pub const MAX_FROM_EXTENSION: usize = 8 * 1024 * 1024;
/// How long a ticket opens the link.
const TICKET_FOR: Duration = Duration::from_secs(30);
/// How long the extension has to say `hello`.
const HELLO_WITHIN: Duration = Duration::from_secs(10);
/// How long the link may stay silent. The extension pings every 20 seconds.
const SILENT_FOR: Duration = Duration::from_secs(60);
/// How long one message to the extension may take to go out.
const SEND_WITHIN: Duration = Duration::from_secs(10);
/// The most characters of a tab's address and title.
const MAX_URL: usize = 2_048;
const MAX_TITLE: usize = 200;
/// How many message-to-tab associations are kept in memory.
const MAX_MESSAGE_TABS: usize = 256;

/// What an agent was last told about one shared tab.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToldTab {
    pub tab: i64,
    pub url: String,
    pub title: String,
    pub paused: bool,
    pub actions: bool,
    pub full: bool,
    /// Whether the extension records what the person does in the tab.
    pub recording: bool,
    /// The browser the tab is in, such as `Firefox`.
    pub browser: Option<String>,
}

impl ToldTab {
    fn in_firefox(&self) -> bool {
        self.browser.as_deref() == Some("Firefox")
    }
}

/// What a session was last told about its shared tabs.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ToldBrowser {
    pub tabs: Vec<ToldTab>,
    pub introduced: bool,
    /// The tab the last note said a message was sent from.
    pub focus: Option<i64>,
}

/// The close codes of the link.
pub mod close {
    pub const BAD_TICKET: u16 = 4001;
    pub const VERSION: u16 = 4002;
    pub const FORBIDDEN_ORIGIN: u16 = 4003;
    pub const SILENT: u16 = 4008;
    pub const REMOVED: u16 = 4010;
    pub const REPLACED: u16 = 4011;
}

/// A message of the link, whichever way it goes.
#[derive(Debug, Clone, PartialEq)]
pub enum Frame {
    Text(String),
    Binary(Vec<u8>),
    Close(u16, &'static str),
}

/// The setting that lets agents open tabs of their own in the person's
/// browser.
pub const AGENT_TABS: &str = "/browser/agent_tabs";

/// Why a read or a command was not answered.
#[derive(Debug)]
pub enum LinkError {
    /// The extension that shares the tab is not connected.
    Offline,
    /// No browser extension is connected, to open a tab in.
    NoBrowser,
    /// The person has not let agents open tabs of their own.
    AgentTabsOff,
    /// No tab is shared with the session.
    NoSharedTab,
    /// The session shares tabs, and none has this id.
    UnknownTab(String),
    /// The tab moved to another site, and the person has not confirmed it.
    Paused,
    /// The command changes the page, which the person has not allowed.
    ActionsNotAllowed,
    /// The extension did not answer in time.
    Timeout,
    /// The request carries the token of a run in another session, as the
    /// message says.
    RunMismatch(String),
    /// The extension answered that it could not do it: its `error` and
    /// `message`.
    Refused(String, String),
    Failed(Error),
}

impl From<Error> for LinkError {
    fn from(error: Error) -> Self {
        LinkError::Failed(error)
    }
}

impl From<rusqlite::Error> for LinkError {
    fn from(error: rusqlite::Error) -> Self {
        LinkError::Failed(Error::Database(error))
    }
}

/// The extension's answer to a command: its result, and the bytes that
/// followed it, such as a screenshot's.
#[derive(Debug)]
pub struct Reply {
    pub result: Value,
    pub binary: Option<Vec<u8>>,
}

/// Which console entries a read asks for.
#[derive(Debug, Default)]
pub struct ConsoleQuery {
    /// The levels to keep: all of them when empty.
    pub levels: Vec<String>,
    /// The entries after this cursor's.
    pub after: Option<u64>,
    pub limit: usize,
    /// The text an entry contains, whatever its case.
    pub grep: Option<String>,
    /// Also what the browser's other extensions logged, which is left out
    /// by default: it is not the page's.
    pub extensions: bool,
}

/// Which network requests a read asks for.
#[derive(Debug, Default)]
pub struct NetworkQuery {
    /// Only the requests that failed or were answered with 400 or more.
    pub failed: bool,
    /// The text the request's address contains.
    pub url: Option<String>,
    pub method: Option<String>,
    pub after: Option<u64>,
    pub limit: usize,
    /// Also the requests for the browser's extensions' own files, which are
    /// left out by default: they are not the page's.
    pub extensions: bool,
}

/// Whether an address is an extension's own, such as a content script.
fn extension_url(url: Option<&str>) -> bool {
    url.is_some_and(|url| {
        url.starts_with("chrome-extension://") || url.starts_with("moz-extension://")
    })
}

/// Whether a console entry came from an extension's script rather than the
/// page's: where it was logged, or the top of its stack.
fn from_extension(entry: &Value) -> bool {
    extension_url(entry["url"].as_str()) || extension_url(entry["stack"][0]["url"].as_str())
}

/// The entries of one kind a tab keeps, oldest first.
#[derive(Debug, Default)]
struct Ring {
    entries: VecDeque<Value>,
    /// The sequence number of the entry added or changed last.
    last: u64,
    /// How many entries were dropped to stay within the limit.
    dropped: u64,
}

impl Ring {
    fn push(&mut self, mut entry: Value, limit: usize) {
        self.last += 1;
        entry["seq"] = json!(self.last);
        self.entries.push_back(entry);
        while self.entries.len() > limit {
            self.entries.pop_front();
            self.dropped += 1;
        }
    }

    fn totals(&self) -> Value {
        json!({ "entries": self.entries.len(), "dropped": self.dropped })
    }
}

/// The headers whose values are hidden from a session that asks for it.
const SECRET_HEADERS: [&str; 4] = [
    "cookie",
    "set-cookie",
    "authorization",
    "proxy-authorization",
];
/// What a hidden header's value reads.
const REDACTED: &str = "[redacted]";

/// A session a tab is shared with, and its options.
#[derive(Debug, Clone)]
struct Reader {
    agent: String,
    /// The session, by Pinrail's id.
    session: String,
    /// Whether the session's agent may change the page.
    actions: bool,
    /// Whether cookie and authorization headers are hidden from the
    /// session's agent.
    redact: bool,
    /// Whether the session's agent opened the tab, with `pinrail browser
    /// open`.
    own: bool,
}

impl Reader {
    fn is(&self, agent: &str, session: &str) -> bool {
        self.agent == agent && self.session == session
    }
}

/// Whether `name` is a framework's name as the extension gives it: a short
/// lowercase word, such as `react`.
fn is_framework_name(name: &str) -> bool {
    (1..=32).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A browser's name as the extension gives it, such as `Chrome`: a short
/// name of letters, digits and spaces, or none.
pub fn browser_name(given: &Value) -> Option<String> {
    given
        .as_str()
        .filter(|name| (1..=32).contains(&name.len()))
        .filter(|name| name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b' '))
        .map(str::to_string)
}

/// A tab an extension shares with one or more sessions.
#[derive(Debug)]
struct Tab {
    extension: String,
    /// The browser's own id of the tab.
    tab: i64,
    /// The sessions the tab is shared with, in the order they joined.
    readers: Vec<Reader>,
    url: String,
    title: String,
    /// The framework the extension detected the page is a development
    /// build of, such as `react`.
    framework: Option<String>,
    /// The browser the tab is in, such as `Firefox`.
    browser: Option<String>,
    /// The tab moved to another site, and waits for the person.
    paused: bool,
    /// Whether the extension keeps the browser's debugger attached, for the
    /// browser's own messages and response bodies.
    full: bool,
    /// Whether the extension records what the person does in the tab, for
    /// `pinrail browser replay`.
    recording: bool,
    shared_at: DateTime<Utc>,
    console: Ring,
    network: Ring,
    /// The last frames of each WebSocket, by the request's key, in full
    /// capture.
    frames: HashMap<String, Ring>,
    /// The number of the next request, as `r_<n>`.
    next_request: u64,
}

impl Tab {
    fn id(&self) -> String {
        self.tab.to_string()
    }

    /// The session's entry, if the tab is shared with it.
    fn reader(&self, agent: &str, session: &str) -> Option<&Reader> {
        self.readers.iter().find(|r| r.is(agent, session))
    }

    fn is_shared_with(&self, agent: &str, session: &str) -> bool {
        self.reader(agent, session).is_some()
    }

    /// Whether the session's agent may change the page.
    fn allows_actions(&self, agent: &str, session: &str) -> bool {
        self.reader(agent, session).is_some_and(|r| r.actions)
    }

    fn to_json(&self, connected: bool, agent: &str, session: &str) -> Value {
        json!({
            "id": self.id(),
            "url": self.url,
            "title": self.title,
            "framework": self.framework,
            "browser": self.browser,
            "state": if self.paused { "paused" } else { "shared" },
            "actions": self.allows_actions(agent, session),
            "own": self.reader(agent, session).is_some_and(|r| r.own),
            "capture": if self.full { "full" } else { "light" },
            "recording": self.recording,
            "connected": connected,
            "shared_at": iso(self.shared_at),
            "console": self.console.totals(),
            "network": self.network.totals(),
        })
    }

    /// The tab as a listing names it above its entries.
    fn summary(&self) -> Value {
        json!({ "id": self.id(), "url": self.url, "title": self.title })
    }

    /// The tab as the session knows it.
    fn snapshot(&self, agent: &str, session: &str) -> ToldTab {
        ToldTab {
            tab: self.tab,
            url: self.url.clone(),
            title: self.title.clone(),
            paused: self.paused,
            actions: self.allows_actions(agent, session),
            full: self.full,
            recording: self.recording,
            browser: self.browser.clone(),
        }
    }
}

/// An extension's open link.
#[derive(Debug)]
struct Connected {
    /// Which of the extension's links this is, so a link that was replaced
    /// does not close its successor.
    id: u64,
    to_extension: mpsc::UnboundedSender<Frame>,
}

#[derive(Debug)]
struct Pending {
    link: u64,
    reply: oneshot::Sender<Result<Reply, LinkError>>,
}

#[derive(Debug, Default)]
struct Inner {
    /// The tickets not yet used: the extension each is for, by its id and
    /// its origin, and when it expires.
    tickets: HashMap<String, (String, String, Instant)>,
    links: HashMap<String, Connected>,
    /// The tab currently beside each connected extension's open side panel.
    active_tabs: HashMap<String, i64>,
    tabs: Vec<Tab>,
    /// Optional active browser tab sent with a side-panel message, by
    /// message id, kept in memory only.
    message_tabs: VecDeque<(i64, i64)>,
    /// The tab an agent was started from, as the start gave it, by the id
    /// of its first task when that is typed: the extension may share the
    /// tab with the new session only later
    first_task_tabs: HashMap<i64, ToldTab>,
    /// What each `(agent, session)` was last told about its shared tabs.
    told: HashMap<(String, String), ToldBrowser>,
    pending: HashMap<u64, Pending>,
    next_command: u64,
    next_link: u64,
}

impl Inner {
    /// The session's tab with this id, or the one shared last.
    fn tab(&mut self, agent: &str, session: &str, id: Option<&str>) -> Result<&mut Tab, LinkError> {
        let has_any = self
            .tabs
            .iter()
            .any(|tab| tab.is_shared_with(agent, session));
        if !has_any {
            // the agent is about to hear that no tab is shared
            if let Some(told) = self.told.get_mut(&(agent.to_string(), session.to_string())) {
                told.tabs.clear();
            }
            return Err(LinkError::NoSharedTab);
        }
        let mut shared = self
            .tabs
            .iter_mut()
            .filter(|tab| tab.is_shared_with(agent, session));
        match id {
            Some(id) => shared
                .find(|tab| tab.id() == id)
                .ok_or_else(|| LinkError::UnknownTab(id.to_string())),
            None => Ok(shared.last().expect("the session shares a tab")),
        }
    }
}

/// A command for the extension: its name, its params, and the title the
/// agent gave it.
struct Asked<'a> {
    command: &'a str,
    params: Value,
    title: Option<&'a str>,
}

/// The links of the paired extensions and the tabs they share.
#[derive(Debug)]
pub struct BrowserLink {
    db: Arc<Db>,
    bus: Bus,
    inner: Mutex<Inner>,
    /// Wakes the reads that wait for a console message.
    logged: Notify,
}

impl BrowserLink {
    pub(crate) fn new(db: Arc<Db>, bus: Bus) -> Self {
        BrowserLink {
            db,
            bus,
            inner: Mutex::default(),
            logged: Notify::new(),
        }
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A ticket that opens the link of `extension`, which runs on `origin`,
    /// once within 30 seconds: the ticket, and the seconds it lasts.
    pub fn ticket(&self, extension: &str, origin: &str) -> (String, u64) {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).expect("the operating system's random numbers");
        let ticket: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let mut inner = self.inner();
        let now = Instant::now();
        inner.tickets.retain(|_, (_, _, until)| *until > now);
        inner.tickets.insert(
            ticket.clone(),
            (extension.to_string(), origin.to_string(), now + TICKET_FOR),
        );
        (ticket, TICKET_FOR.as_secs())
    }

    /// Uses up a ticket: the id and the origin of the extension it was
    /// issued for, unless it expired.
    pub fn take_ticket(&self, ticket: &str) -> Option<(String, String)> {
        self.inner()
            .tickets
            .remove(ticket)
            .filter(|(_, _, until)| *until > Instant::now())
            .map(|(extension, origin, _)| (extension, origin))
    }

    /// Pinrail's id of the session a path names, by the agent's own id for
    /// it, as an agent does, or by Pinrail's, as the app does.
    pub fn session(&self, agent: &str, id: &str) -> Result<Option<String>, Error> {
        if let Some(session) = self.db.find_session(agent, id)? {
            return Ok(Some(session));
        }
        Ok(self.db.has_session(agent, id)?.then(|| id.to_string()))
    }

    /// Serves the link of `extension` until either side ends it: `from` is
    /// what the extension sends, and `to` takes what the core sends.
    pub async fn serve<R, W>(&self, extension: &str, mut from: R, mut to: W)
    where
        R: Stream<Item = Frame> + Unpin,
        W: Sink<Frame> + Unpin,
    {
        let hello = json!({ "t": "hello", "v": VERSION, "oldest": OLDEST_VERSION });
        if send(&mut to, Frame::Text(hello.to_string())).await.is_err() {
            return;
        }
        let theirs = match tokio::time::timeout(HELLO_WITHIN, from.next()).await {
            Ok(Some(Frame::Text(text))) => serde_json::from_str::<Value>(&text).unwrap_or_default(),
            _ => Value::Null,
        };
        let version = theirs["v"].as_u64().unwrap_or(0);
        if theirs["t"] != "hello" || !(OLDEST_VERSION..=VERSION).contains(&version) {
            let _ = send(
                &mut to,
                Frame::Close(close::VERSION, "unsupported protocol version"),
            )
            .await;
            return;
        }
        let (link, mut outgoing) = self.connect(extension);
        self.set_tabs(extension, &theirs["tabs"]);
        if let Some(active) = theirs.get("active_tab") {
            self.set_active_tab(extension, active.as_i64());
        }
        // the result of a command whose bytes are still to come
        let mut awaited: Option<(u64, Value)> = None;
        let code = loop {
            tokio::select! {
                frame = outgoing.recv() => {
                    let Some(frame) = frame else { break None };
                    let closes = matches!(frame, Frame::Close(..));
                    if send(&mut to, frame).await.is_err() || closes {
                        break None;
                    }
                }
                frame = tokio::time::timeout(SILENT_FOR, from.next()) => match frame {
                    Err(_) => break Some((close::SILENT, "nothing heard for a minute")),
                    Ok(None | Some(Frame::Close(..))) => break None,
                    Ok(Some(Frame::Binary(bytes))) => {
                        if let Some((id, result)) = awaited.take() {
                            self.answer(link, id, Ok(Reply { result, binary: Some(bytes) }));
                        }
                    }
                    Ok(Some(Frame::Text(text))) => {
                        let Ok(message) = serde_json::from_str::<Value>(&text) else {
                            continue;
                        };
                        match message["t"].as_str() {
                            Some("ping") => {
                                tracing::trace!("link {link} of {extension}: ping");
                                let pong = Frame::Text(json!({ "t": "pong" }).to_string());
                                if send(&mut to, pong).await.is_err() {
                                    tracing::debug!("link {link} of {extension}: the pong could not be sent");
                                    break None;
                                }
                            }
                            Some("tabs") => self.set_tabs(extension, &message["tabs"]),
                            Some("active_tab") => {
                                self.set_active_tab(extension, message["tab"].as_i64());
                            }
                            Some("events") => self.record(extension, &message),
                            Some("reply") => awaited = self.reply(link, message),
                            _ => {}
                        }
                    }
                }
            }
        };
        tracing::debug!(
            "link {link} of {extension} ended: {}",
            code.map_or("closed by the extension or replaced", |(_, reason)| reason)
        );
        if let Some((code, reason)) = code {
            let _ = send(&mut to, Frame::Close(code, reason)).await;
        }
        self.disconnect(extension, link);
    }

    /// Records the extension's link, in place of one it had open.
    fn connect(&self, extension: &str) -> (u64, mpsc::UnboundedReceiver<Frame>) {
        let (to_extension, outgoing) = mpsc::unbounded_channel();
        let mut inner = self.inner();
        inner.next_link += 1;
        let id = inner.next_link;
        let replaced = inner
            .links
            .insert(extension.to_string(), Connected { id, to_extension });
        if let Some(replaced) = replaced {
            let _ = replaced
                .to_extension
                .send(Frame::Close(close::REPLACED, "replaced"));
            fail_pending(&mut inner, replaced.id);
        }
        let sessions = sessions_of(&inner, extension);
        drop(inner);
        self.announce(sessions);
        (id, outgoing)
    }

    /// Forgets a link that ended. The tabs stay, with what they hold.
    fn disconnect(&self, extension: &str, link: u64) {
        let mut inner = self.inner();
        if inner.links.get(extension).is_some_and(|l| l.id == link) {
            inner.links.remove(extension);
            inner.active_tabs.remove(extension);
        }
        fail_pending(&mut inner, link);
        let sessions = sessions_of(&inner, extension);
        drop(inner);
        self.announce(sessions);
    }

    /// Whether the extension's link is open.
    pub fn is_connected(&self, extension: &str) -> bool {
        self.inner().links.contains_key(extension)
    }

    /// Records the tab currently beside an extension's open side panel, or
    /// clears it when the panel closes or moves off a web page.
    fn set_active_tab(&self, extension: &str, tab: Option<i64>) {
        let mut inner = self.inner();
        match tab {
            Some(tab) => {
                inner.active_tabs.insert(extension.to_string(), tab);
            }
            None => {
                inner.active_tabs.remove(extension);
            }
        }
    }

    /// Remembers the active browser tab a side-panel message was sent from,
    /// in memory only.
    pub fn remember_message_tab(&self, message_id: i64, tab: i64) {
        let mut inner = self.inner();
        inner.message_tabs.retain(|(id, _)| *id != message_id);
        inner.message_tabs.push_back((message_id, tab));
        while inner.message_tabs.len() > MAX_MESSAGE_TABS {
            inner.message_tabs.pop_front();
        }
    }

    /// Reads the browser tab remembered for `message_id`, without removing it.
    pub fn peek_message_tab(&self, message_id: i64) -> Option<i64> {
        self.inner()
            .message_tabs
            .iter()
            .find(|(id, _)| *id == message_id)
            .map(|(_, tab)| *tab)
    }

    /// Remembers the tab an agent was started from for its typed first
    /// task, `message_id`, so that delivery introduces it as the agent's
    /// command does when it carries the task.
    pub fn remember_first_task_tab(&self, message_id: i64, tab: ToldTab) {
        let mut inner = self.inner();
        inner.message_tabs.retain(|(id, _)| *id != message_id);
        inner.message_tabs.push_back((message_id, tab.tab));
        inner.first_task_tabs.insert(message_id, tab);
        while inner.message_tabs.len() > MAX_MESSAGE_TABS {
            if let Some((old, _)) = inner.message_tabs.pop_front() {
                inner.first_task_tabs.remove(&old);
            }
        }
    }

    /// The note for a message, as [`Self::note_for_message`] gives it, or
    /// for a typed first task whose tab is not shared with the session yet,
    /// the tab's introduction from the start.
    pub fn note_for_delivery(
        &self,
        agent: &str,
        session: &str,
        message_id: i64,
    ) -> Option<(String, ToldBrowser)> {
        let tab = self.peek_message_tab(message_id);
        self.note_for_message(agent, session, tab).or_else(|| {
            let started = self.inner().first_task_tabs.get(&message_id).cloned()?;
            Some(introduce(&started))
        })
    }

    /// Removes and returns the browser tab remembered for `message_id`.
    pub fn take_message_tab(&self, message_id: i64) -> Option<i64> {
        let mut inner = self.inner();
        inner.first_task_tabs.remove(&message_id);
        let at = inner
            .message_tabs
            .iter()
            .position(|(id, _)| *id == message_id)?;
        inner.message_tabs.remove(at).map(|(_, tab)| tab)
    }

    /// Forgets what `session` was last told about its shared tabs, such as
    /// after `/clear` or `/compact`.
    pub fn reset_told(&self, agent: &str, session: &str) {
        self.inner()
            .told
            .remove(&(agent.to_string(), session.to_string()));
    }

    /// Records `snapshot` as what `session` was last told about its shared tabs.
    pub fn commit_told(&self, agent: &str, session: &str, snapshot: ToldBrowser) {
        self.inner()
            .told
            .insert((agent.to_string(), session.to_string()), snapshot);
    }

    /// Builds the browser note for a message being delivered to `session`,
    /// naming `browser_tab` when that tab is shared with the session plus
    /// any stopped or paused share changes since the agent last heard.
    pub fn note_for_message(
        &self,
        agent: &str,
        session: &str,
        browser_tab: Option<i64>,
    ) -> Option<(String, ToldBrowser)> {
        let inner = self.inner();
        let current = current_tabs(&inner, agent, session);
        let previous = inner
            .told
            .get(&(agent.to_string(), session.to_string()))
            .cloned()
            .unwrap_or_default();
        compose_browser_note(&current, &previous, browser_tab, false)
    }

    /// Builds the browser context for a prompt hook firing on `session`,
    /// using the side panel's active tab when it matches one of the
    /// session's shared tabs, plus any unannounced share changes.
    pub fn note_for_prompt(&self, agent: &str, session: &str) -> Option<(String, ToldBrowser)> {
        let inner = self.inner();
        let current = current_tabs(&inner, agent, session);
        let active = inner.tabs.iter().find_map(|tab| {
            (tab.is_shared_with(agent, session)
                && inner.active_tabs.get(&tab.extension) == Some(&tab.tab))
            .then_some(tab.tab)
        });
        let previous = inner
            .told
            .get(&(agent.to_string(), session.to_string()))
            .cloned()
            .unwrap_or_default();
        compose_browser_note(&current, &previous, active, false)
    }

    /// Builds a delta-only notice for `pinrail status`: returns `Some` only
    /// when the session's shared tabs changed since the agent last heard.
    pub fn notice_for_status(&self, agent: &str, session: &str) -> Option<(String, ToldBrowser)> {
        let inner = self.inner();
        let current = current_tabs(&inner, agent, session);
        let previous = inner
            .told
            .get(&(agent.to_string(), session.to_string()))
            .cloned()
            .unwrap_or_default();
        compose_browser_note(&current, &previous, None, true)
    }

    /// Forgets an extension the person removed: its link is closed, and its
    /// tabs go with what they hold.
    pub fn forget_extension(&self, extension: &str) {
        let mut inner = self.inner();
        let sessions = sessions_of(&inner, extension);
        inner.tabs.retain(|tab| tab.extension != extension);
        inner.active_tabs.remove(extension);
        if let Some(link) = inner.links.remove(extension) {
            let _ = link
                .to_extension
                .send(Frame::Close(close::REMOVED, "removed"));
            fail_pending(&mut inner, link.id);
        }
        drop(inner);
        self.announce(sessions);
    }

    /// Takes the list of the tabs an extension shares: a new tab starts
    /// empty, a tab no longer listed goes with what it holds, and a tab
    /// that stays keeps it while any of its sessions stays. A tab whose
    /// sessions are all new starts again, empty. A session is refused a tab
    /// when it is unknown or archived, or already has four.
    fn set_tabs(&self, extension: &str, tabs: &Value) {
        let listed: Vec<&Value> = tabs
            .as_array()
            .map(|t| t.iter().collect())
            .unwrap_or_default();
        let mut inner = self.inner();
        let mut changed = sessions_of(&inner, extension);
        let mut refused = Vec::new();
        let mut kept = Vec::new();
        for shared in listed {
            let Some(tab) = shared["tab"].as_i64() else {
                continue;
            };
            let text = |value: &Value, most: usize| -> String {
                value.as_str().unwrap_or("").chars().take(most).collect()
            };
            let at = inner
                .tabs
                .iter()
                .position(|t| t.extension == extension && t.tab == tab);
            let mut readers: Vec<Reader> = Vec::new();
            for listed in shared["sessions"].as_array().into_iter().flatten() {
                let reader = Reader {
                    agent: text(&listed["agent"], 200),
                    session: text(&listed["session"], 200),
                    actions: listed["actions"] == true,
                    // hidden unless the person shows them
                    redact: listed["redact"] != false,
                    own: listed["own"] == true,
                };
                if readers.iter().any(|r| r.is(&reader.agent, &reader.session)) {
                    continue;
                }
                let joined = at.is_none_or(|at| {
                    !inner.tabs[at].is_shared_with(&reader.agent, &reader.session)
                });
                if joined {
                    let refusal = if !self
                        .db
                        .has_session(&reader.agent, &reader.session)
                        .unwrap_or(false)
                    {
                        Some("Pinrail does not know this session.".to_string())
                    } else if self
                        .db
                        .is_archived(&reader.agent, &reader.session)
                        .unwrap_or(false)
                    {
                        Some("This session is archived.".to_string())
                    } else if inner
                        .tabs
                        .iter()
                        .filter(|t| t.is_shared_with(&reader.agent, &reader.session))
                        .count()
                        >= MAX_TABS
                    {
                        Some(format!(
                            "{MAX_TABS} tabs are already shared with this session."
                        ))
                    } else {
                        None
                    };
                    if let Some(message) = refusal {
                        refused.push((tab, reader.agent, reader.session, message));
                        continue;
                    }
                }
                changed.push((reader.agent.clone(), reader.session.clone()));
                readers.push(reader);
            }
            if readers.is_empty() {
                continue;
            }
            // a tab none of whose sessions stay, such as one moved to another
            // site and shared again with another session, starts again, empty
            let at = match at {
                Some(at)
                    if !readers
                        .iter()
                        .any(|r| inner.tabs[at].is_shared_with(&r.agent, &r.session)) =>
                {
                    inner.tabs.remove(at);
                    None
                }
                at => at,
            };
            let at = match at {
                Some(at) => at,
                None => {
                    inner.tabs.push(Tab {
                        extension: extension.to_string(),
                        tab,
                        readers: Vec::new(),
                        url: String::new(),
                        title: String::new(),
                        framework: None,
                        browser: None,
                        paused: false,
                        full: false,
                        recording: false,
                        shared_at: Utc::now(),
                        console: Ring::default(),
                        network: Ring::default(),
                        frames: HashMap::new(),
                        next_request: 0,
                    });
                    inner.tabs.len() - 1
                }
            };
            let held = &mut inner.tabs[at];
            held.readers = readers;
            held.url = text(&shared["url"], MAX_URL);
            held.title = text(&shared["title"], MAX_TITLE);
            held.framework = shared["framework"]
                .as_str()
                .filter(|name| is_framework_name(name))
                .map(str::to_string);
            held.browser = browser_name(&shared["browser"]);
            held.paused = shared["state"] == "paused";
            held.full = shared["capture"] == "full";
            held.recording = shared["recording"] == true;
            kept.push(tab);
        }
        inner
            .tabs
            .retain(|tab| tab.extension != extension || kept.contains(&tab.tab));
        if let Some(link) = inner.links.get(extension) {
            for (tab, agent, session, message) in refused {
                let refusal = json!({
                    "t": "refused", "tab": tab, "agent": agent, "session": session, "message": message,
                });
                let _ = link.to_extension.send(Frame::Text(refusal.to_string()));
            }
        }
        drop(inner);
        changed.sort();
        changed.dedup();
        self.announce(changed);
    }

    /// Adds the console and network events an extension sends for one of
    /// its tabs.
    fn record(&self, extension: &str, message: &Value) {
        let Some(tab) = message["tab"].as_i64() else {
            return;
        };
        let mut inner = self.inner();
        let Some(held) = inner
            .tabs
            .iter_mut()
            .find(|t| t.extension == extension && t.tab == tab)
        else {
            return;
        };
        let mut logged = false;
        for entry in message["console"].as_array().into_iter().flatten() {
            held.console.push(console_entry(entry), MAX_CONSOLE);
            logged = true;
        }
        for update in message["network"].as_array().into_iter().flatten() {
            record_request(held, update);
        }
        drop(inner);
        if logged {
            self.logged.notify_waiters();
        }
    }

    /// Takes the extension's answer to a command. An answer whose bytes
    /// follow in a binary message is returned, to be completed by them.
    fn reply(&self, link: u64, message: Value) -> Option<(u64, Value)> {
        let id = message["id"].as_u64()?;
        if message["ok"] != true {
            let text =
                |key: &str, default: &str| message[key].as_str().unwrap_or(default).to_string();
            self.answer(
                link,
                id,
                Err(LinkError::Refused(
                    text("error", "browser_failed"),
                    text("message", "The browser could not do this."),
                )),
            );
            return None;
        }
        let result = message.get("result").cloned().unwrap_or(Value::Null);
        if message["binary"] == true {
            return Some((id, result));
        }
        self.answer(
            link,
            id,
            Ok(Reply {
                result,
                binary: None,
            }),
        );
        None
    }

    fn answer(&self, link: u64, id: u64, answer: Result<Reply, LinkError>) {
        let pending = {
            let mut inner = self.inner();
            match inner.pending.get(&id) {
                Some(pending) if pending.link == link => inner.pending.remove(&id),
                _ => None,
            }
        };
        if let Some(pending) = pending {
            let _ = pending.reply.send(answer);
        }
    }

    /// The tabs shared with the session, in the order they were shared.
    pub fn tabs(&self, agent: &str, session: &str) -> Vec<Value> {
        let mut inner = self.inner();
        let snapshots = current_tabs(&inner, agent, session);
        let listed: Vec<Value> = inner
            .tabs
            .iter()
            .filter(|tab| tab.is_shared_with(agent, session))
            .map(|tab| tab.to_json(inner.links.contains_key(&tab.extension), agent, session))
            .collect();
        // reading `pinrail browser tabs` brings the session up to date
        let entry = inner
            .told
            .entry((agent.to_string(), session.to_string()))
            .or_default();
        if !snapshots.is_empty() {
            entry.introduced = true;
        }
        entry.tabs = snapshots;
        listed
    }

    /// Stops sharing a tab with the session, from the app, and tells its
    /// extension. The tab's other sessions keep it; with the last one, the
    /// tab goes with what it holds.
    /// Stops sharing a tab with a session, and with `close`, closes it when
    /// the session's agent opened it.
    pub fn stop_sharing(
        &self,
        agent: &str,
        session: &str,
        id: &str,
        close: bool,
    ) -> Result<(), LinkError> {
        let mut inner = self.inner();
        let tab = inner.tab(agent, session, Some(id))?;
        tab.readers.retain(|r| !r.is(agent, session));
        let (extension, number) = (tab.extension.clone(), tab.tab);
        inner.tabs.retain(|t| !t.readers.is_empty());
        if let Some(link) = inner.links.get(&extension) {
            let mut unshare =
                json!({ "t": "unshare", "tab": number, "agent": agent, "session": session });
            if close {
                unshare["close"] = json!(true);
            }
            let _ = link.to_extension.send(Frame::Text(unshare.to_string()));
        }
        drop(inner);
        self.announce(vec![(agent.to_string(), session.to_string())]);
        Ok(())
    }

    /// Stops sharing every tab with a session that was archived or deleted,
    /// and tells the extensions. The tabs' other sessions keep them.
    pub fn forget_session(&self, agent: &str, session: &str) {
        let mut inner = self.inner();
        let mut unshared = Vec::new();
        for tab in inner.tabs.iter_mut() {
            if tab.is_shared_with(agent, session) {
                tab.readers.retain(|r| !r.is(agent, session));
                unshared.push((tab.extension.clone(), tab.tab));
            }
        }
        if unshared.is_empty() {
            return;
        }
        inner.tabs.retain(|t| !t.readers.is_empty());
        for (extension, number) in unshared {
            if let Some(link) = inner.links.get(&extension) {
                // the extension closes the tabs the session's agent opened
                let unshare = json!({
                    "t": "unshare", "tab": number, "agent": agent, "session": session, "close": true,
                });
                let _ = link.to_extension.send(Frame::Text(unshare.to_string()));
            }
        }
        drop(inner);
        self.announce(vec![(agent.to_string(), session.to_string())]);
    }

    /// The console entries of a tab that the query asks for, oldest first,
    /// with the cursor to read on from. Without a cursor, the latest
    /// entries. `what` says what the agent ran, for the extension's list of
    /// what agents did.
    pub fn console(
        &self,
        agent: &str,
        session: &str,
        tab: Option<&str>,
        query: &ConsoleQuery,
        what: Option<&str>,
    ) -> Result<Value, LinkError> {
        let mut inner = self.inner();
        let tab = inner.tab(agent, session, tab)?;
        let grep = query.grep.as_ref().map(|g| g.to_lowercase());
        let asked = |entry: &&Value| {
            (query.levels.is_empty()
                || query
                    .levels
                    .iter()
                    .any(|level| entry["level"] == level.as_str()))
                && grep.as_ref().is_none_or(|grep| {
                    entry["text"]
                        .as_str()
                        .is_some_and(|text| text.to_lowercase().contains(grep))
                })
        };
        let wanted = |entry: &&Value| asked(entry) && (query.extensions || !from_extension(entry));
        let mut listing = page(&tab.console, query.after, query.limit, wanted);
        listing["cursor"] = json!(format!("c_{}", listing["cursor"]));
        if !query.extensions {
            let after = query.after.unwrap_or(0);
            listing["from_extensions"] = json!(
                tab.console
                    .entries
                    .iter()
                    .filter(|e| e["seq"].as_u64().unwrap_or(0) > after
                        && asked(e)
                        && from_extension(e))
                    .count()
            );
        }
        listing["tab"] = tab.summary();
        let (extension, number) = (tab.extension.clone(), tab.tab);
        if let Some(what) = what {
            self.tell(
                &inner,
                &extension,
                number,
                (agent, session),
                "console",
                what,
            );
        }
        Ok(listing)
    }

    /// Waits until a console entry of the tab after the cursor contains
    /// `text`, for `timeout` at most. Answers `matched` with the entry, or
    /// not, and the cursor to wait on from.
    pub async fn wait_for_console(
        &self,
        agent: &str,
        session: &str,
        tab: Option<&str>,
        text: &str,
        after: Option<u64>,
        timeout: Duration,
    ) -> Result<Value, LinkError> {
        let deadline = tokio::time::Instant::now() + timeout;
        let mut told = false;
        loop {
            // listening before the look, so a message between the two is heard
            let logged = self.logged.notified();
            tokio::pin!(logged);
            logged.as_mut().enable();
            let last = {
                let mut inner = self.inner();
                let held = inner.tab(agent, session, tab)?;
                let found = held.console.entries.iter().find(|entry| {
                    entry["seq"].as_u64() > after
                        && entry["text"].as_str().is_some_and(|t| t.contains(text))
                });
                if let Some(found) = found {
                    return Ok(json!({
                        "matched": true,
                        "entries": [found],
                        "cursor": format!("c_{}", found["seq"]),
                        "tab": held.summary(),
                    }));
                }
                let (last, summary) = (held.console.last, held.summary());
                let (extension, number) = (held.extension.clone(), held.tab);
                if !told {
                    let what = format!("--wait-for {text}");
                    self.tell(
                        &inner,
                        &extension,
                        number,
                        (agent, session),
                        "console",
                        &what,
                    );
                    told = true;
                }
                (last, summary)
            };
            if tokio::time::timeout_at(deadline, logged).await.is_err() {
                return Ok(json!({
                    "matched": false,
                    "entries": [],
                    // what was looked at needs no second look
                    "cursor": format!("c_{}", last.0.max(after.unwrap_or(0))),
                    "tab": last.1,
                }));
            }
        }
    }

    /// The cursor after the tab's last console entry.
    pub fn console_cursor(
        &self,
        agent: &str,
        session: &str,
        tab: Option<&str>,
    ) -> Result<u64, LinkError> {
        Ok(self.inner().tab(agent, session, tab)?.console.last)
    }

    /// The cursor after the tab's last network change.
    pub fn network_cursor(
        &self,
        agent: &str,
        session: &str,
        tab: Option<&str>,
    ) -> Result<u64, LinkError> {
        Ok(self.inner().tab(agent, session, tab)?.network.last)
    }

    /// The network requests of a tab that the query asks for, without
    /// their headers, in the order they last changed. `what` lists the read
    /// among what the agent did, as the agent asked for it.
    pub fn network(
        &self,
        agent: &str,
        session: &str,
        tab: Option<&str>,
        query: &NetworkQuery,
        what: Option<&str>,
    ) -> Result<Value, LinkError> {
        let mut inner = self.inner();
        let tab = inner.tab(agent, session, tab)?;
        let method = query.method.as_ref().map(|m| m.to_uppercase());
        let wanted = |request: &&Value| {
            if request.get("marker").is_some() {
                // a navigation is shown among the requests, not among the failures
                return !query.failed && query.url.is_none() && method.is_none();
            }
            let address = request["url"].as_str();
            address.is_some()
                && (query.extensions || !extension_url(address))
                && (!query.failed || failed(request))
                && query
                    .url
                    .as_ref()
                    .is_none_or(|part| address.is_some_and(|a| a.contains(part.as_str())))
                && method
                    .as_ref()
                    .is_none_or(|m| request["method"] == m.as_str())
        };
        let mut listing = page(&tab.network, query.after, query.limit, wanted);
        listing["cursor"] = json!(format!("n_{}", listing["cursor"]));
        if !query.extensions {
            let after = query.after.unwrap_or(0);
            listing["from_extensions"] = json!(
                tab.network
                    .entries
                    .iter()
                    .filter(|r| r["seq"].as_u64().unwrap_or(0) > after
                        && extension_url(r["url"].as_str()))
                    .count()
            );
        }
        listing["tab"] = tab.summary();
        let requests = listing["entries"].take();
        listing["requests"] = requests
            .as_array()
            .map(|all| all.iter().map(without_details).collect())
            .unwrap_or_default();
        listing
            .as_object_mut()
            .expect("an object")
            .remove("entries");
        let (extension, number) = (tab.extension.clone(), tab.tab);
        if let Some(what) = what {
            self.tell(
                &inner,
                &extension,
                number,
                (agent, session),
                "network",
                what,
            );
        }
        Ok(listing)
    }

    /// One request of a tab in full, with its headers as the extension
    /// sent them, and the values of cookie and authorization headers hidden
    /// when the session hides them.
    pub fn request(
        &self,
        agent: &str,
        session: &str,
        tab: Option<&str>,
        id: &str,
    ) -> Result<Value, LinkError> {
        let mut inner = self.inner();
        let tab = inner.tab(agent, session, tab)?;
        let found = tab
            .network
            .entries
            .iter()
            .find(|request| request["id"] == id)
            .cloned()
            .ok_or_else(|| Error::NotFound(format!("request {id}")))?;
        let mut found = found;
        if tab.reader(agent, session).is_some_and(|r| r.redact) {
            for headers in ["request_headers", "response_headers"] {
                redact_headers(&mut found[headers]);
            }
        }
        found["tab"] = tab.summary();
        let (extension, number) = (tab.extension.clone(), tab.tab);
        self.tell(&inner, &extension, number, (agent, session), "request", id);
        Ok(found)
    }

    /// The frames of one of a tab's WebSockets after the cursor `after`, at
    /// most `limit`, with the socket as a listing gives it, the cursor to
    /// read on from as `f_<n>`, and the tab's `capture`: only full capture
    /// keeps frames.
    #[allow(clippy::too_many_arguments)]
    pub fn frames(
        &self,
        agent: &str,
        session: &str,
        tab: Option<&str>,
        id: &str,
        after: Option<u64>,
        limit: usize,
        what: &str,
    ) -> Result<Value, LinkError> {
        let mut inner = self.inner();
        let tab = inner.tab(agent, session, tab)?;
        let socket = tab
            .network
            .entries
            .iter()
            .find(|request| request["id"] == id)
            .ok_or_else(|| Error::NotFound(format!("request {id}")))?;
        if socket["type"] != "websocket" {
            return Err(Error::invalid("/request", format!("{id} is not a WebSocket")).into());
        }
        let empty = Ring::default();
        let ring = socket["key"]
            .as_str()
            .and_then(|key| tab.frames.get(key))
            .unwrap_or(&empty);
        let mut listing = page(ring, after, limit, |_| true);
        listing["cursor"] = json!(format!("f_{}", listing["cursor"]));
        let frames = listing["entries"].take();
        listing["frames"] = frames;
        listing
            .as_object_mut()
            .expect("an object")
            .remove("entries");
        listing["request"] = without_details(socket);
        listing["capture"] = json!(if tab.full { "full" } else { "light" });
        listing["tab"] = tab.summary();
        let (extension, number) = (tab.extension.clone(), tab.tab);
        self.tell(&inner, &extension, number, (agent, session), "frames", what);
        Ok(listing)
    }

    /// Sends a command to the extension that shares the tab and waits for
    /// its answer, for `timeout` at most. `params` are the command's own.
    pub async fn command(
        &self,
        (agent, session): (&str, &str),
        tab: Option<&str>,
        command: &str,
        params: Value,
        title: Option<&str>,
        timeout: Duration,
    ) -> Result<Reply, LinkError> {
        let (extension, number) = {
            let mut inner = self.inner();
            let held = inner.tab(agent, session, tab)?;
            // an agent closes the tabs it opened wherever they went; the
            // extension refuses a tab that is the person's
            if held.paused && command != "close" {
                return Err(LinkError::Paused);
            }
            if matches!(
                command,
                "navigate"
                    | "eval"
                    | "click"
                    | "hover"
                    | "type"
                    | "press"
                    | "select"
                    | "upload"
                    | "drag"
                    | "dialog"
                    | "throttle"
            ) && !held.allows_actions(agent, session)
            {
                let (extension, number) = (held.extension.clone(), held.tab);
                // the person's list shows what the agent was refused
                if let Some(link) = inner.links.get(&extension) {
                    let mut params = params;
                    // the list shows an upload's names, not its content
                    if let Some(params) = params.as_object_mut() {
                        params.remove("contents");
                    }
                    let refused = json!({
                        "t": "activity", "tab": number, "agent": agent, "session": session,
                        "command": command, "params": params, "title": title,
                        "error": "Refused: actions are not allowed on this tab",
                        "refused": true,
                    });
                    let _ = link.to_extension.send(Frame::Text(refused.to_string()));
                }
                return Err(LinkError::ActionsNotAllowed);
            }
            (held.extension.clone(), held.tab)
        };
        self.send_command(
            &extension,
            json!(number),
            (agent, session),
            Asked {
                command,
                params,
                title,
            },
            timeout,
        )
        .await
    }

    /// Opens a tab of the session's own at `url`, in the browser that shares
    /// a tab with the session, or else in the one whose side panel is open,
    /// or else in any connected one. The extension shares the new tab with
    /// the session, and answers its id. `name` is the session's, for the
    /// tab group the extension puts its tabs in.
    pub async fn open_tab(
        &self,
        agent: &str,
        session: &str,
        name: &str,
        url: &str,
        timeout: Duration,
    ) -> Result<Reply, LinkError> {
        let extension = {
            let inner = self.inner();
            let sharing = inner
                .tabs
                .iter()
                .rev()
                .filter(|tab| tab.is_shared_with(agent, session))
                .map(|tab| &tab.extension)
                .find(|extension| inner.links.contains_key(*extension));
            let beside = inner
                .active_tabs
                .keys()
                .find(|extension| inner.links.contains_key(*extension));
            let mut any: Vec<&String> = inner.links.keys().collect();
            any.sort();
            let Some(extension) = sharing.or(beside).or(any.first().copied()) else {
                return Err(LinkError::NoBrowser);
            };
            extension.clone()
        };
        let params = json!({ "url": url, "name": name });
        self.send_command(
            &extension,
            Value::Null,
            (agent, session),
            Asked {
                command: "open",
                params,
                title: None,
            },
            timeout,
        )
        .await
    }

    /// Sends a command to the extension, for its tab `tab` or for none, and
    /// waits for its answer.
    async fn send_command(
        &self,
        extension: &str,
        tab: Value,
        (agent, session): (&str, &str),
        Asked {
            command,
            params,
            title,
        }: Asked<'_>,
        timeout: Duration,
    ) -> Result<Reply, LinkError> {
        let (id, answered) = {
            let mut inner = self.inner();
            inner.next_command += 1;
            let id = inner.next_command;
            let Some(link) = inner.links.get(extension) else {
                return Err(LinkError::Offline);
            };
            let mut sent = json!({
                "t": "command", "id": id, "tab": tab, "agent": agent, "session": session,
                "command": command, "params": params,
            });
            if let Some(title) = title {
                sent["title"] = json!(title);
            }
            if link
                .to_extension
                .send(Frame::Text(sent.to_string()))
                .is_err()
            {
                return Err(LinkError::Offline);
            }
            let (reply, answered) = oneshot::channel();
            let link = link.id;
            inner.pending.insert(id, Pending { link, reply });
            (id, answered)
        };
        match tokio::time::timeout(timeout, answered).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Err(LinkError::Offline),
            Err(_) => {
                self.inner().pending.remove(&id);
                Err(LinkError::Timeout)
            }
        }
    }

    /// Tells the tab's extension what the agent of a session read from the
    /// core, for the list the person sees in that session's panel.
    fn tell(
        &self,
        inner: &Inner,
        extension: &str,
        tab: i64,
        (agent, session): (&str, &str),
        command: &str,
        detail: &str,
    ) {
        if let Some(link) = inner.links.get(extension) {
            let activity = json!({
                "t": "activity", "tab": tab, "agent": agent, "session": session,
                "command": command, "detail": detail,
            });
            let _ = link.to_extension.send(Frame::Text(activity.to_string()));
        }
    }

    /// Announces that the tabs shared with these sessions changed.
    fn announce(&self, sessions: Vec<(String, String)>) {
        for (agent, id) in sessions {
            let attrs = json!({ "agent": agent, "id": id });
            match self
                .db
                .append_event(None, events::BROWSER_TABS_CHANGED, None, &attrs)
            {
                Ok(event) => {
                    self.bus
                        .publish(Notice::new(event, events::BROWSER_TABS_CHANGED, &attrs));
                }
                Err(error) => {
                    tracing::warn!("a browser_tabs_changed event was not recorded: {error}")
                }
            }
        }
    }
}

/// Sends one message to the extension, unless it takes too long.
async fn send<W: Sink<Frame> + Unpin>(to: &mut W, frame: Frame) -> Result<(), ()> {
    match tokio::time::timeout(SEND_WITHIN, to.send(frame)).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(()),
    }
}

/// Answers the commands that wait on a link that ended.
fn fail_pending(inner: &mut Inner, link: u64) {
    let waiting: Vec<u64> = inner
        .pending
        .iter()
        .filter(|(_, pending)| pending.link == link)
        .map(|(id, _)| *id)
        .collect();
    for id in waiting {
        if let Some(pending) = inner.pending.remove(&id) {
            let _ = pending.reply.send(Err(LinkError::Offline));
        }
    }
}

/// The sessions an extension shares tabs with.
fn sessions_of(inner: &Inner, extension: &str) -> Vec<(String, String)> {
    let mut sessions: Vec<(String, String)> = inner
        .tabs
        .iter()
        .filter(|tab| tab.extension == extension)
        .flat_map(|tab| &tab.readers)
        .map(|reader| (reader.agent.clone(), reader.session.clone()))
        .collect();
    sessions.sort();
    sessions.dedup();
    sessions
}

fn current_tabs(inner: &Inner, agent: &str, session: &str) -> Vec<ToldTab> {
    inner
        .tabs
        .iter()
        .filter(|tab| tab.is_shared_with(agent, session))
        .map(|tab| tab.snapshot(agent, session))
        .collect()
}

fn tab_label(tab: &ToldTab) -> String {
    if tab.title.trim().is_empty() {
        tab.url.clone()
    } else {
        format!("\"{}\" ({})", tab.title, tab.url)
    }
}

fn tab_desc(tab: &ToldTab) -> String {
    let access = if tab.actions {
        "actions allowed"
    } else {
        "read only"
    };
    let capture = match (tab.full, tab.recording) {
        (true, false) => "full capture",
        (false, false) => "light capture",
        (true, true) => {
            "full capture, recorded: `pinrail browser replay` prints what the person did"
        }
        (false, true) => {
            "light capture, recorded: `pinrail browser replay` prints what the person did"
        }
    };
    let browser = match &tab.browser {
        Some(name) => format!(", in {name}"),
        None => String::new(),
    };
    if tab.title.trim().is_empty() {
        format!("{} ({access}, {capture}{browser})", tab.url)
    } else {
        format!(
            "\"{}\" ({}; {access}, {capture}{browser})",
            tab.title, tab.url
        )
    }
}

/// The note that tells a session about the tab shared with it as it
/// starts, and what the session then knows.
pub fn introduce(tab: &ToldTab) -> (String, ToldBrowser) {
    let tab = ToldTab {
        paused: false,
        ..tab.clone()
    };
    compose_browser_note(
        std::slice::from_ref(&tab),
        &ToldBrowser::default(),
        Some(tab.tab),
        false,
    )
    .expect("a new tab always has a note")
}

/// The commands an agent may run on the tabs it hears of. Firefox gives the
/// extension no way to attach files or to answer a page's dialog.
fn command_hint(actions: bool, firefox: bool) -> &'static str {
    if actions && firefox {
        "Read or drive it with `pinrail browser`: tabs, console, network, storage, dom, styles, source, screenshot, wait, reload, navigate, click, type, press, select, drag, eval."
    } else if actions {
        "Read or drive it with `pinrail browser`: tabs, console, network, storage, dom, styles, source, screenshot, wait, reload, navigate, click, type, press, select, upload, drag, dialog, eval."
    } else {
        "Read it with `pinrail browser`: tabs, console, network, storage, dom, styles, source, screenshot, wait, reload."
    }
}

/// Builds the browser context note from `current` shared tabs compared against
/// what the session was `previous`ly told. When `focus_tab` matches a shared
/// tab and `!delta_only`, names it as the tab the prompt or message came from.
fn compose_browser_note(
    current: &[ToldTab],
    previous: &ToldBrowser,
    focus_tab: Option<i64>,
    delta_only: bool,
) -> Option<(String, ToldBrowser)> {
    let mut lines = Vec::new();
    let mut announced_active = false;
    // what the agent was told of a tab still holds: the same address and
    // options; a title that changed says nothing new
    let unchanged = |tab: &ToldTab| {
        previous.tabs.iter().any(|prev| {
            prev.tab == tab.tab
                && prev.url == tab.url
                && prev.actions == tab.actions
                && prev.full == tab.full
                && prev.recording == tab.recording
                && !prev.paused
        })
    };

    let focused = (!delta_only)
        .then_some(focus_tab)
        .flatten()
        .and_then(|id| current.iter().find(|t| t.tab == id && !t.paused));

    // a message from the tab the agent last heard of, as it was then, says nothing
    if let Some(tab) = focused.filter(|tab| previous.focus != Some(tab.tab) || !unchanged(tab)) {
        if current.len() > 1 {
            lines.push(format!(
                "Sent from the shared tab {} {}. Pass `--tab {}` to `pinrail browser` ({} tabs are shared; run `pinrail browser tabs` to list them).",
                tab.tab,
                tab_desc(tab),
                tab.tab,
                current.len()
            ));
        } else {
            lines.push(format!("Sent from the shared tab {}.", tab_desc(tab)));
        }
        if !previous.introduced {
            lines.push(command_hint(tab.actions, tab.in_firefox()).to_string());
        }
        announced_active = true;
    }
    let mut added_actions = false;
    let mut added_firefox = true;
    let mut added_any = false;
    for tab in current
        .iter()
        .filter(|t| !t.paused && Some(t.tab) != focused.map(|f| f.tab))
    {
        if unchanged(tab) {
            continue;
        }
        if current.len() > 1 {
            lines.push(format!(
                "Shared tab {} {}. Pass `--tab {}` to `pinrail browser`.",
                tab.tab,
                tab_desc(tab),
                tab.tab
            ));
        } else {
            lines.push(format!("Shared tab {}.", tab_desc(tab)));
        }
        added_any = true;
        added_actions |= tab.actions;
        added_firefox &= tab.in_firefox();
    }
    if added_any {
        if !previous.introduced && !announced_active {
            lines.push(command_hint(added_actions, added_firefox).to_string());
        }
        announced_active = true;
    }

    for tab in current.iter().filter(|t| t.paused) {
        let already_paused = previous
            .tabs
            .iter()
            .any(|prev| prev.tab == tab.tab && prev.paused && prev.url == tab.url);
        if !already_paused {
            lines.push(format!(
                "The shared tab moved to {}, and capture is paused until the person confirms sharing that site.",
                tab.url
            ));
        }
    }

    let stopped: Vec<&ToldTab> = previous
        .tabs
        .iter()
        .filter(|prev| !current.iter().any(|t| t.tab == prev.tab))
        .collect();
    if !stopped.is_empty() {
        for tab in &stopped {
            lines.push(format!(
                "The tab {} is no longer shared with you.",
                tab_label(tab)
            ));
        }
        if current.is_empty() {
            lines.push("No tabs are shared with this session now.".to_string());
        } else if focused.is_none() {
            let remaining: Vec<String> = current
                .iter()
                .filter(|t| !t.paused && unchanged(t))
                .map(tab_label)
                .collect();
            if !remaining.is_empty() {
                lines.push(format!("Still shared: {}.", remaining.join(", ")));
            }
        }
    }

    if lines.is_empty() {
        return None;
    }
    Some((
        lines.join("\n"),
        ToldBrowser {
            tabs: current.to_vec(),
            introduced: previous.introduced || announced_active,
            focus: focused.map(|tab| tab.tab).or(previous.focus),
        },
    ))
}

/// One page of a ring: the entries after the cursor that `wanted` keeps,
/// `limit` at most from the cursor on, or the latest `limit` without a
/// cursor. With `cursor`, the number to read on from, `more`, whether
/// entries after the page were left out, `earlier`, how many before it
/// were, and `dropped`, how many the ring no longer holds.
fn page(ring: &Ring, after: Option<u64>, limit: usize, wanted: impl Fn(&&Value) -> bool) -> Value {
    let limit = if limit == 0 {
        DEFAULT_LIMIT
    } else {
        limit.min(MAX_LIMIT)
    };
    let mut found: Vec<&Value> = ring
        .entries
        .iter()
        .filter(|entry| entry["seq"].as_u64() > after)
        .filter(&wanted)
        .collect();
    // a request that changed moved behind the ones that did not
    found.sort_by_key(|entry| entry["seq"].as_u64());
    let (mut more, mut earlier) = (false, 0);
    if found.len() > limit {
        if after.is_some() {
            found.truncate(limit);
            more = true;
        } else {
            earlier = found.len() - limit;
            found.drain(..earlier);
        }
    }
    let cursor = match found.last() {
        Some(last) if more => last["seq"].as_u64().unwrap_or(ring.last),
        _ => ring.last,
    };
    // with a cursor, only what was dropped since it was given
    let oldest = ring.last - ring.entries.len() as u64;
    let dropped = match after {
        Some(after) => oldest.saturating_sub(after).min(ring.dropped),
        None => ring.dropped,
    };
    json!({
        "entries": found,
        "cursor": cursor,
        "more": more,
        "earlier": earlier,
        "dropped": dropped,
    })
}

/// Cuts `text` to `most` bytes, at a character.
fn cut(text: &str, most: usize) -> (&str, bool) {
    if text.len() <= most {
        return (text, false);
    }
    let mut end = most;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    (&text[..end], true)
}

/// A console entry as the core keeps it: what the extension sent, within
/// the limits.
fn console_entry(sent: &Value) -> Value {
    let (text, was_cut) = cut(sent["text"].as_str().unwrap_or(""), MAX_MESSAGE);
    let mut entry = Map::new();
    // a kind or a level the core does not know counts as the plainest
    let kind = sent["kind"]
        .as_str()
        .filter(|kind| matches!(*kind, "exception" | "browser" | "navigation" | "load"))
        .unwrap_or("console");
    let level = sent["level"]
        .as_str()
        .filter(|level| matches!(*level, "error" | "warn" | "info" | "debug"))
        .unwrap_or("log");
    entry.insert("kind".into(), json!(kind));
    entry.insert("level".into(), json!(level));
    entry.insert("text".into(), json!(text));
    if was_cut {
        entry.insert("cut".into(), json!(true));
    }
    entry.insert("at".into(), sent["at"].clone());
    if let Some(url) = sent["url"].as_str().filter(|url| !url.is_empty()) {
        entry.insert("url".into(), json!(cut(url, MAX_URL).0));
        for key in ["line", "column"] {
            if let Some(number) = sent[key].as_u64() {
                entry.insert(key.into(), json!(number));
            }
        }
    }
    if let Some(stack) = sent["stack"].as_array().filter(|stack| !stack.is_empty()) {
        let frames: Vec<&Value> = stack.iter().take(MAX_STACK).collect();
        entry.insert("stack".into(), json!(frames));
    }
    Value::Object(entry)
}

/// Whether a request failed or was answered with an error.
fn failed(request: &Value) -> bool {
    request.get("failed").is_some() || request["status"].as_u64().is_some_and(|s| s >= 400)
}

/// Hides the values of cookie and authorization headers.
fn redact_headers(headers: &mut Value) {
    for (name, value) in headers.as_object_mut().into_iter().flatten() {
        if SECRET_HEADERS.contains(&name.to_lowercase().as_str()) {
            *value = json!(REDACTED);
        }
    }
}

/// A request as a listing gives it: without its headers.
fn without_details(request: &Value) -> Value {
    let mut request = request.clone();
    if let Some(fields) = request.as_object_mut() {
        fields.remove("request_headers");
        fields.remove("response_headers");
    }
    request
}

/// Adds what the extension says of a request to the one the tab holds, or
/// starts it. A request that changed counts as new for a cursor.
fn record_request(tab: &mut Tab, update: &Value) {
    let Some(sent) = update.as_object() else {
        return;
    };
    let Some(key) = update["key"].as_str() else {
        // a navigation or a load, among the requests
        if update.get("marker").is_some() {
            tab.network.push(update.clone(), MAX_NETWORK);
        }
        return;
    };
    let at = tab
        .network
        .entries
        .iter()
        .rposition(|request| request["key"] == key);
    if let Some(frame) = sent.get("frame") {
        tab.frames
            .entry(key.to_string())
            .or_default()
            .push(socket_frame(frame), MAX_FRAMES);
    }
    let Some(at) = at else {
        tab.next_request += 1;
        let mut request = json!({ "id": format!("r_{}", tab.next_request), "key": key });
        merge(&mut request, sent);
        let full = tab.network.entries.len() >= MAX_NETWORK;
        tab.network.push(request, MAX_NETWORK);
        // the frames of a socket the tab no longer holds go with it
        if full && !tab.frames.is_empty() {
            let held: HashSet<&str> = tab
                .network
                .entries
                .iter()
                .filter_map(|request| request["key"].as_str())
                .collect();
            tab.frames.retain(|key, _| held.contains(key.as_str()));
        }
        return;
    };
    tab.network.last += 1;
    let request = &mut tab.network.entries[at];
    request["seq"] = json!(tab.network.last);
    merge(request, sent);
}

/// A WebSocket frame as the core keeps it: what the extension sent, with
/// its text within the limit.
fn socket_frame(sent: &Value) -> Value {
    let mut frame = json!({
        "direction": sent["direction"],
        "at": sent["at"],
        "opcode": sent["opcode"],
    });
    if let Some(text) = sent["text"].as_str() {
        let (kept, cut_short) = cut(text, MAX_FRAME_TEXT);
        frame["text"] = json!(kept);
        let length = sent["length"].as_u64().unwrap_or(text.len() as u64);
        if cut_short || length > kept.len() as u64 {
            frame["cut"] = json!(true);
            frame["length"] = json!(length);
        }
    } else if let Some(bytes) = sent["bytes"].as_u64() {
        frame["bytes"] = json!(bytes);
    }
    frame
}

/// Merges an update into a request. `redirect` is added to the request's
/// `redirects`, `count` adds to the named counters, and `ended` gives the
/// request its `duration_ms` from when it started.
fn merge(request: &mut Value, update: &Map<String, Value>) {
    for (key, value) in update {
        match key.as_str() {
            "key" | "id" | "seq" | "frame" => {}
            "redirect" => {
                let redirects = &mut request["redirects"];
                if !redirects.is_array() {
                    *redirects = json!([]);
                }
                if let Some(list) = redirects.as_array_mut() {
                    list.push(value.clone());
                }
            }
            "count" => {
                for (name, by) in value.as_object().into_iter().flatten() {
                    let now = request[name].as_u64().unwrap_or(0) + by.as_u64().unwrap_or(0);
                    request[name] = json!(now);
                }
            }
            "url" => request["url"] = json!(cut(value.as_str().unwrap_or(""), MAX_URL).0),
            _ => request[key] = value.clone(),
        }
    }
    if let (Some(started), Some(ended)) = (request["started"].as_f64(), request["ended"].as_f64()) {
        request["duration_ms"] = json!(((ended - started) * 1000.0).round().max(0.0) as u64);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link() -> (tempfile::TempDir, Arc<BrowserLink>) {
        let dir = tempfile::tempdir().unwrap();
        let db = Arc::new(Db::open(&dir.path().join("pinrail.db")).unwrap());
        db.resolve_session("claude-code", "abc", Utc::now())
            .unwrap();
        (dir, Arc::new(BrowserLink::new(db, Bus::new())))
    }

    /// The link's two ends as a test holds them: what it sends the core,
    /// and what the core sends it.
    struct Ends {
        to_core: mpsc::UnboundedSender<Frame>,
        from_core: mpsc::UnboundedReceiver<Frame>,
        served: tokio::task::JoinHandle<()>,
    }

    fn open(link: &Arc<BrowserLink>, extension: &'static str) -> Ends {
        let (to_core, incoming) = mpsc::unbounded_channel();
        let (outgoing, from_core) = mpsc::unbounded_channel::<Frame>();
        let from = tokio_stream::wrappers::UnboundedReceiverStream::new(incoming);
        let to = Box::pin(futures_util::sink::unfold(
            outgoing,
            |outgoing, frame: Frame| async move {
                outgoing.send(frame).map_err(|_| ())?;
                Ok::<_, ()>(outgoing)
            },
        ));
        let link = link.clone();
        let served = tokio::spawn(async move { link.serve(extension, from, to).await });
        Ends {
            to_core,
            from_core,
            served,
        }
    }

    impl Ends {
        fn say(&self, message: Value) {
            self.to_core.send(Frame::Text(message.to_string())).unwrap();
        }

        async fn hear(&mut self) -> Value {
            match self.from_core.recv().await {
                Some(Frame::Text(text)) => serde_json::from_str(&text).unwrap(),
                other => panic!("{other:?}"),
            }
        }
    }

    fn session(link: &BrowserLink) -> String {
        link.db.find_session("claude-code", "abc").unwrap().unwrap()
    }

    #[tokio::test(start_paused = true)]
    async fn a_link_that_pings_stays_open_for_minutes_and_a_silent_one_is_closed() {
        let (_dir, link) = link();
        let mut ends = open(&link, "bx_1");
        assert_eq!(ends.hear().await["t"], "hello");
        let id = session(&link);
        ends.say(json!({ "t": "hello", "v": VERSION, "tabs": [
            { "tab": 7, "sessions": [{ "agent": "claude-code", "session": id }], "url": "http://localhost:5173/" },
        ] }));
        // five minutes with nothing but a ping every 20 seconds
        for _ in 0..15 {
            tokio::time::sleep(Duration::from_secs(20)).await;
            ends.say(json!({ "t": "ping" }));
            assert_eq!(ends.hear().await["t"], "pong");
        }
        assert!(link.is_connected("bx_1"));
        // a command still reaches the extension, and its answer the caller
        let asked = tokio::spawn({
            let (link, id) = (link.clone(), id.clone());
            async move {
                link.command(
                    ("claude-code", &id),
                    None,
                    "dom",
                    json!({}),
                    None,
                    Duration::from_secs(10),
                )
                .await
            }
        });
        let command = ends.hear().await;
        assert_eq!(command["command"], "dom");
        ends.say(json!({ "t": "reply", "id": command["id"], "ok": true, "result": { "n": 1 } }));
        assert_eq!(asked.await.unwrap().unwrap().result["n"], 1);

        // without pings, the core closes the link after a minute
        tokio::time::sleep(Duration::from_secs(61)).await;
        assert_eq!(
            ends.from_core.recv().await,
            Some(Frame::Close(close::SILENT, "nothing heard for a minute"))
        );
        ends.served.await.unwrap();
        assert!(!link.is_connected("bx_1"));
        // the tab and what it holds stay for the agent to read
        assert_eq!(link.tabs("claude-code", &id).len(), 1);
    }

    #[tokio::test]
    async fn a_tab_keeps_the_latest_entries_and_counts_the_dropped() {
        let (_dir, link) = link();
        let mut ends = open(&link, "bx_1");
        ends.hear().await;
        let id = session(&link);
        ends.say(json!({ "t": "hello", "v": VERSION, "tabs": [
            { "tab": 7, "sessions": [{ "agent": "claude-code", "session": id }], "url": "http://localhost:5173/" },
        ] }));
        let console: Vec<Value> = (1..=MAX_CONSOLE + 5)
            .map(|n| json!({ "level": "log", "text": format!("message {n}") }))
            .collect();
        let network: Vec<Value> = (1..=MAX_NETWORK + 3)
            .map(|n| json!({ "key": n.to_string(), "url": format!("http://localhost/{n}"), "method": "GET" }))
            .collect();
        ends.say(json!({ "t": "events", "tab": 7, "console": console, "network": network }));
        // answered in order, so the events are in once the pong is back
        ends.say(json!({ "t": "ping" }));
        assert_eq!(ends.hear().await["t"], "pong");

        let query = ConsoleQuery::default();
        let listed = link
            .console("claude-code", &id, None, &query, None)
            .unwrap();
        assert_eq!(listed["dropped"], 5);
        assert_eq!(listed["entries"].as_array().unwrap().len(), DEFAULT_LIMIT);
        assert_eq!(listed["earlier"], MAX_CONSOLE - DEFAULT_LIMIT);
        let last = &listed["entries"][DEFAULT_LIMIT - 1];
        assert_eq!(last["text"], format!("message {}", MAX_CONSOLE + 5));
        assert_eq!(listed["cursor"], format!("c_{}", MAX_CONSOLE + 5));
        // a cursor from before the drop says what it missed
        let query = ConsoleQuery {
            after: Some(2),
            ..Default::default()
        };
        let listed = link
            .console("claude-code", &id, None, &query, None)
            .unwrap();
        assert_eq!(listed["dropped"], 3);
        assert_eq!(listed["entries"][0]["text"], "message 6");
        assert_eq!(listed["more"], true);

        let listed = link
            .network("claude-code", &id, None, &NetworkQuery::default(), None)
            .unwrap();
        assert_eq!(listed["dropped"], 3);
        assert_eq!(
            link.tabs("claude-code", &id)[0]["network"]["entries"],
            MAX_NETWORK
        );
    }

    #[tokio::test]
    async fn a_websocket_keeps_its_last_frames_with_their_text_cut_at_the_limit() {
        let (_dir, link) = link();
        let mut ends = open(&link, "bx_1");
        ends.hear().await;
        let id = session(&link);
        ends.say(json!({ "t": "hello", "v": VERSION, "tabs": [
            { "tab": 7, "sessions": [{ "agent": "claude-code", "session": id }], "url": "http://localhost:5173/" },
        ] }));
        let mut network = vec![
            json!({ "key": "s", "url": "ws://localhost:5173/live", "method": "GET", "type": "websocket" }),
            json!({ "key": "f", "url": "http://localhost:5173/app.js", "method": "GET", "type": "script" }),
        ];
        for n in 1..=MAX_FRAMES + 2 {
            let text = if n == MAX_FRAMES + 2 {
                "x".repeat(MAX_FRAME_TEXT + 1)
            } else {
                format!("{{\"n\":{n}}}")
            };
            network.push(json!({ "key": "s", "count": { "frames_received": 1 },
                "frame": { "direction": "received", "at": n, "opcode": 1, "text": text, "length": text.len() } }));
        }
        ends.say(json!({ "t": "events", "tab": 7, "network": network }));
        ends.say(json!({ "t": "ping" }));
        assert_eq!(ends.hear().await["t"], "pong");

        let listed = link
            .frames("claude-code", &id, None, "r_1", None, MAX_LIMIT, "")
            .unwrap();
        assert_eq!(listed["request"]["frames_received"], MAX_FRAMES + 2);
        assert_eq!(listed["dropped"], 2);
        let frames = listed["frames"].as_array().unwrap();
        assert_eq!(frames.len(), MAX_FRAMES);
        assert_eq!(frames[0]["text"], "{\"n\":3}");
        let last = &frames[MAX_FRAMES - 1];
        assert_eq!(last["text"].as_str().unwrap().len(), MAX_FRAME_TEXT);
        assert_eq!(last["cut"], true);
        assert_eq!(last["length"], MAX_FRAME_TEXT + 1);
        assert_eq!(listed["cursor"], format!("f_{}", MAX_FRAMES + 2));
        // a cursor reads on from a frame
        let after = Some(MAX_FRAMES as u64);
        let listed = link
            .frames("claude-code", &id, None, "r_1", after, 0, "")
            .unwrap();
        assert_eq!(listed["frames"].as_array().unwrap().len(), 2);
        // a request that is not a socket has no frames
        let refused = link.frames("claude-code", &id, None, "r_2", None, 0, "");
        assert!(refused.is_err());
    }

    #[test]
    fn a_console_message_is_cut_at_the_limit_and_its_stack_at_twenty_frames() {
        let frames: Vec<Value> = (0..30)
            .map(|n| json!({ "function": format!("f{n}") }))
            .collect();
        let entry = console_entry(&json!({
            "level": "error", "text": "é".repeat(MAX_MESSAGE), "stack": frames,
        }));
        assert_eq!(entry["text"].as_str().unwrap().len(), MAX_MESSAGE);
        assert_eq!(entry["cut"], true);
        assert_eq!(entry["stack"].as_array().unwrap().len(), MAX_STACK);
    }
}
