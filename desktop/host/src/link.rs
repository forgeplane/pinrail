//! The core's link to one host: a framed connection that it starts or
//! adopts, keeps up with backoff, and multiplexes calls, events and
//! terminal channels over.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::{Notify, broadcast, mpsc, oneshot, watch};

use crate::frame::{self, CONTROL_CHANNEL, Frame, kind};
use crate::launch::Launcher;
use crate::registration::Registration;

/// The delays between attempts to reconnect, each with up to 20 % jitter;
/// the last repeats.
const BACKOFF: [u64; 7] = [1, 2, 4, 8, 16, 30, 60];
/// Silence after which the connection counts as lost: the host pings every
/// 15 seconds.
const SILENCE: Duration = Duration::from_secs(45);
/// How long the hello may take.
const HELLO_WITHIN: Duration = Duration::from_secs(10);
/// How long a command may take to reach its host and print [`LINK_MARKER`]:
/// long enough for a host to start on a busy server.
const COMMAND_WITHIN: Duration = Duration::from_secs(40);
/// The line `pinrail-host connect` prints before its frames, which the link
/// reads up to, past whatever a login shell printed first.
pub const LINK_MARKER: &[u8] = b"PINRAIL-LINK/1\n";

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
    /// once, and the others [`RACE_DELAY`] later, except that the one that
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

/// How long a direct address may take to connect and to finish its
/// handshake.
const DIRECT_WITHIN: Duration = Duration::from_secs(5);
/// How long after the first route the others start, so that a route that
/// works wins without waiting, and the others are not held up for long
/// when it does not.
const RACE_DELAY: Duration = Duration::from_millis(500);
/// How often a link on another route tries the first again.
const BETTER_EVERY: Duration = Duration::from_secs(60);
/// How long a move to a better route waits for the calls in flight.
const DRAIN_WITHIN: Duration = Duration::from_secs(2);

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
    },
    /// The host speaks another generation of the protocol.
    Incompatible {
        reason: String,
    },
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
    /// lists, to reconcile with.
    Connected { instance: String, terminals: Value },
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
    link: HostLink,
}

impl Channel {
    /// Sends a frame on the channel: input, credit, a resize and so on.
    pub fn send(&self, kind: u8, payload: Vec<u8>) -> Result<(), HostError> {
        self.link.send(Frame {
            channel: self.channel,
            kind,
            payload,
        })
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        let _ = self.send(kind::CLOSE, b"{}".to_vec());
        self.link
            .inner
            .channels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.channel);
    }
}

type Reply = oneshot::Sender<Result<Value, HostError>>;

/// The frames waiting to be written: the usual ones, and the bulk ones of
/// uploads, written only while no usual frame waits, so that a keystroke
/// waits behind one bulk frame at most.
struct Queues {
    usual: mpsc::UnboundedSender<Frame>,
    bulk: mpsc::UnboundedSender<Frame>,
}

/// Writes the frames of both queues to `writer`, each usual frame before
/// any bulk frame waiting with it, until the queues close or a write fails.
async fn write_frames<W: tokio::io::AsyncWrite + Unpin>(
    writer: &mut W,
    usual: &mut mpsc::UnboundedReceiver<Frame>,
    bulk: &mut mpsc::UnboundedReceiver<Frame>,
) {
    let (mut usual_open, mut bulk_open) = (true, true);
    while usual_open || bulk_open {
        let frame = tokio::select! {
            biased;
            frame = usual.recv(), if usual_open => frame.or_else(|| {
                usual_open = false;
                None
            }),
            frame = bulk.recv(), if bulk_open => frame.or_else(|| {
                bulk_open = false;
                None
            }),
        };
        let Some(frame) = frame else { continue };
        if tokio::io::AsyncWriteExt::write_all(writer, &frame.encode())
            .await
            .is_err()
        {
            break;
        }
        // flushed once no usual frame waits, which sends a compressed
        // link's batch, and a keystroke at once
        if usual.is_empty() && tokio::io::AsyncWriteExt::flush(writer).await.is_err() {
            break;
        }
    }
}

/// What the reader does with a reply as it reads it, before any frame
/// after it.
type OnReply = Box<dyn FnOnce(&Value) + Send>;

struct Pending {
    reply: Reply,
    on_reply: Option<OnReply>,
    /// For an attach: where the channel's frames go, registered as soon as
    /// the reply is read, before any frame of the channel.
    channel: Option<mpsc::UnboundedSender<Frame>>,
}

struct Inner {
    client: String,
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
    writer: Mutex<Option<Queues>>,
    pending: Mutex<HashMap<u64, Pending>>,
    channels: Mutex<HashMap<u32, mpsc::UnboundedSender<Frame>>>,
    next_id: AtomicU64,
    stop: Notify,
    reconnect: Notify,
}

/// The link to one host. Cheap to clone.
#[derive(Clone)]
pub struct HostLink {
    inner: Arc<Inner>,
}

impl HostLink {
    /// Starts linking to the host in the background. `client` names the
    /// core, such as "pinrail-core/0.6.0". Must be called in a runtime.
    /// A link over a command, which crosses the network, is compressed
    /// when the host can.
    pub fn start(connector: Connector, client: &str) -> Self {
        let compress = connector.remote();
        Self::start_with(connector, client, compress)
    }

    /// [`HostLink::start`], compressed when the host can, whatever the
    /// connector, as for a benchmark of a remote link.
    pub fn start_compressed(connector: Connector, client: &str) -> Self {
        Self::start_with(connector, client, true)
    }

    fn start_with(connector: Connector, client: &str, compress: bool) -> Self {
        let (state, _) = watch::channel(HostState::Connecting);
        let (events, _) = broadcast::channel(1024);
        let link = Self {
            inner: Arc::new(Inner {
                client: client.to_string(),
                compress,
                connector,
                route: Mutex::new(None),
                won: Mutex::default(),
                look_again: Notify::new(),
                moving: std::sync::atomic::AtomicBool::new(false),
                writable: Notify::new(),
                state,
                events,
                writer: Mutex::new(None),
                pending: Mutex::new(HashMap::new()),
                channels: Mutex::new(HashMap::new()),
                next_id: AtomicU64::new(1),
                stop: Notify::new(),
                reconnect: Notify::new(),
            }),
        };
        tokio::spawn(link.clone().run());
        if matches!(link.inner.connector, Connector::Routes(_)) {
            // weak, so that a link that is dropped is not kept for this
            let watching = Arc::downgrade(&link.inner);
            tokio::spawn(async move {
                let mut network = crate::network::watch();
                while network.changed().await.is_ok() {
                    let Some(inner) = watching.upgrade() else {
                        break;
                    };
                    inner.look_again.notify_one();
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

    /// Calls a method and waits for its result.
    pub async fn call(&self, method: &str, params: Value) -> Result<Value, HostError> {
        self.request(method, params, None).await
    }

    /// Calls a method as [`call`](Self::call) does, with its request
    /// written only while no other frame waits: for the pieces of an upload.
    pub async fn call_bulk(&self, method: &str, params: Value) -> Result<Value, HostError> {
        self.request_on(method, params, None, None, true).await
    }

    /// Opens a terminal channel with `terminal.attach`.
    pub async fn attach(&self, params: Value) -> Result<Channel, HostError> {
        let (sink, frames) = mpsc::unbounded_channel();
        let result = self.request("terminal.attach", params, Some(sink)).await?;
        let channel = result["channel"].as_u64().unwrap_or_default() as u32;
        Ok(Channel {
            channel,
            format: result["format"].as_str().unwrap_or_default().to_string(),
            frames,
            link: self.clone(),
        })
    }

    async fn request(
        &self,
        method: &str,
        params: Value,
        channel: Option<mpsc::UnboundedSender<Frame>>,
    ) -> Result<Value, HostError> {
        self.request_with(method, params, channel, None).await
    }

    async fn request_with(
        &self,
        method: &str,
        params: Value,
        channel: Option<mpsc::UnboundedSender<Frame>>,
        on_reply: Option<OnReply>,
    ) -> Result<Value, HostError> {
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
    ) -> Result<Value, HostError> {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (reply, answer) = oneshot::channel();
        self.inner
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                id,
                Pending {
                    reply,
                    on_reply,
                    channel,
                },
            );
        let message = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        let mut sent = self.enqueue(Frame::json(&message), bulk);
        if sent.is_err() {
            // during a move, the call goes on the new connection
            let writable = self.inner.writable.notified();
            tokio::pin!(writable);
            writable.as_mut().enable();
            if self.inner.moving.load(Ordering::SeqCst) {
                let _ = tokio::time::timeout(HELLO_WITHIN, writable).await;
                sent = self.enqueue(Frame::json(&message), bulk);
            }
        }
        if let Err(error) = sent {
            self.inner
                .pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
            return Err(error);
        }
        answer.await.unwrap_or(Err(HostError::Unknown))
    }

    fn send(&self, frame: Frame) -> Result<(), HostError> {
        self.enqueue(frame, false)
    }

    fn enqueue(&self, frame: Frame, bulk: bool) -> Result<(), HostError> {
        let writer = self.inner.writer.lock().unwrap_or_else(|e| e.into_inner());
        let sent = writer.as_ref().is_some_and(|queues| {
            let queue = if bulk { &queues.bulk } else { &queues.usual };
            queue.send(frame).is_ok()
        });
        if sent {
            Ok(())
        } else {
            Err(HostError::Offline)
        }
    }

    /// Connects, serves the connection until it drops, and reconnects with
    /// backoff, until stopped.
    async fn run(self) {
        let mut attempt = 0u32;
        let mut resume: Option<(String, u64)> = None;
        let mut next: Option<Established> = None;
        loop {
            if let Some(moved) = next.take() {
                // a better route, connected while the old one still ran
                let outcome = tokio::select! {
                    () = self.inner.stop.notified() => break,
                    outcome = self.serve(moved, &mut resume, &mut next) => outcome,
                };
                self.moved();
                if next.is_some() {
                    continue;
                }
                let reason = match outcome {
                    Ok(reason) | Err(Retry(reason)) => reason,
                    Err(Fatal(reason)) => reason,
                };
                self.disconnected(&reason);
                continue;
            }
            let reason = tokio::select! {
                () = self.inner.stop.notified() => break,
                () = self.inner.reconnect.notified() => {
                    attempt = 0;
                    "the link starts again".to_string()
                }
                outcome = self.connect_once(&mut resume, &mut next) => match outcome {
                    // moving to a better route: no delay, and no gap
                    Ok(reason) if next.is_some() => {
                        attempt = 0;
                        self.inner.moving.store(true, Ordering::SeqCst);
                        self.disconnected(&reason);
                        continue;
                    }
                    // a connection that was ready starts the delays again
                    Ok(reason) => {
                        attempt = 0;
                        reason
                    }
                    Err(Fatal(reason)) => {
                        self.inner.state.send_replace(HostState::Incompatible { reason });
                        // an incompatible host is not retried until the
                        // link is told to
                        tokio::select! {
                            () = self.inner.stop.notified() => break,
                            () = self.inner.reconnect.notified() => {
                                attempt = 0;
                                continue;
                            }
                        }
                    }
                    Err(Retry(reason)) => reason,
                },
            };
            self.disconnected(&reason);
            let delay = backoff(attempt);
            attempt += 1;
            self.inner.state.send_replace(HostState::Reconnecting {
                attempt,
                next_in: delay.as_secs_f64(),
                reason,
            });
            tokio::select! {
                () = self.inner.stop.notified() => break,
                () = self.inner.reconnect.notified() => attempt = 0,
                () = tokio::time::sleep(delay) => {}
            }
        }
        self.moved();
        self.disconnected("the link stopped");
        self.inner.state.send_replace(HostState::Offline);
    }

    /// Ends a move, so that the calls that waited for it go ahead or fail.
    fn moved(&self) {
        self.inner.moving.store(false, Ordering::SeqCst);
        self.inner.writable.notify_waiters();
    }

    /// Ends what was in flight on a connection that dropped.
    fn disconnected(&self, reason: &str) {
        *self.inner.writer.lock().unwrap_or_else(|e| e.into_inner()) = None;
        let pending: Vec<Pending> = self
            .inner
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain()
            .map(|(_, p)| p)
            .collect();
        for pending in pending {
            let _ = pending.reply.send(Err(HostError::Unknown));
        }
        self.inner
            .channels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        let _ = self.inner.events.send(HostEvent::Disconnected {
            reason: reason.to_string(),
        });
    }

    /// One connection, from finding the host to the connection's end.
    /// Returns why it ended: `Ok` when it had become ready, `Err` when it
    /// never did.
    async fn connect_once(
        &self,
        resume: &mut Option<(String, u64)>,
        next: &mut Option<Established>,
    ) -> Result<String, Failure> {
        self.inner.state.send_replace(HostState::Connecting);
        let established = match &self.inner.connector {
            Connector::Routes(routes) => self.race(routes).await,
            connector => establish(connector).await,
        }
        .map_err(Retry)?;
        self.serve(established, resume, next).await
    }

    /// The first of `routes` to connect, as [`Connector::Routes`] says,
    /// and the reasons of all when none does.
    async fn race(&self, routes: &[Connector]) -> Result<Established, String> {
        let network = crate::network::watch().borrow().clone();
        let first = self
            .inner
            .won
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&network)
            .copied()
            .filter(|&i| i < routes.len())
            .unwrap_or(0);
        let mut tries = tokio::task::JoinSet::new();
        let start = |tries: &mut tokio::task::JoinSet<_>, i: usize| {
            let route = routes[i].clone();
            tries.spawn(async move { (i, establish(&route).await) });
        };
        start(&mut tries, first);
        let mut waiting: Vec<usize> = (0..routes.len()).filter(|&i| i != first).collect();
        let others = tokio::time::sleep(RACE_DELAY);
        tokio::pin!(others);
        let mut failures = Vec::new();
        loop {
            tokio::select! {
                () = &mut others, if !waiting.is_empty() => {
                    for i in waiting.drain(..) {
                        start(&mut tries, i);
                    }
                }
                Some(joined) = tries.join_next() => {
                    match joined {
                        Ok((i, Ok(mut established))) => {
                            established.index = Some(i);
                            self.inner
                                .won
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .insert(network, i);
                            return Ok(established);
                        }
                        Ok((_, Err(reason))) => failures.push(reason),
                        Err(error) => failures.push(error.to_string()),
                    }
                    // none left to wait for: start the others now
                    if tries.is_empty() {
                        for i in waiting.drain(..) {
                            start(&mut tries, i);
                        }
                    }
                }
                else => return Err(failures.join("; ")),
            }
        }
    }

    /// A connection on the first route, once one connects, for a link on
    /// another: tried every [`BETTER_EVERY`] and when told to look again.
    async fn better_route(&self, index: Option<usize>) -> Established {
        let (Connector::Routes(routes), Some(index)) = (&self.inner.connector, index) else {
            return std::future::pending().await;
        };
        if index == 0 {
            return std::future::pending().await;
        }
        loop {
            tokio::select! {
                () = tokio::time::sleep(BETTER_EVERY) => {}
                () = self.inner.look_again.notified() => {}
            }
            if let Ok(mut established) = establish(&routes[0]).await {
                established.index = Some(0);
                let network = crate::network::watch().borrow().clone();
                self.inner
                    .won
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(network, 0);
                return established;
            }
        }
    }

    /// Waits until no call waits for its reply, for at most `within`.
    async fn drained(&self, within: Duration) {
        let deadline = tokio::time::Instant::now() + within;
        while !self
            .inner
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_empty()
            && tokio::time::Instant::now() < deadline
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

/// A connection to the host, before its hello.
pub(crate) struct Established {
    reader: Box<dyn tokio::io::AsyncRead + Unpin + Send>,
    writer: Box<dyn tokio::io::AsyncWrite + Unpin + Send>,
    secret: String,
    route: Route,
    /// Which of [`Connector::Routes`] it is, for a link with several.
    index: Option<usize>,
    /// The program that carries the connection, which ends with it.
    _child: Option<tokio::process::Child>,
}

/// Connects by one connector, without saying hello.
fn establish(
    connector: &Connector,
) -> std::pin::Pin<Box<dyn Future<Output = Result<Established, String>> + Send + '_>> {
    Box::pin(async move {
        let (socket, secret) = match connector {
            Connector::Routes(routes) => {
                // only a link's own connector races; one inside it is tried in turn
                let mut failures = Vec::new();
                for route in routes {
                    match establish(route).await {
                        Ok(established) => return Ok(established),
                        Err(reason) => failures.push(reason),
                    }
                }
                return Err(failures.join("; "));
            }
            Connector::Direct {
                addresses,
                device,
                host,
            } => {
                let (address, channel) = direct(addresses, device, host).await?;
                return Ok(Established {
                    reader: Box::new(channel.reader),
                    writer: Box::new(channel.writer),
                    secret: String::new(),
                    route: Route::Direct(address),
                    index: None,
                    _child: None,
                });
            }
            Connector::Command { program, args } => {
                let (child, reader, writer) = command(program, args).await?;
                return Ok(Established {
                    reader: Box::new(reader),
                    writer: Box::new(writer),
                    secret: String::new(),
                    route: Route::Command,
                    index: None,
                    _child: Some(child),
                });
            }
            Connector::Socket { socket, secret } => (socket.clone(), secret.clone()),
            Connector::Launch(launcher) => {
                let launcher = launcher.clone();
                let registration: Registration = tokio::task::spawn_blocking(move || {
                    launcher
                        .ensure(&|_| {})
                        .map(|(registration, _)| registration)
                })
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
                (registration.socket, registration.secret)
            }
        };
        let stream = crate::net::connect_async(&socket)
            .await
            .map_err(|e| format!("{}: {e}", socket.display()))?;
        let (reader, writer) = crate::net::split(stream);
        Ok(Established {
            reader: Box::new(reader),
            writer: Box::new(writer),
            secret,
            route: Route::Local,
            index: None,
            _child: None,
        })
    })
}

impl HostLink {
    /// Says hello on a connection, then serves it until it ends, or until
    /// a better route connects, which it leaves in `next`.
    async fn serve(
        &self,
        established: Established,
        resume: &mut Option<(String, u64)>,
        next: &mut Option<Established>,
    ) -> Result<String, Failure> {
        let Established {
            mut reader,
            mut writer,
            secret,
            route,
            index,
            _child,
        } = established;

        let features: &[&str] = if self.inner.compress {
            &[crate::compress::FEATURE]
        } else {
            &[]
        };
        let hello = json!({"jsonrpc": "2.0", "id": 0, "method": "hello", "params": {
            "secret": secret,
            "client": self.inner.client,
            "generation": crate::GENERATION,
            "features": features,
        }});
        frame::write(&mut writer, &Frame::json(&hello))
            .await
            .map_err(|e| Retry(e.to_string()))?;
        let answer = tokio::time::timeout(HELLO_WITHIN, frame::read(&mut reader))
            .await
            .map_err(|_| Retry("the host did not answer hello".to_string()))?
            .map_err(|e| Retry(e.to_string()))?
            .ok_or_else(|| Retry("the host refused the hello".to_string()))?;
        let hello: Value =
            serde_json::from_slice(&answer.payload).map_err(|e| Retry(e.to_string()))?;
        let generation = hello["result"]["generation"].as_u64();
        if generation != Some(u64::from(crate::GENERATION)) {
            return Err(Fatal(format!(
                "the host speaks generation {generation:?}, this app {}",
                crate::GENERATION
            )));
        }
        let instance = hello["result"]["instance"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let (mut reader, mut writer): (crate::compress::Reader, crate::compress::Writer) =
            if self.inner.compress && crate::compress::listed(&hello["result"]) {
                (
                    crate::compress::reader(reader),
                    crate::compress::writer(writer),
                )
            } else {
                (Box::new(reader), Box::new(writer))
            };

        let (usual, mut outgoing) = mpsc::unbounded_channel::<Frame>();
        let (bulk, mut outgoing_bulk) = mpsc::unbounded_channel::<Frame>();
        *self.inner.writer.lock().unwrap_or_else(|e| e.into_inner()) = Some(Queues { usual, bulk });
        *self.inner.route.lock().unwrap_or_else(|e| e.into_inner()) = Some(route);
        self.moved();
        let write = tokio::spawn(async move {
            write_frames(&mut writer, &mut outgoing, &mut outgoing_bulk).await;
        });

        // subscribe, resuming when the host is the same instance
        let after = resume
            .as_ref()
            .filter(|(i, _)| *i == instance)
            .map(|(_, seq)| *seq);
        // announced by the reader as it reads the reply, so before the
        // events the host replays after it
        let link = self.clone();
        let ready_instance = instance.clone();
        let announce: OnReply = Box::new(move |snapshot: &Value| {
            link.inner.state.send_replace(HostState::Ready {
                instance: ready_instance.clone(),
            });
            let _ = link.inner.events.send(HostEvent::Connected {
                instance: ready_instance,
                terminals: snapshot["terminals"].clone(),
            });
        });
        let subscribe = self.request_with(
            "events.subscribe",
            json!({"after": after, "instance": instance}),
            None,
            Some(announce),
        );
        let link = self.clone();
        let instance_for_events = instance.clone();
        // the last event read, also for a move, which drops the reading
        let seen = Arc::new(AtomicU64::new(after.unwrap_or(0)));
        let seen_by_reader = seen.clone();
        let read = async move {
            let mut last_seq = after.unwrap_or(0);
            loop {
                let frame = match tokio::time::timeout(SILENCE, frame::read(&mut reader)).await {
                    Err(_) => return (last_seq, "the host went silent".to_string()),
                    Ok(Ok(Some(frame))) => frame,
                    Ok(Ok(None)) => {
                        return (last_seq, "the host closed the connection".to_string());
                    }
                    Ok(Err(error)) => return (last_seq, error.to_string()),
                };
                if frame.channel != CONTROL_CHANNEL {
                    link.channel_frame(frame);
                    continue;
                }
                if frame.kind == kind::CLOSE {
                    let reason = String::from_utf8_lossy(&frame.payload).into_owned();
                    return (
                        last_seq,
                        format!("the host closed the connection: {reason}"),
                    );
                }
                let Ok(message) = serde_json::from_slice::<Value>(&frame.payload) else {
                    continue;
                };
                if let Some(seq) = message["params"]["seq"].as_u64() {
                    last_seq = seq;
                    seen_by_reader.store(seq, Ordering::Relaxed);
                }
                link.control_message(message, &instance_for_events);
            }
        };
        let subscribed = async {
            let _ = subscribe.await;
            std::future::pending::<()>().await
        };
        let better = async {
            let better = self.better_route(index).await;
            // the calls in flight get their replies on this connection
            self.drained(DRAIN_WITHIN).await;
            better
        };
        tokio::pin!(read);
        let (last_seq, reason) = tokio::select! {
            ended = &mut read => ended,
            () = subscribed => unreachable!(),
            better = better => {
                *next = Some(better);
                // what was read up to now; the rest of this connection is dropped
                let last_seq = seen.load(Ordering::Relaxed);
                (last_seq, "moving to a better route".to_string())
            }
        };
        write.abort();
        *resume = Some((instance, last_seq));
        if matches!(*self.inner.state.borrow(), HostState::Ready { .. }) {
            return Ok(reason);
        }
        Err(Retry(reason))
    }

    /// A reply or a notification on channel 0.
    fn control_message(&self, message: Value, instance: &str) {
        if let Some(id) = message["id"].as_u64() {
            let Some(pending) = self
                .inner
                .pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id)
            else {
                return;
            };
            let outcome = match message.get("error") {
                Some(error) => Err(HostError::Refused {
                    code: error["data"]["code"].as_str().unwrap_or("").to_string(),
                    message: error["message"].as_str().unwrap_or("").to_string(),
                }),
                None => Ok(message["result"].clone()),
            };
            if let (Ok(result), Some(on_reply)) = (&outcome, pending.on_reply) {
                on_reply(result);
            }
            if let (Ok(result), Some(sink)) = (&outcome, pending.channel)
                && let Some(channel) = result["channel"].as_u64()
            {
                self.inner
                    .channels
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(channel as u32, sink);
            }
            let _ = pending.reply.send(outcome);
            return;
        }
        let method = message["method"].as_str().unwrap_or("").to_string();
        match method.as_str() {
            "ping" => {}
            // too many events went unread: subscribe again for a snapshot
            "missed" => {
                let link = self.clone();
                let instance = instance.to_string();
                tokio::spawn(async move {
                    if let Ok(snapshot) = link
                        .call("events.subscribe", json!({"instance": instance}))
                        .await
                    {
                        let _ = link.inner.events.send(HostEvent::Connected {
                            instance,
                            terminals: snapshot["terminals"].clone(),
                        });
                    }
                });
            }
            _ => {
                let _ = self.inner.events.send(HostEvent::Event {
                    method,
                    params: message["params"].clone(),
                });
            }
        }
    }

    fn channel_frame(&self, frame: Frame) {
        let mut channels = self
            .inner
            .channels
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let closing = frame.kind == kind::CLOSE;
        let channel = frame.channel;
        if let Some(sink) = channels.get(&channel)
            && (sink.send(frame).is_err() || closing)
        {
            channels.remove(&channel);
        }
    }
}

/// Why a connection ended.
enum Failure {
    /// Try again after a while.
    Retry(String),
    /// Trying again cannot help.
    Fatal(String),
}
use Failure::{Fatal, Retry};

/// The delay before attempt `attempt`, with up to 20 % jitter either way.
/// Starts `program` with `args`, and reads its output up to
/// [`LINK_MARKER`]. Answers the running program, and its output and input
/// for the frames, or why it did not reach its host, from what it said on
/// its error output.
async fn command(
    program: &std::path::Path,
    args: &[String],
) -> Result<
    (
        tokio::process::Child,
        tokio::process::ChildStdout,
        tokio::process::ChildStdin,
    ),
    String,
> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt};
    let mut child = tokio::process::Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("{}: {e}", program.display()))?;
    let mut stdout = child.stdout.take().expect("stdout is piped");
    let stdin = child.stdin.take().expect("stdin is piped");
    // the last line it wrote on its error output, which says why it failed
    let said = Arc::new(Mutex::new(String::new()));
    if let Some(stderr) = child.stderr.take() {
        let said = said.clone();
        tokio::spawn(async move {
            let mut lines = tokio::io::BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    *said.lock().unwrap_or_else(|e| e.into_inner()) = line.trim().to_string();
                }
            }
        });
    }
    // byte by byte, so that nothing of the first frame is read with it
    let marked = async {
        let mut seen = Vec::new();
        let mut byte = [0u8; 1];
        while !seen.ends_with(LINK_MARKER) {
            if stdout
                .read(&mut byte)
                .await
                .ok()
                .filter(|&n| n == 1)
                .is_none()
                || seen.len() > 1 << 20
            {
                return false;
            }
            seen.push(byte[0]);
        }
        true
    };
    let reached = tokio::time::timeout(COMMAND_WITHIN, marked).await;
    if reached == Ok(true) {
        return Ok((child, stdout, stdin));
    }
    // give its error output a moment to arrive
    let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    let said = said.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Err(match (reached, said.is_empty()) {
        (_, false) => said,
        (Err(_), true) => "the host did not answer in time".to_string(),
        (Ok(_), true) => "the connection to the host closed".to_string(),
    })
}

/// A channel to the host at the first of `addresses` that answers, all
/// tried at once.
async fn direct(
    addresses: &[std::net::SocketAddr],
    device: &pinrail_channel::Keys,
    host: &pinrail_channel::PublicKey,
) -> Result<
    (
        std::net::SocketAddr,
        pinrail_channel::Channel<tokio::net::tcp::OwnedReadHalf, tokio::net::tcp::OwnedWriteHalf>,
    ),
    String,
> {
    let mut tries = tokio::task::JoinSet::new();
    for &address in addresses {
        let (device, host) = (device.clone(), *host);
        tries.spawn(async move {
            let channel = async {
                let stream = tokio::net::TcpStream::connect(address)
                    .await
                    .map_err(|e| e.to_string())?;
                let _ = stream.set_nodelay(true);
                let (reader, writer) = stream.into_split();
                pinrail_channel::connect(reader, writer, &device, &host)
                    .await
                    .map_err(|e| e.to_string())
            };
            match tokio::time::timeout(DIRECT_WITHIN, channel).await {
                Ok(Ok(channel)) => Ok((address, channel)),
                Ok(Err(error)) => Err(format!("{address}: {error}")),
                Err(_) => Err(format!("{address}: no answer")),
            }
        });
    }
    let mut failures = Vec::new();
    while let Some(joined) = tries.join_next().await {
        match joined {
            Ok(Ok(found)) => return Ok(found),
            Ok(Err(reason)) => failures.push(reason),
            Err(error) => failures.push(error.to_string()),
        }
    }
    if failures.is_empty() {
        failures.push("no address to connect to".to_string());
    }
    Err(failures.join("; "))
}

fn backoff(attempt: u32) -> Duration {
    let base = BACKOFF[(attempt as usize).min(BACKOFF.len() - 1)] as f64;
    let mut byte = [0u8; 1];
    getrandom::fill(&mut byte).expect("the operating system's random numbers");
    let jitter = (f64::from(byte[0]) / 255.0 - 0.5) * 0.4;
    Duration::from_secs_f64(base * (1.0 + jitter))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_usual_frame_is_written_before_the_bulk_frames_waiting_with_it() {
        let (usual, mut usual_rx) = mpsc::unbounded_channel();
        let (bulk, mut bulk_rx) = mpsc::unbounded_channel();
        let frame = |channel: u32| Frame {
            channel,
            kind: kind::DATA,
            payload: vec![0; 4096],
        };
        // an upload's pieces wait, then a keystroke comes
        for _ in 0..3 {
            bulk.send(frame(9)).unwrap();
        }
        usual.send(frame(1)).unwrap();
        drop((usual, bulk));
        let mut written = Vec::new();
        write_frames(&mut written, &mut usual_rx, &mut bulk_rx).await;
        let mut read = written.as_slice();
        let mut channels = Vec::new();
        while let Some(frame) = crate::frame::read_blocking(&mut read).unwrap() {
            channels.push(frame.channel);
        }
        assert_eq!(channels, [1, 9, 9, 9]);
    }

    #[test]
    fn the_backoff_grows_to_a_minute_with_jitter() {
        for (attempt, base) in [(0, 1.0), (3, 8.0), (6, 60.0), (40, 60.0)] {
            let delay = backoff(attempt).as_secs_f64();
            assert!(
                (base * 0.8..=base * 1.2).contains(&delay),
                "{attempt}: {delay}"
            );
        }
    }
}
