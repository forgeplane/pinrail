//! The core's link to one host: a framed connection that it starts or
//! adopts, keeps up with backoff, and multiplexes calls, events and
//! terminal channels over.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tokio::sync::{Notify, broadcast, mpsc, oneshot, watch};

use crate::frame::Frame;
use crate::launch::Launcher;

mod connect;
mod routes;
mod session;
mod supervisor;

pub use connect::{LINK_MARKER, reachable};
use session::Connection;

/// Where the link finds its host.
#[derive(Clone)]
pub enum Connector {
    /// Adopt the running host of this boot, or start one.
    Launch(Arc<Launcher>),
    /// A host someone else started, such as a test.
    Socket { socket: PathBuf, secret: String },
    /// A program whose standard input and output reach a host, such as
    /// `ssh box pinrail-host connect --start`: it prints [`LINK_MARKER`],
    /// then carries the frames, and presents the host's secret itself.
    Command { program: PathBuf, args: Vec<String> },
    /// A host that takes direct connections at `addresses`, tried in
    /// order, through the encrypted channel, as the device `device`. The
    /// host must have the key `host`.
    Direct {
        addresses: Vec<std::net::SocketAddr>,
        device: pinrail_channel::Keys,
        host: pinrail_channel::PublicKey,
    },
    /// The first of these that connects, best first: the first starts at
    /// once, and the others half a second later, except that the one that
    /// won last on this network starts first. A link on another route
    /// moves to the first when it can.
    Routes(Vec<Connector>),
}

impl Connector {
    /// Whether the connection crosses the network, and is worth
    /// compressing.
    fn remote(&self) -> bool {
        match self {
            Connector::Command { .. } | Connector::Direct { .. } => true,
            Connector::Routes(routes) => routes.iter().any(Connector::remote),
            Connector::Launch(_) | Connector::Socket { .. } => false,
        }
    }
}

/// Which way a link reached its host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    /// The host of this computer.
    Local,
    /// A command, such as `ssh`.
    Command,
    /// A direct connection, at this address.
    Direct(std::net::SocketAddr),
}

/// The computer that uses a host, as the host tells another one. A host
/// or a computer of an earlier version leaves out what it does not know.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Holder {
    /// What the computer is called.
    pub name: Option<String>,
    /// Since when it has used the host.
    pub since: Option<String>,
    /// How many agents run on the host.
    pub agents: Option<u64>,
}

impl Holder {
    fn from_json(value: &Value) -> Self {
        let text = |key: &str| value[key].as_str().map(str::to_string);
        Self {
            name: text("name"),
            since: text("since"),
            agents: value["agents"].as_u64(),
        }
    }
}

/// What the link knows of its host.
#[derive(Debug, Clone, PartialEq)]
pub enum HostState {
    Connecting,
    Ready {
        /// The host instance's id; events are numbered within it.
        instance: String,
    },
    Reconnecting {
        attempt: u32,
        /// Seconds until the next attempt.
        next_in: f64,
        reason: String,
        /// The host closed the handshake of the last few attempts, as it
        /// does once another computer removed this one from its paired
        /// devices.
        refused: bool,
    },
    /// The host speaks another generation of the protocol: a newer one
    /// when `newer`, if the host said which. The link tries again every
    /// [`HostLink::retry_incompatible_every`], or when told to reconnect.
    Incompatible {
        reason: String,
        newer: Option<bool>,
    },
    /// Another computer's link uses the host: it took the host over, or
    /// was connected when this link said hello. The link tries again every
    /// [`HostLink::retry_in_use_every`], and gets the host once the other
    /// link has gone, or at once with [`HostLink::take_over`].
    TakenOver {
        /// The computer that uses it.
        by: Holder,
        /// Whether it took the host from this link, rather than was
        /// connected before.
        lost: bool,
    },
    /// The host no longer lists this computer as paired, as when another
    /// computer removed it. The link waits until told to reconnect.
    Unpaired,
    /// The link was stopped.
    Offline,
}

/// Why a call failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostError {
    /// The host is not connected; nothing was sent.
    Offline,
    /// The connection dropped after the call was sent, so whether it took
    /// effect cannot be known. A mutation must not be retried by itself.
    Unknown,
    /// The host answered with an error.
    Refused { code: String, message: String },
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HostError::Offline => write!(f, "the terminal host is not connected"),
            HostError::Unknown => write!(f, "the connection to the terminal host dropped"),
            HostError::Refused { code, message } => write!(f, "{code}: {message}"),
        }
    }
}

impl std::error::Error for HostError {}

/// What the link reports about its host.
#[derive(Debug, Clone)]
pub enum HostEvent {
    /// Connected and subscribed: the host's instance and every terminal it
    /// lists, to reconcile with. `generation` numbers the connection, as
    /// [`HostLink::generation`] does: a host that is subscribed to again
    /// on the same connection, after missed events, keeps its number.
    Connected {
        instance: String,
        terminals: Value,
        generation: u64,
    },
    /// An event from the host, such as `exited` or `title`.
    Event { method: String, params: Value },
    /// The connection dropped; calls in flight ended as `Unknown`.
    Disconnected { reason: String },
}

/// A terminal channel opened by [`HostLink::attach`].
pub struct Channel {
    pub channel: u32,
    /// The snapshot format the host chose.
    pub format: String,
    /// The channel's frames, in order; ends when the channel or the
    /// connection closes.
    pub frames: mpsc::UnboundedReceiver<Frame>,
    /// The connection the channel was opened on, which carries its frames
    /// until it closes, also after the link moved to a better route.
    connection: Arc<Connection>,
}

impl Channel {
    /// Sends a frame on the channel: input, credit, a resize and so on.
    pub fn send(&self, kind: u8, payload: Vec<u8>) -> Result<(), HostError> {
        self.connection.send(
            Frame {
                channel: self.channel,
                kind,
                payload,
            },
            false,
        )
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        self.connection.close_channel(self.channel);
    }
}

/// A call that waits for its reply, which stops waiting when dropped, as
/// when its caller gave up.
struct Waiting {
    connection: std::sync::Weak<Connection>,
    id: u64,
}

impl Drop for Waiting {
    fn drop(&mut self) {
        if let Some(connection) = self.connection.upgrade() {
            connection.forget(self.id);
        }
    }
}

type Reply = oneshot::Sender<Result<Value, HostError>>;

/// What the reader does with a reply as it reads it, before any frame
/// after it.
type OnReply = Box<dyn FnOnce(&Value) + Send>;

/// A call that waits for its reply.
struct Pending {
    reply: Reply,
    on_reply: Option<OnReply>,
    /// For an attach: where the channel's frames go, registered as soon as
    /// the reply is read, before any frame of the channel.
    channel: Option<mpsc::UnboundedSender<Frame>>,
}

struct Inner {
    client: String,
    /// This link's id, which the host tells apart from another
    /// computer's link that takes its place.
    id: String,
    /// What this computer is called, if the link was given a name.
    name: Option<String>,
    /// Whether to ask the host to compress the link.
    compress: bool,
    connector: Connector,
    /// The route of the connection, while there is one.
    route: Mutex<Option<Route>>,
    /// Which of [`Connector::Routes`] won last, by network.
    won: Mutex<HashMap<Option<String>, usize>>,
    /// Told to look for a better route now, as when the network changed.
    look_again: Notify,
    /// Whether the link is moving to a better route, when a call waits
    /// for the new connection rather than failing.
    moving: std::sync::atomic::AtomicBool,
    /// Notified when a connection can take calls, or a move failed.
    writable: Notify,
    state: watch::Sender<HostState>,
    events: broadcast::Sender<HostEvent>,
    /// The connection that takes calls, while there is one.
    connection: Mutex<Option<Arc<Connection>>>,
    next_id: AtomicU64,
    stop: Notify,
    reconnect: Notify,
    /// How often an incompatible host is tried again, as once it was
    /// upgraded.
    retry_incompatible: Mutex<std::time::Duration>,
    /// How often a host that another computer's link uses is tried again.
    retry_in_use: Mutex<std::time::Duration>,
    /// The next hello takes the host from another computer's link.
    take_over: std::sync::atomic::AtomicBool,
    /// A hello that takes the host over waits for its answer. That attempt
    /// is the new connection a reconnect asks for, as `take_over` asks for
    /// one, and closing it could drop the hello unread.
    asking: std::sync::atomic::AtomicBool,
    /// How many connections were made, the current one last.
    generation: AtomicU64,
}

/// How often a host that speaks another generation of the protocol is
/// tried again, unless set otherwise.
const RETRY_INCOMPATIBLE: std::time::Duration = std::time::Duration::from_secs(60);

/// How often a host that another computer's link uses is tried again,
/// unless set otherwise.
const RETRY_IN_USE: std::time::Duration = std::time::Duration::from_secs(20);

/// The link to one host. Cheap to clone.
#[derive(Clone)]
pub struct HostLink {
    inner: Arc<Inner>,
}

impl HostLink {
    /// Starts linking to the host in the background. `client` names the
    /// core, such as "pinrail-core/0.6.0". Must be called in a runtime.
    /// A link that crosses the network, over a command or directly, is
    /// compressed when the host can.
    pub fn start(connector: Connector, client: &str) -> Self {
        let compress = connector.remote();
        Self::start_with(connector, client, compress, link_id(), None)
    }

    /// [`HostLink::start`], with the id `id` in its hello. A link that this
    /// computer starts again for the same host, as after a restart, gives
    /// the same id, so that the host replaces its old connection rather
    /// than count it as another computer's. `name` is what this computer is
    /// called, which the host tells another computer that finds it in use.
    pub fn start_as(connector: Connector, client: &str, id: &str, name: &str) -> Self {
        let compress = connector.remote();
        Self::start_with(
            connector,
            client,
            compress,
            id.to_string(),
            Some(name.to_string()),
        )
    }

    /// [`HostLink::start`], compressed when the host can, whatever the
    /// connector, as for a benchmark of a remote link.
    pub fn start_compressed(connector: Connector, client: &str) -> Self {
        Self::start_with(connector, client, true, link_id(), None)
    }

    fn start_with(
        connector: Connector,
        client: &str,
        compress: bool,
        id: String,
        name: Option<String>,
    ) -> Self {
        let (state, _) = watch::channel(HostState::Connecting);
        let (events, _) = broadcast::channel(1024);
        let link = Self {
            inner: Arc::new(Inner {
                client: client.to_string(),
                id,
                name,
                compress,
                connector,
                route: Mutex::new(None),
                won: Mutex::default(),
                look_again: Notify::new(),
                moving: std::sync::atomic::AtomicBool::new(false),
                writable: Notify::new(),
                state,
                events,
                connection: Mutex::new(None),
                next_id: AtomicU64::new(1),
                stop: Notify::new(),
                reconnect: Notify::new(),
                retry_incompatible: Mutex::new(RETRY_INCOMPATIBLE),
                retry_in_use: Mutex::new(RETRY_IN_USE),
                take_over: std::sync::atomic::AtomicBool::new(false),
                asking: std::sync::atomic::AtomicBool::new(false),
                generation: AtomicU64::new(0),
            }),
        };
        tokio::spawn(link.clone().run());
        if matches!(link.inner.connector, Connector::Routes(_)) {
            // weak, so that a link that is dropped is not kept for this;
            // it ends with the link
            let watching = Arc::downgrade(&link.inner);
            let mut state = link.watch();
            tokio::spawn(async move {
                let mut network = crate::network::watch();
                loop {
                    tokio::select! {
                        changed = network.changed() => {
                            if changed.is_err() {
                                break;
                            }
                            let Some(inner) = watching.upgrade() else {
                                break;
                            };
                            inner.look_again.notify_one();
                        }
                        changed = state.changed() => {
                            if changed.is_err() || *state.borrow() == HostState::Offline {
                                break;
                            }
                        }
                    }
                }
            });
        }
        link
    }

    /// Looks for a better route now, as after the network changed. A link
    /// on its first route, or with one route, has none.
    pub fn look_again(&self) {
        self.inner.look_again.notify_one();
    }

    /// The number of the current connection, or of the last one: 1 for
    /// the first, and 0 before there is one. A connection to a better
    /// route is a new one.
    pub fn generation(&self) -> u64 {
        self.inner.generation.load(Ordering::SeqCst)
    }

    /// The route of the connection, while connected.
    pub fn route(&self) -> Option<Route> {
        match self.state() {
            HostState::Ready { .. } => *self.inner.route.lock().unwrap_or_else(|e| e.into_inner()),
            _ => None,
        }
    }

    pub fn state(&self) -> HostState {
        self.inner.state.borrow().clone()
    }

    /// Follows the state as it changes.
    pub fn watch(&self) -> watch::Receiver<HostState> {
        self.inner.state.subscribe()
    }

    pub fn events(&self) -> broadcast::Receiver<HostEvent> {
        self.inner.events.subscribe()
    }

    /// Disconnects and stops reconnecting. The host and its terminals keep
    /// running.
    pub fn stop(&self) {
        self.inner.stop.notify_one();
    }

    /// Drops the connection and makes a new one, also to a host that could
    /// not be used, as after another version of it was installed.
    pub fn reconnect(&self) {
        self.inner.reconnect.notify_one();
    }

    /// Connects again and takes the host from the other computer's link
    /// that uses it, which then waits as [`HostState::TakenOver`] says.
    pub fn take_over(&self) {
        self.inner.take_over.store(true, Ordering::SeqCst);
        self.inner.reconnect.notify_one();
    }

    /// Sets how often a host that another computer's link uses is tried
    /// again: every 20 seconds unless set.
    pub fn retry_in_use_every(&self, every: std::time::Duration) {
        *self
            .inner
            .retry_in_use
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = every;
    }

    /// Sets how often a host that speaks another generation of the
    /// protocol is tried again: every minute unless set.
    pub fn retry_incompatible_every(&self, every: std::time::Duration) {
        *self
            .inner
            .retry_incompatible
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = every;
    }

    /// Calls a method and waits for its result.
    pub async fn call(&self, method: &str, params: Value) -> Result<Value, HostError> {
        self.request(method, params, None)
            .await
            .map(|(value, _)| value)
    }

    /// Calls a method as [`call`](Self::call) does, with its request
    /// written only while no other frame waits: for the pieces of an upload.
    pub async fn call_bulk(&self, method: &str, params: Value) -> Result<Value, HostError> {
        self.request_on(method, params, None, None, true)
            .await
            .map(|(value, _)| value)
    }

    /// Opens a terminal channel with `terminal.attach`.
    pub async fn attach(&self, params: Value) -> Result<Channel, HostError> {
        let (sink, frames) = mpsc::unbounded_channel();
        let (result, connection) = self.request("terminal.attach", params, Some(sink)).await?;
        let channel = result["channel"].as_u64().unwrap_or_default() as u32;
        Ok(Channel {
            channel,
            format: result["format"].as_str().unwrap_or_default().to_string(),
            frames,
            connection,
        })
    }

    async fn request(
        &self,
        method: &str,
        params: Value,
        channel: Option<mpsc::UnboundedSender<Frame>>,
    ) -> Result<(Value, Arc<Connection>), HostError> {
        self.request_with(method, params, channel, None).await
    }

    async fn request_with(
        &self,
        method: &str,
        params: Value,
        channel: Option<mpsc::UnboundedSender<Frame>>,
        on_reply: Option<OnReply>,
    ) -> Result<(Value, Arc<Connection>), HostError> {
        self.request_on(method, params, channel, on_reply, false)
            .await
    }

    async fn request_on(
        &self,
        method: &str,
        params: Value,
        channel: Option<mpsc::UnboundedSender<Frame>>,
        on_reply: Option<OnReply>,
        bulk: bool,
    ) -> Result<(Value, Arc<Connection>), HostError> {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (reply, answer) = oneshot::channel();
        let pending = Pending {
            reply,
            on_reply,
            channel,
        };
        let message = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        let mut sent = self.call_on(id, pending, Frame::json(&message), bulk);
        if let Err(pending) = sent {
            // during a move, the call goes on the new connection
            let writable = self.inner.writable.notified();
            tokio::pin!(writable);
            writable.as_mut().enable();
            sent = if self.inner.moving.load(Ordering::SeqCst) {
                let _ = tokio::time::timeout(session::HELLO_WITHIN, writable).await;
                self.call_on(id, pending, Frame::json(&message), bulk)
            } else {
                Err(pending)
            };
        }
        let Ok(connection) = sent else {
            return Err(HostError::Offline);
        };
        let _waiting = Waiting {
            connection: Arc::downgrade(&connection),
            id,
        };
        let value = answer.await.unwrap_or(Err(HostError::Unknown))?;
        Ok((value, connection))
    }

    /// Sends the call `id` on the connection that takes calls, and gives
    /// that connection, or `pending` back when there is none.
    fn call_on(
        &self,
        id: u64,
        pending: Pending,
        frame: Frame,
        bulk: bool,
    ) -> Result<Arc<Connection>, Pending> {
        let Some(connection) = self.connection() else {
            return Err(pending);
        };
        connection.call(id, pending, frame, bulk)?;
        Ok(connection)
    }

    /// The connection that takes calls, while there is one.
    fn connection(&self) -> Option<Arc<Connection>> {
        self.inner
            .connection
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

/// A random id for a new link.
fn link_id() -> String {
    let mut bytes = [0u8; 8];
    // a link without a random id is told apart by its time
    if getrandom::fill(&mut bytes).is_err() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        bytes = (now.as_nanos() as u64).to_le_bytes();
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
