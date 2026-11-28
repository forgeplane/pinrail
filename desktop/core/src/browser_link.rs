//! The browser link: the connection a paired extension keeps open to the
//! core while it shares tabs, and the tabs shared with each session.
//!
//! The extension opens the link with a ticket, since a browser cannot set
//! `Authorization` on a WebSocket. Messages are JSON with a `t` field. Each
//! side first says `hello` with the protocol version `v`. The extension
//! then sends:
//!
//! - `tabs`, the whole list of the tabs it shares, whenever it changes;
//! - `reply`, its answer to a command, followed by a binary message when
//!   `binary` is true, as for a screenshot;
//! - `ping` every 20 seconds, which the core answers with `pong`.
//!
//! The core sends `command` with an `id`, `refused` for a tab it does not
//! take, and `unshare` when the person stops sharing a tab in the app.
//!
//! The tabs are kept in memory. They stay while the link is down, and go
//! when their extension is removed and when the core quits.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use futures_util::{Sink, SinkExt, Stream, StreamExt};
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};

use crate::db::Db;
use crate::error::Error;
use crate::events::{self, Bus, Notice};
use crate::reviews::iso;

/// The link protocol's version. The core also takes the one before it,
/// since a released extension can be older than the app.
pub const VERSION: u64 = 1;
/// The oldest version the core takes.
pub const OLDEST_VERSION: u64 = 1;
/// How many tabs can be shared with one session.
pub const MAX_TABS: usize = 4;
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

/// Why a read or a command was not answered.
#[derive(Debug)]
pub enum LinkError {
    /// The extension that shares the tab is not connected.
    Offline,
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

/// A tab an extension shares with a session.
#[derive(Debug)]
struct Tab {
    extension: String,
    /// The browser's own id of the tab.
    tab: i64,
    agent: String,
    /// The session, by Pinrail's id.
    session: String,
    url: String,
    title: String,
    /// The tab moved to another site, and waits for the person.
    paused: bool,
    /// Whether the agent may change the page.
    actions: bool,
    shared_at: DateTime<Utc>,
}

impl Tab {
    fn id(&self) -> String {
        self.tab.to_string()
    }

    fn to_json(&self, connected: bool) -> Value {
        json!({
            "id": self.id(),
            "url": self.url,
            "title": self.title,
            "state": if self.paused { "paused" } else { "shared" },
            "actions": self.actions,
            "connected": connected,
            "shared_at": iso(self.shared_at),
        })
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
    tabs: Vec<Tab>,
    pending: HashMap<u64, Pending>,
    next_command: u64,
    next_link: u64,
}

impl Inner {
    /// The session's tab with this id, or the one shared last.
    fn tab(&mut self, agent: &str, session: &str, id: Option<&str>) -> Result<&mut Tab, LinkError> {
        let mut shared = self
            .tabs
            .iter_mut()
            .filter(|tab| tab.agent == agent && tab.session == session)
            .peekable();
        if shared.peek().is_none() {
            return Err(LinkError::NoSharedTab);
        }
        match id {
            Some(id) => shared
                .find(|tab| tab.id() == id)
                .ok_or_else(|| LinkError::UnknownTab(id.to_string())),
            None => Ok(shared.last().expect("the session shares a tab")),
        }
    }
}

/// The links of the paired extensions and the tabs they share.
#[derive(Debug)]
pub struct BrowserLink {
    db: Arc<Db>,
    bus: Bus,
    inner: Mutex<Inner>,
}

impl BrowserLink {
    pub(crate) fn new(db: Arc<Db>, bus: Bus) -> Self {
        BrowserLink {
            db,
            bus,
            inner: Mutex::default(),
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
                                let pong = Frame::Text(json!({ "t": "pong" }).to_string());
                                if send(&mut to, pong).await.is_err() {
                                    break None;
                                }
                            }
                            Some("tabs") => self.set_tabs(extension, &message["tabs"]),
                            Some("reply") => awaited = self.reply(link, message),
                            _ => {}
                        }
                    }
                }
            }
        };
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

    /// Forgets an extension the person removed: its link is closed, and its
    /// tabs go with what they hold.
    pub fn forget_extension(&self, extension: &str) {
        let mut inner = self.inner();
        let sessions = sessions_of(&inner, extension);
        inner.tabs.retain(|tab| tab.extension != extension);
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
    /// that stays keeps it. A tab is refused when its session is unknown
    /// or already has four.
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
            let text = |key: &str, most: usize| -> String {
                shared[key]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(most)
                    .collect()
            };
            let (agent, session) = (text("agent", 200), text("session", 200));
            let at = inner
                .tabs
                .iter()
                .position(|t| t.extension == extension && t.tab == tab);
            // a tab moved to another session starts again, empty
            let at = match at {
                Some(at) if inner.tabs[at].agent != agent || inner.tabs[at].session != session => {
                    inner.tabs.remove(at);
                    None
                }
                at => at,
            };
            let at = match at {
                Some(at) => at,
                None => {
                    let known = self.db.has_session(&agent, &session).unwrap_or(false);
                    let held = inner
                        .tabs
                        .iter()
                        .filter(|t| t.agent == agent && t.session == session)
                        .count();
                    if !known {
                        refused.push((tab, "Pinrail does not know this session.".to_string()));
                        continue;
                    }
                    if held >= MAX_TABS {
                        refused.push((
                            tab,
                            format!("{MAX_TABS} tabs are already shared with this session."),
                        ));
                        continue;
                    }
                    inner.tabs.push(Tab {
                        extension: extension.to_string(),
                        tab,
                        agent: agent.clone(),
                        session: session.clone(),
                        url: String::new(),
                        title: String::new(),
                        paused: false,
                        actions: false,
                        shared_at: Utc::now(),
                    });
                    inner.tabs.len() - 1
                }
            };
            let held = &mut inner.tabs[at];
            held.url = text("url", MAX_URL);
            held.title = text("title", MAX_TITLE);
            held.paused = shared["state"] == "paused";
            held.actions = shared["actions"] == true;
            kept.push(tab);
            changed.push((agent, session));
        }
        inner
            .tabs
            .retain(|tab| tab.extension != extension || kept.contains(&tab.tab));
        if let Some(link) = inner.links.get(extension) {
            for (tab, message) in refused {
                let refusal = json!({ "t": "refused", "tab": tab, "message": message });
                let _ = link.to_extension.send(Frame::Text(refusal.to_string()));
            }
        }
        drop(inner);
        changed.sort();
        changed.dedup();
        self.announce(changed);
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
        let inner = self.inner();
        inner
            .tabs
            .iter()
            .filter(|tab| tab.agent == agent && tab.session == session)
            .map(|tab| tab.to_json(inner.links.contains_key(&tab.extension)))
            .collect()
    }

    /// Stops sharing a tab with the session, from the app: the tab goes
    /// with what it holds, and its extension is told to stop capturing.
    pub fn stop_sharing(&self, agent: &str, session: &str, id: &str) -> Result<(), LinkError> {
        let mut inner = self.inner();
        let tab = inner.tab(agent, session, Some(id))?;
        let (extension, number) = (tab.extension.clone(), tab.tab);
        inner
            .tabs
            .retain(|t| !(t.extension == extension && t.tab == number));
        if let Some(link) = inner.links.get(&extension) {
            let unshare = json!({ "t": "unshare", "tab": number });
            let _ = link.to_extension.send(Frame::Text(unshare.to_string()));
        }
        drop(inner);
        self.announce(vec![(agent.to_string(), session.to_string())]);
        Ok(())
    }

    /// Sends a command to the extension that shares the tab and waits for
    /// its answer, for `timeout` at most. `params` are the command's own.
    pub async fn command(
        &self,
        agent: &str,
        session: &str,
        tab: Option<&str>,
        command: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Reply, LinkError> {
        let (id, answered) = {
            let mut inner = self.inner();
            let held = inner.tab(agent, session, tab)?;
            if held.paused {
                return Err(LinkError::Paused);
            }
            if matches!(command, "navigate" | "eval") && !held.actions {
                return Err(LinkError::ActionsNotAllowed);
            }
            let (extension, number) = (held.extension.clone(), held.tab);
            inner.next_command += 1;
            let id = inner.next_command;
            let Some(link) = inner.links.get(&extension) else {
                return Err(LinkError::Offline);
            };
            let sent = json!({
                "t": "command", "id": id, "tab": number, "command": command, "params": params,
            });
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
        .map(|tab| (tab.agent.clone(), tab.session.clone()))
        .collect();
    sessions.sort();
    sessions.dedup();
    sessions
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
            { "tab": 7, "agent": "claude-code", "session": id, "url": "http://localhost:5173/" },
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
                    "claude-code",
                    &id,
                    None,
                    "dom",
                    json!({}),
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
}
