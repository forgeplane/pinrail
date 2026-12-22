//! `pinrail-host serve`: takes the lock, listens on the socket, writes the
//! registration, and answers one controller at a time until it is stopped
//! or has been idle too long.
//!
//! This module runs the host's life cycle and its connections. The calls
//! are answered by namespace, in [`host`], [`machine`], [`api`] and
//! [`terminals`].

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::sync::{Notify, mpsc, oneshot};

use crate::environment;
use crate::events::Events;
use crate::frame::{self, CONTROL_CHANNEL, Frame, kind};
use crate::log::Log;
use crate::outbox::Outbox;
use crate::paths::Paths;
use crate::probe::Probe;
use crate::pty::{Exit, SpawnError};
use crate::records::Records;
use crate::registration::Registration;
use crate::terminal::{self, AttachError, Reason, SignalError, Terminal};
use crate::viewers::AttachRequest;

mod api;
mod host;
mod machine;
mod terminals;

/// How long a host with no terminals and no controller waits before it
/// exits.
pub const IDLE_EXIT: Duration = Duration::from_secs(10 * 60);
/// Ended terminals kept, with their final screens, for at most 24 hours.
const KEPT_ENDED: usize = 200;
/// The descriptors the host keeps for each live terminal: its PTY and
/// output ring, as the holder gives them, the files that go with them, and
/// room for the viewers attached to it.
const FILES_PER_TERMINAL: u64 = 8;
/// The descriptors the host keeps for everything but its terminals: its
/// socket, the core's and the CLI's connections, its log and its records.
const FILES_RESERVED: u64 = 128;

/// The most live terminals a host with `open_files` descriptors runs: as
/// many as the descriptors allow, which only the computer bounds.
pub fn terminal_limit(open_files: u64) -> usize {
    (open_files.saturating_sub(FILES_RESERVED) / FILES_PER_TERMINAL) as usize
}

/// The open files this host may have, as it raised its limit at start.
static OPEN_FILES: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
/// The lines of history each terminal keeps.
pub const SCROLLBACK_LINES: usize = 10_000;
/// How long a connection has to send its `hello`.
const HELLO_WITHIN: Duration = Duration::from_secs(10);

pub struct Config {
    pub data_dir: PathBuf,
    pub idle_exit: Duration,
    /// How often the controller hears from an idle host.
    pub ping_every: Duration,
    /// How to start a holder when none runs.
    pub holder: crate::holders::Start,
}

#[derive(Debug)]
pub enum Error {
    /// Another host holds the lock; the process it named, if it did.
    Running(Option<u32>),
    /// The system did not give a boot id, without which a registration
    /// cannot be told from one of an earlier boot.
    NoBootId,
    Io(io::Error),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Running(Some(pid)) => write!(f, "another host is running (process {pid})"),
            Error::Running(None) => write!(f, "another host is running"),
            Error::NoBootId => write!(f, "the system did not give a boot id"),
            Error::Io(error) => write!(f, "{error}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Error::Io(error)
    }
}

/// Runs the host until it is stopped, by `host.stop`, a signal, or being
/// idle for `idle_exit`.
pub fn serve(config: Config) -> Result<(), Error> {
    let paths = Paths::new(&config.data_dir);
    paths.create()?;
    let _lock = take_lock(&paths)?;
    let _ = OPEN_FILES.set(crate::sys::raise_open_files(8_192));
    let boot_id = crate::boot_id().ok_or(Error::NoBootId)?;
    let log = Log::open(&paths.log());
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(run(
        &paths,
        boot_id,
        &log,
        config.idle_exit,
        config.ping_every,
        config.holder,
    ));
    let _ = fs::remove_file(paths.registration());
    crate::net::remove(&paths.socket());
    match &result {
        Ok(reason) => log.line(&format!("stopped: {reason}")),
        Err(error) => log.line(&format!("failed: {error}")),
    }
    result.map(|_| ()).map_err(Error::Io)
}

/// Takes `host.lock` and writes this process's id into it. The system
/// releases the lock when the process ends, however it ends.
fn take_lock(paths: &Paths) -> Result<File, Error> {
    let mut file = crate::private(
        OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false),
    )
    .open(paths.lock())?;
    match file.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            // Windows lets no one else read a locked file: there the
            // running host's registration says which process it is
            let pid = fs::read_to_string(paths.lock())
                .ok()
                .and_then(|s| s.trim().parse().ok())
                .or_else(|| Registration::read(&paths.registration()).map(|r| r.pid));
            return Err(Error::Running(pid));
        }
        Err(TryLockError::Error(error)) => return Err(error.into()),
    }
    file.set_len(0)?;
    file.write_all(std::process::id().to_string().as_bytes())?;
    Ok(file)
}

/// What every connection shares.
struct Shared {
    secret: String,
    instance: String,
    boot_id: String,
    started_at: String,
    /// The connection that is the controller.
    controller: Mutex<Option<Controller>>,
    /// Since when the host has had no controller.
    idle_since: Mutex<Option<Instant>>,
    stop: Notify,
    ping_every: Duration,
    terminals: Mutex<BTreeMap<String, Terminal>>,
    /// The exits holders reported for terminals not in `terminals` yet: a
    /// program can end before the spawn that started it adds its terminal.
    /// Kept under the lock of `terminals`.
    early_exits: Mutex<BTreeMap<String, Exit>>,
    /// The terminals spawned as ephemeral, such as a login's, which are
    /// forgotten as soon as their exit is reported rather than kept with
    /// their final screens. Kept under the lock of `terminals`.
    ephemeral: Mutex<BTreeSet<String>>,
    context: terminal::Context,
    probe: Probe,
    /// The holders that keep the terminals' PTYs open.
    holders: Arc<crate::holders::Holders>,
    /// Where a host that hands its terminals over writes their screens.
    hand_over_dir: PathBuf,
    /// `host.log`, for what adoption found.
    log: Log,
    /// The data folder and the host's folder in it, for the forwarder.
    paths: Paths,
    /// The forwarder of the `pinrail` command, once a core on another
    /// computer started it.
    forwarder: std::sync::OnceLock<Arc<crate::forward::Forwarder>>,
    /// Held while the forwarder starts, so that it starts once.
    starting_forwarder: Mutex<()>,
    /// The direct connections from paired devices.
    direct: Arc<crate::direct::Direct>,
    /// Where `host.direct` sends new settings, for the task that listens.
    listen_as: mpsc::UnboundedSender<DirectChange>,
    /// The pairing by code, from `host.pair_code` to `host.pair_answer`.
    pairing: Arc<crate::code_pairing::CodePairing>,
    /// The pairing that runs, and the direct settings from before it, to
    /// listen on again if it pairs no device.
    restore: Mutex<Option<(u64, Option<crate::direct::Settings>)>>,
}

/// New settings for direct connections, and where to send what came of
/// them: the addresses listened on.
type DirectChange = (
    crate::direct::Settings,
    oneshot::Sender<Result<Vec<std::net::SocketAddr>, String>>,
);

/// The snapshot formats this host reads, best first: the binary snapshot
/// of its own libghostty-vt build, then the `vt` paint any build reads.
/// The launcher asks a new host for them before the old one hands over.
pub fn snapshot_formats() -> Vec<String> {
    vec![
        format!("ghostty-bin;vt-{}", pinrail_screen::ghostty::version()),
        "vt".to_string(),
    ]
}

async fn run(
    paths: &Paths,
    boot_id: String,
    log: &Log,
    idle_exit: Duration,
    ping_every: Duration,
    holder: crate::holders::Start,
) -> io::Result<String> {
    let socket = paths.socket();
    let (exits, mut exited) = tokio::sync::mpsc::unbounded_channel();
    // the lock is ours, so a socket left here is from a host that ended
    let mut listener = crate::net::AsyncListener::bind(&socket)?;
    let (listen_as, mut changes) = mpsc::unbounded_channel::<DirectChange>();
    let pairing = Arc::new(crate::code_pairing::CodePairing::new(paths.clone()));
    let shared = Arc::new(Shared {
        secret: crate::random_hex(32),
        instance: crate::random_hex(8),
        boot_id,
        started_at: crate::now(),
        controller: Mutex::new(None),
        idle_since: Mutex::new(Some(Instant::now())),
        stop: Notify::new(),
        ping_every,
        terminals: Mutex::new(BTreeMap::new()),
        early_exits: Mutex::new(BTreeMap::new()),
        ephemeral: Mutex::new(BTreeSet::new()),
        probe: Probe::default(),
        context: terminal::Context {
            events: Arc::new(Events::default().logging_to(Log::open(&paths.log()))),
            records: Arc::new(Records::open(paths.host_dir.join("terminals.json"))),
            screens: paths.host_dir.join("screens"),
            controlled: Arc::new(AtomicBool::new(false)),
        },
        holders: Arc::new(crate::holders::Holders::new(paths.clone(), holder, exits)),
        hand_over_dir: paths.host_dir.join("handover"),
        log: Log::open(&paths.log()),
        paths: paths.clone(),
        forwarder: std::sync::OnceLock::new(),
        starting_forwarder: Mutex::new(()),
        direct: crate::direct::Direct::new(paths.clone(), pairing.clone()),
        listen_as,
        pairing,
        restore: Mutex::default(),
    });
    Registration {
        pid: std::process::id(),
        started_at: shared.started_at.clone(),
        boot_id: shared.boot_id.clone(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        protocol: crate::GENERATION,
        features: vec![],
        socket: socket.clone(),
        secret: shared.secret.clone(),
        build: std::env::current_exe()
            .ok()
            .and_then(|exe| crate::launch::build_of(&exe).ok()),
    }
    .write(&paths.registration())?;
    log.line(&format!(
        "started: process {}, socket {}",
        std::process::id(),
        socket.display()
    ));
    let records = shared.context.records.clone();
    tokio::spawn(async move { records.writer().await });
    // the terminals the holders kept while no host ran
    let adopting = shared.clone();
    tokio::task::spawn_blocking(move || adopt(&adopting))
        .await
        .map_err(io::Error::other)?;
    shared.forget_earlier();
    // the exits the holders report, to their terminals
    let exits_to = shared.clone();
    tokio::spawn(async move {
        while let Some((_, terminal, exit)) = exited.recv().await {
            let terminals = exits_to.terminals.lock().unwrap_or_else(|e| e.into_inner());
            match terminals.get(&terminal) {
                Some(terminal) => terminal.exited(exit),
                None => {
                    exits_to
                        .early_exits
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .insert(terminal, exit);
                }
            }
        }
    });
    // the addresses the person chose, kept from before
    if let Some(settings) = shared.direct.kept()
        && let Err(error) = listen(&shared, &settings).await
    {
        log.line(&format!("direct connections: {error}"));
    }
    for (address, error) in shared.direct.unavailable() {
        log.line(&format!(
            "direct connections: {address}: {error}; retrying every {} s",
            DIRECT_RETRY_EVERY.as_secs()
        ));
    }
    let retrying = shared.clone();
    tokio::spawn(async move {
        let mut every = tokio::time::interval(DIRECT_RETRY_EVERY);
        loop {
            every.tick().await;
            retrying.direct.retry(accepted(&retrying)).await;
        }
    });
    let listening = shared.clone();
    tokio::spawn(async move {
        while let Some((settings, done)) = changes.recv().await {
            let _ = done.send(listen(&listening, &settings).await);
        }
    });
    let sweeping = shared.clone();
    tokio::spawn(async move {
        let mut every = tokio::time::interval(DIRECT_SWEEP_EVERY);
        loop {
            every.tick().await;
            sweeping.direct.sweep();
        }
    });
    let mut stops = Stops::new()?;
    let mut tick = tokio::time::interval(idle_exit.min(Duration::from_secs(1)));
    let reason = loop {
        tokio::select! {
            accepted = listener.accept() => {
                if let Ok(stream) = accepted {
                    let (reader, writer) = crate::net::split(stream);
                    let id = CONNECTIONS.fetch_add(1, Ordering::Relaxed);
                    tokio::spawn(connection(reader, writer, id, shared.clone(), None));
                }
            }
            () = shared.stop.notified() => break "host.stop",
            reason = stops.recv() => break reason,
            _ = tick.tick() => {
                shared.prune();
                let idle = *shared.idle_since.lock().unwrap_or_else(|e| e.into_inner());
                // a host with direct addresses waits for their connections,
                // also while it cannot listen on them yet, and one that
                // pairs by code waits for the device
                if shared.live_terminals() == 0
                    && !shared.direct.wanted()
                    && !shared.pairing.running()
                    && idle.is_some_and(|since| since.elapsed() >= idle_exit)
                {
                    break "idle";
                }
            }
        }
    };
    // the writer is at most a second behind, and stops with the host
    let _ = shared.context.records.write();
    Ok(reason.to_string())
}

/// What stops the host from outside: SIGTERM and SIGINT on Unix; on
/// Windows, Ctrl+C and Ctrl+Break, for a host run in a console.
struct Stops {
    #[cfg(unix)]
    terminate: tokio::signal::unix::Signal,
    #[cfg(unix)]
    interrupt: tokio::signal::unix::Signal,
    #[cfg(windows)]
    interrupt: tokio::signal::windows::CtrlC,
    #[cfg(windows)]
    brk: tokio::signal::windows::CtrlBreak,
}

impl Stops {
    fn new() -> io::Result<Self> {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{SignalKind, signal};
            Ok(Stops {
                terminate: signal(SignalKind::terminate())?,
                interrupt: signal(SignalKind::interrupt())?,
            })
        }
        #[cfg(windows)]
        {
            Ok(Stops {
                interrupt: tokio::signal::windows::ctrl_c()?,
                brk: tokio::signal::windows::ctrl_break()?,
            })
        }
    }

    /// The next one, by name.
    async fn recv(&mut self) -> &'static str {
        #[cfg(unix)]
        {
            tokio::select! {
                _ = self.terminate.recv() => "SIGTERM",
                _ = self.interrupt.recv() => "SIGINT",
            }
        }
        #[cfg(windows)]
        {
            tokio::select! {
                _ = self.interrupt.recv() => "Ctrl+C",
                _ = self.brk.recv() => "Ctrl+Break",
            }
        }
    }
}

/// Takes back the terminals the holders keep. A terminal with a record
/// gets a screen at the PTY's size, rebuilt from its output ring with
/// replies and signals discarded, since they are old; the program is then
/// asked to redraw, as the ring may begin in the middle of a screen it has
/// since changed. A terminal without a record, or whose record says it
/// ended, belongs to no host any more: it is stopped and forgotten.
fn adopt(shared: &Arc<Shared>) {
    for kept in shared.holders.adopt() {
        let crate::holders::Kept {
            holder,
            terminal: id,
            spawned,
            ring,
            exit,
        } = kept;
        let record = shared
            .context
            .records
            .get(&id)
            .filter(|r| r["ended_at"].is_null());
        let Some(record) = record else {
            let _ = crate::pty::signal(&spawned.master, spawned.pid, crate::pty::SIGKILL);
            shared.holders.forget(&holder, &id);
            continue;
        };
        let (cols, rows) = crate::pty::size(&spawned.master).unwrap_or((80, 24));
        let ring = ring.and_then(|fd| crate::ring::SharedRing::open(fd).ok());
        // after an update, the screen the previous host handed over;
        // after a crash, the output ring
        let handed = read_hand_over(&shared.hand_over_dir.join(format!("{id}.handover")));
        let restored = handed
            .as_ref()
            .and_then(|h| restore(h, (cols, rows)).map(|screen| (screen, h)));
        let (screen, last_input_at, held) = match restored {
            Some((screen, h)) => {
                shared
                    .log
                    .line(&format!("adopted {id} from a hand-over in {}", h.format));
                (screen, h.last_input_at.clone(), h.held.clone())
            }
            None => {
                let Ok(mut screen) = terminal::screen(cols, rows, SCROLLBACK_LINES) else {
                    continue;
                };
                if let Some(ring) = &ring {
                    let (mut replies, mut signals) = (Vec::new(), Vec::new());
                    screen.feed(&ring.read(), &mut replies, &mut signals);
                }
                // a different size, then the size again: the program redraws
                let _ = crate::pty::resize(&spawned.master, cols.saturating_sub(1).max(1), rows);
                let _ = crate::pty::resize(&spawned.master, cols, rows);
                (screen, None, Vec::new())
            }
        };
        let labels = record["labels"].clone();
        if record["ephemeral"] == true {
            shared
                .ephemeral
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(id.clone());
        }
        let forget = {
            let (holders, holder, id) = (shared.holders.clone(), holder.clone(), id.clone());
            Box::new(move || holders.forget(&holder, &id))
        };
        let Ok(terminal) = Terminal::start(
            id.clone(),
            spawned,
            labels,
            (cols, rows),
            screen,
            shared.context.clone(),
            terminal::Holding { forget, ring, held },
        ) else {
            continue;
        };
        terminal.adopted_with(last_input_at);
        if let Some(exit) = exit {
            terminal.exited(exit);
        }
        shared
            .terminals
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, terminal);
    }
}

/// A screen a previous host handed over.
struct HandedOver {
    format: String,
    last_input_at: Option<String>,
    held: Vec<u8>,
    bytes: Vec<u8>,
}

/// Reads a hand-over file and deletes it before anything uses it, so that
/// a host that crashes while it restores the screen never leaves a stale
/// one for the next.
fn read_hand_over(file: &Path) -> Option<HandedOver> {
    let content = fs::read(file).ok()?;
    let _ = fs::remove_file(file);
    let newline = content.iter().position(|&b| b == b'\n')?;
    let header: Value = serde_json::from_slice(&content[..newline]).ok()?;
    Some(HandedOver {
        format: header["format"].as_str()?.to_string(),
        last_input_at: header["last_input_at"].as_str().map(str::to_string),
        held: header["held"]
            .as_array()
            .map(|b| {
                b.iter()
                    .filter_map(|v| v.as_u64().map(|n| n as u8))
                    .collect()
            })
            .unwrap_or_default(),
        bytes: content[newline + 1..].to_vec(),
    })
}

/// The screen a hand-over describes, with replies and signals discarded,
/// or `None` when it cannot be restored and the ring has to do.
fn restore(
    handed: &HandedOver,
    (cols, rows): (u16, u16),
) -> Option<Box<dyn pinrail_screen::Screen>> {
    if handed.format == "vt" {
        let mut screen = terminal::screen(cols, rows, SCROLLBACK_LINES).ok()?;
        let (mut replies, mut signals) = (Vec::new(), Vec::new());
        screen.feed(&handed.bytes, &mut replies, &mut signals);
        return Some(screen);
    }
    let screen =
        pinrail_screen::ghostty::Terminal::restore(&handed.bytes, SCROLLBACK_LINES).ok()?;
    Some(Box::new(screen))
}

/// How long a closing connection's queued frames get to go out.
const FLUSH_WITHIN: Duration = Duration::from_secs(5);

/// The connection that is the controller.
struct Controller {
    /// The connection's id.
    id: u64,
    /// The id of the link that said hello on it.
    link: Option<String>,
    /// What the computer of the link is called, if it said.
    name: Option<String>,
    /// Since when that link has controlled the host.
    since: String,
    /// Tells the connection that it was replaced, and by whom when
    /// another link took the host, as [`Shared::holder`] gives it.
    replaced: oneshot::Sender<Option<Value>>,
}

/// How long a replaced controller's connection gets to answer the calls it
/// was sent before it closes.
const REPLACED_ANSWER_WITHIN: Duration = Duration::from_secs(15);

/// The calls a connection is answering, each in a task of its own.
#[derive(Default)]
struct InFlight {
    count: std::sync::atomic::AtomicUsize,
    done: Notify,
}

impl InFlight {
    /// Counts a call until the guard it gives is dropped.
    fn start(self: &Arc<Self>) -> Answering {
        self.count.fetch_add(1, Ordering::SeqCst);
        Answering(self.clone())
    }

    /// Waits until no call is being answered.
    async fn none(&self) {
        loop {
            let done = self.done.notified();
            tokio::pin!(done);
            done.as_mut().enable();
            if self.count.load(Ordering::SeqCst) == 0 {
                return;
            }
            done.await;
        }
    }
}

/// A call being answered, from [`InFlight::start`].
struct Answering(Arc<InFlight>);

impl Drop for Answering {
    fn drop(&mut self) {
        self.0.count.fetch_sub(1, Ordering::SeqCst);
        self.0.done.notify_waiters();
    }
}
/// How often the controller hears from an idle host.
pub const PING_EVERY: Duration = Duration::from_secs(15);

/// How often the direct connections are checked against the paired
/// devices, for a device removed with `pinrail-host unpair`.
const DIRECT_SWEEP_EVERY: Duration = Duration::from_secs(2);

/// How often the host tries again to listen on the kept addresses it could
/// not listen on, such as one whose interface was not up at start.
const DIRECT_RETRY_EVERY: Duration = Duration::from_secs(3);

/// The ids of the connections, local and direct.
static CONNECTIONS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// Listens for direct connections as `settings` says, and serves each that
/// passes its handshake.
async fn listen(
    shared: &Arc<Shared>,
    settings: &crate::direct::Settings,
) -> Result<Vec<std::net::SocketAddr>, String> {
    shared.direct.listen(settings, accepted(shared)).await
}

/// Serves a direct connection that passed its handshake.
fn accepted(shared: &Arc<Shared>) -> Arc<dyn Fn(crate::direct::Accepted) + Send + Sync> {
    let serving = shared.clone();
    Arc::new(move |accepted: crate::direct::Accepted| {
        let id = CONNECTIONS.fetch_add(1, Ordering::Relaxed);
        let shared = serving.clone();
        tokio::spawn(async move {
            let crate::direct::Accepted {
                reader,
                writer,
                closing,
                open,
            } = accepted;
            connection(reader, writer, id, shared, Some(closing)).await;
            drop(open);
        });
    })
}

/// One connection: its `hello`, then JSON-RPC calls on channel 0, each
/// answered by a task of its own, until it closes, is replaced, overflows
/// or stops the host. A direct connection, which `closing` closes, proved
/// its device in its handshake, and its hello needs no secret.
async fn connection<R, W>(
    reader: R,
    writer: W,
    id: u64,
    shared: Arc<Shared>,
    closing: Option<Arc<Notify>>,
) where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
    W: tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    // the loop below reads in a select!, where a read can be dropped
    let mut reader = frame::FrameReader::new(reader);
    let Ok(Ok(Some(first))) = tokio::time::timeout(HELLO_WITHIN, reader.next()).await else {
        return;
    };
    let secret = closing.is_none().then_some(shared.secret.as_str());
    let Some(Hello {
        id: call_id,
        observes,
        link,
        name,
        take_over,
    }) = hello_id(&first, secret)
    else {
        return;
    };
    // another computer's link that is connected keeps the host, unless
    // this one asks to take it over
    if !observes && !take_over && in_use_by_another(&shared, link.as_deref()) {
        // an app up to 0.8.1 takes any answer but a hello's for a host it
        // cannot work with, and does not try again; when the connection
        // closes without one, it tries again after longer and longer waits
        if link.as_deref() == Some(UNNAMED_LINK) {
            return;
        }
        let mut writer = writer;
        let mut refused = error(
            call_id,
            -32000,
            crate::IN_USE,
            "another computer uses this host",
        );
        refused["error"]["data"]["by"] = shared.holder();
        let _ = frame::write(&mut writer, &Frame::json(&refused)).await;
        return;
    }
    let compressed = serde_json::from_slice::<Value>(&first.payload)
        .is_ok_and(|hello| crate::compress::listed(&hello["params"]));
    let (reader, rest) = reader.into_parts();
    let reader = tokio::io::AsyncReadExt::chain(std::io::Cursor::new(rest), reader);
    let (reader, writer): (crate::compress::Reader, crate::compress::Writer) = if compressed {
        // the reply to the hello goes as it is, and what follows it
        // compressed
        let mut writer = writer;
        let reply = result(call_id.clone(), hello_result(&shared, true));
        if frame::write(&mut writer, &Frame::json(&reply))
            .await
            .is_err()
        {
            return;
        }
        (
            crate::compress::reader(reader),
            crate::compress::writer(writer),
        )
    } else {
        (Box::new(reader), Box::new(writer))
    };
    let mut reader = frame::FrameReader::new(reader);
    let (out, mut writer) = Outbox::new(writer);
    // an observer, such as `pinrail-host status`, leaves the controller
    // connected
    let (replace, mut replaced) = oneshot::channel::<Option<Value>>();
    // an observer keeps the sender, so that it is never told it was replaced
    let mut _replace = Some(replace);
    if !observes {
        let previous = {
            let mut controller = shared.controller.lock().unwrap_or_else(|e| e.into_inner());
            // a link that only moved to another connection keeps its time
            let since = controller
                .as_ref()
                .filter(|c| c.link.is_some() && c.link == link)
                .map_or_else(crate::now, |c| c.since.clone());
            controller.replace(Controller {
                id,
                link: link.clone(),
                name,
                since,
                replaced: _replace.take().expect("not taken yet"),
            })
        };
        if let Some(previous) = previous {
            // the same link on a better route, or another computer's link;
            // a controller that names no link, as an upgrade's or a stop's,
            // is neither, and the link it replaces connects again
            let other = previous.link.is_some() && link.is_some() && previous.link != link;
            let _ = previous.replaced.send(other.then(|| shared.holder()));
        }
        *shared.idle_since.lock().unwrap_or_else(|e| e.into_inner()) = None;
        shared.context.controlled.store(true, Ordering::Relaxed);
        if let Some(forwarder) = shared.forwarder.get() {
            forwarder.new_controller(link.as_deref());
        }
    }
    if !compressed {
        out.reply(&result(call_id, hello_result(&shared, false)));
    }
    let (stopping, mut stop_asked) = mpsc::unbounded_channel::<()>();
    let mut ping = tokio::time::interval_at(
        tokio::time::Instant::now() + shared.ping_every,
        shared.ping_every,
    );
    let mut stop = false;
    let mut overflowed = false;
    let in_flight = Arc::new(InFlight::default());
    let closing_direct = closing.is_some();
    // when a replaced controller's connection closes, once it has answered
    // the calls it was sent
    let mut replaced_until: Option<tokio::time::Instant> = None;
    // the computer whose link replaced it, when another's did
    let mut taken_over: Option<Value> = None;
    // this connection's terminal channels, and the terminal of each
    let channels: Arc<Mutex<BTreeMap<u32, String>>> = Arc::default();
    let next_channel = Arc::new(std::sync::atomic::AtomicU32::new(1));
    loop {
        tokio::select! {
            () = async {
                match &closing {
                    Some(closing) => closing.notified().await,
                    None => std::future::pending().await,
                }
            } => {
                out.frame(Frame {
                    channel: CONTROL_CHANNEL,
                    kind: kind::CLOSE,
                    payload: json!({ "reason": crate::UNPAIRED }).to_string().into_bytes(),
                });
                break;
            }
            // the new controller takes the events; this connection answers
            // the calls it was sent, as the link that moved to a better
            // route waits for them, then closes
            other = &mut replaced, if replaced_until.is_none() => {
                shared.context.events.unsubscribe(id);
                replaced_until = Some(tokio::time::Instant::now() + REPLACED_ANSWER_WITHIN);
                taken_over = other.unwrap_or(None);
                // the requests forwarded to this computer, which will not
                // answer them now
                if taken_over.is_some() && let Some(forwarder) = shared.forwarder.get() {
                    forwarder.core_gone();
                }
            }
            () = async {
                let until = replaced_until.expect("replaced");
                let _ = tokio::time::timeout_at(until, in_flight.none()).await;
            }, if replaced_until.is_some() => {
                let close = match &taken_over {
                    Some(by) => json!({ "reason": crate::TAKEN_OVER, "by": by }),
                    None => json!({ "reason": "replaced" }),
                };
                out.frame(Frame {
                    channel: CONTROL_CHANNEL,
                    kind: kind::CLOSE,
                    payload: close.to_string().into_bytes(),
                });
                break;
            }
            () = out.overflowed() => {
                shared.log.line(&format!("connection {id} closed: it read none of its replies"));
                overflowed = true;
                break;
            }
            Some(()) = stop_asked.recv() => {
                stop = true;
                break;
            }
            _ = ping.tick() => {
                out.frame(Frame::json(&json!({"jsonrpc": "2.0", "method": "ping"})));
            }
            read = reader.next() => match read {
                Ok(Some(frame)) if frame.channel == CONTROL_CHANNEL && frame.kind == kind::DATA => {
                    // answered in order with the events that follow it
                    if subscribe(&frame.payload, id, &out, &shared) {
                        continue;
                    }
                    let attached = terminals::attach(
                        &frame.payload,
                        id,
                        &out,
                        &shared,
                        &channels,
                        &next_channel,
                    );
                    if attached {
                        continue;
                    }
                    let (out, shared, stopping) = (out.clone(), shared.clone(), stopping.clone());
                    let answering = in_flight.start();
                    tokio::spawn(async move {
                        let _answering = answering;
                        let caller = Caller { id, direct: closing_direct };
                        let (reply, stops) = answer(&frame.payload, &shared, caller).await;
                        if let Some(reply) = reply {
                            out.reply(&reply);
                        }
                        // a connection that has ended no longer stops
                        // the host, so this task does
                        if stops && stopping.send(()).is_err() {
                            shared.stop.notify_one();
                        }
                    });
                }
                // a frame on a terminal channel, for its terminal's actor
                Ok(Some(frame)) => {
                    let terminal = channels
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .get(&frame.channel)
                        .cloned();
                    if let Some(terminal) = terminal {
                        let channel = frame.channel;
                        let closing = frame.kind == kind::CLOSE;
                        if let Some(t) = shared.terminals.lock().unwrap_or_else(|e| e.into_inner()).get(&terminal) {
                            t.channel((id, channel), frame);
                        }
                        if closing {
                            channels.lock().unwrap_or_else(|e| e.into_inner()).remove(&channel);
                        }
                    }
                }
                Ok(None) | Err(_) => break,
            }
        }
    }
    // a stop answered as the connection ended, which the loop did not
    // read; one answered later finds this end closed
    stop_asked.close();
    stop |= stop_asked.try_recv().is_ok();
    // a pairing whose pair-code went away, as with Ctrl+C, ends
    shared.pairing.end_owned(id);
    shared.context.events.unsubscribe(id);
    // the requests the core that went away was to answer; a link that
    // moved to a better route answers them on its new connection, which
    // may not have subscribed yet
    let moved = replaced_until.is_some() && taken_over.is_none();
    if !moved
        && !shared.context.events.subscribed()
        && let Some(forwarder) = shared.forwarder.get()
    {
        forwarder.core_gone();
    }
    {
        let terminals = shared.terminals.lock().unwrap_or_else(|e| e.into_inner());
        for (channel, terminal) in channels.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            if let Some(t) = terminals.get(terminal) {
                t.detach((id, *channel));
            }
        }
    }
    drop(out);
    // a connection that reads nothing is closed at once; otherwise what is
    // queued, such as a stop's reply, gets a few seconds to go out
    let flushed = !overflowed
        && tokio::time::timeout(FLUSH_WITHIN, &mut writer)
            .await
            .is_ok();
    if !flushed {
        writer.abort();
    }
    {
        let mut controller = shared.controller.lock().unwrap_or_else(|e| e.into_inner());
        if controller.as_ref().is_some_and(|c| c.id == id) {
            *controller = None;
            *shared.idle_since.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
            shared.context.controlled.store(false, Ordering::Relaxed);
        }
    }
    if stop {
        shared.stop.notify_one();
    }
}

/// A `hello` call: its id, whether the client only observes rather than
/// taking control, and the id of the link that sent it.
struct Hello {
    id: Value,
    observes: bool,
    link: Option<String>,
    /// What the computer that sent it is called.
    name: Option<String>,
    /// Takes the host from another computer's link that is connected.
    take_over: bool,
}

/// The link id given to the apps up to 0.8.1, which send none.
const UNNAMED_LINK: &str = "";

impl Shared {
    /// The link id of the controller, while one that names its link is
    /// connected.
    pub(super) fn controller_link(&self) -> Option<String> {
        self.controller
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .and_then(|c| c.link.clone())
    }

    /// Whether a computer's link controls the host, as opposed to no
    /// controller or a maintenance connection, such as an upgrade's.
    pub(super) fn controlled_by_a_link(&self) -> bool {
        self.controller
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|c| c.link.is_some())
    }

    /// The computer that uses the host, for another one that finds it in
    /// use or loses it: its `name`, or null when it did not say, `since`
    /// when, and how many `agents` run on the host.
    fn holder(&self) -> Value {
        let agents = self
            .terminals
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(Terminal::info)
            .filter(|t| t.ended_at.is_none() && t.labels.get("run").is_some())
            .count();
        let controller = self.controller.lock().unwrap_or_else(|e| e.into_inner());
        json!({
            "name": controller.as_ref().and_then(|c| c.name.as_deref()),
            "since": controller.as_ref().map(|c| c.since.as_str()),
            "agents": agents,
        })
    }
}

/// Whether a controller of another link is connected: both name their
/// link, and the links differ. A controller that names none, such as
/// `pinrail-host stop`, neither keeps the host nor is kept from it.
fn in_use_by_another(shared: &Shared, link: Option<&str>) -> bool {
    let Some(link) = link else {
        return false;
    };
    shared
        .controller
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|c| c.link.as_deref())
        .is_some_and(|previous| previous != link)
}

/// The `hello` call on channel 0 with the right secret, or with none when
/// `secret` is `None`.
fn hello_id(frame: &Frame, secret: Option<&str>) -> Option<Hello> {
    if frame.channel != CONTROL_CHANNEL || frame.kind != kind::DATA {
        return None;
    }
    let message: Value = serde_json::from_slice(&frame.payload).ok()?;
    if message.get("method")?.as_str()? != "hello" {
        return None;
    }
    let params = message.get("params")?;
    // an app of another generation learns from the answer that it cannot
    // work with this host, and leaves it: it is not given the host meanwhile
    let other_generation = params
        .get("generation")
        .and_then(Value::as_u64)
        .is_some_and(|theirs| theirs != u64::from(crate::GENERATION));
    let observes = params.get("observe").and_then(Value::as_bool) == Some(true) || other_generation;
    if let Some(secret) = secret {
        let given = params.get("secret")?.as_str()?;
        if !same(given.as_bytes(), secret.as_bytes()) {
            return None;
        }
    }
    let link = params
        .get("link")
        .and_then(Value::as_str)
        .map(str::to_string);
    // an app that names no link is one up to 0.8.1, and another computer's
    // as much as one that does; the host's own commands name none either
    let app = params
        .get("client")
        .and_then(Value::as_str)
        .is_some_and(|client| client.starts_with("pinrail-core/"));
    let link = link.or_else(|| app.then(|| UNNAMED_LINK.to_string()));
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .map(|name| name.chars().filter(|c| !c.is_control()).take(100).collect());
    let take_over = params.get("take_over").and_then(Value::as_bool) == Some(true);
    message.get("id").cloned().map(|id| Hello {
        id,
        observes,
        link,
        name,
        take_over,
    })
}

/// Compares in time that does not depend on where the inputs differ.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The reply to a hello, which lists compression when the link is to be
/// compressed.
fn hello_result(shared: &Shared, compressed: bool) -> Value {
    let mut features = vec!["api", "shell"];
    if compressed {
        features.push(crate::compress::FEATURE);
    }
    json!({
        "host": crate::name(),
        "generation": crate::GENERATION,
        "boot_id": shared.boot_id,
        "features": features,
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        // Windows names them in USERPROFILE and USERNAME; HOME and USER
        // are Git Bash's
        "home": std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .unwrap_or_default(),
        "user": std::env::var("USER")
            .or_else(|_| std::env::var("USERNAME"))
            .unwrap_or_default(),
        "instance": shared.instance,
        "time": crate::now(),
    })
}

/// The connection a call came on.
#[derive(Clone, Copy)]
struct Caller {
    id: u64,
    /// Whether it is a direct connection from a paired device, rather than
    /// one on this machine's socket.
    direct: bool,
}

/// The reply to a JSON-RPC message, if it is a call, and whether the host
/// stops after sending it.
async fn answer(payload: &[u8], shared: &Arc<Shared>, caller: Caller) -> (Option<Value>, bool) {
    let Ok(message) = serde_json::from_slice::<Value>(payload) else {
        return (
            Some(error(Value::Null, -32700, "invalid", "not JSON")),
            false,
        );
    };
    // a notification has no id and gets no reply
    let Some(id) = message.get("id").cloned() else {
        return (None, false);
    };
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    // only what the protocol's schema lists, so that the schema is whole
    if !crate::protocol::METHODS.iter().any(|m| m.name == method) {
        return (
            Some(error(
                id,
                -32601,
                "unsupported",
                &format!("no method {method:?}"),
            )),
            false,
        );
    }
    // pairing by code is for the person at this machine
    if caller.direct && method.starts_with("host.pair_") {
        return (
            Some(error(
                id,
                -32601,
                "refused",
                "pairing by code is only for this machine",
            )),
            false,
        );
    }
    match method {
        "hello" => (
            Some(error(
                id,
                -32000,
                "invalid",
                "this connection already said hello",
            )),
            false,
        ),
        m if m.starts_with("host.") => host::answer(m, id, &message, shared, &caller).await,
        m if m.starts_with("terminal.") => {
            terminals::answer(m, id, &message, shared, &caller).await
        }
        m if m.starts_with("api.") => api::answer(m, id, &message, shared, &caller).await,
        m => machine::answer(m, id, &message, shared, &caller).await,
    }
}

/// The data folder: the host's folder is `host` in it.
fn data_dir(shared: &Shared) -> PathBuf {
    shared
        .paths
        .host_dir
        .parent()
        .unwrap_or(&shared.paths.host_dir)
        .to_path_buf()
}

/// The forwarder, started the first time a core asks for it.
fn forwarder(shared: &Shared) -> io::Result<Arc<crate::forward::Forwarder>> {
    // a second start would listen on another port and write it to
    // server.json, while the cores send their replies to the first
    let _starting = shared
        .starting_forwarder
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(forwarder) = shared.forwarder.get() {
        return Ok(forwarder.clone());
    }
    let started = crate::forward::Forwarder::start(
        // the host's folder is `host` in the data folder
        shared
            .paths
            .host_dir
            .parent()
            .unwrap_or(&shared.paths.host_dir),
        &shared.paths.host_dir,
        shared.context.events.clone(),
        &shared.instance,
    )?;
    Ok(shared.forwarder.get_or_init(|| started).clone())
}

/// A call's params, or an empty object.
fn params(message: &Value) -> &Value {
    static EMPTY: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| json!({}));
    message.get("params").unwrap_or(&EMPTY)
}

/// A method's failure: its `data.code` and message.
struct Failure(&'static str, String);

fn reply(id: Value, outcome: Result<Value, Failure>) -> Value {
    match outcome {
        Ok(value) => result(id, value),
        Err(Failure(code, message)) => error(id, -32000, code, &message),
    }
}

impl Shared {
    /// Adds a spawned terminal, with the exit its holder reported before
    /// it was added, if any.
    fn add_terminal(&self, id: String, terminal: Terminal) {
        let mut terminals = self.terminals.lock().unwrap_or_else(|e| e.into_inner());
        let early = self
            .early_exits
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
        if let Some(exit) = early {
            terminal.exited(exit);
        }
        terminals.insert(id, terminal);
    }

    /// Hands every live terminal over to the next host, which finds the
    /// screens in `<data dir>/host/handover/`. The programs keep running
    /// in their holders.
    async fn hand_over(&self, formats: &[String]) {
        let answers: Vec<_> = {
            let terminals = self.terminals.lock().unwrap_or_else(|e| e.into_inner());
            terminals
                .iter()
                .filter(|(_, t)| t.info().ended_at.is_none())
                .map(|(id, t)| {
                    t.hand_over(
                        self.hand_over_dir.join(format!("{id}.handover")),
                        formats.to_vec(),
                    )
                })
                .collect()
        };
        answered_within(answers, Duration::from_secs(5)).await;
    }

    /// Stops every live terminal as the host shuts down, and waits until
    /// they have ended.
    async fn stop_all(&self) {
        {
            let terminals = self.terminals.lock().unwrap_or_else(|e| e.into_inner());
            for terminal in terminals.values() {
                let _ = terminal.stop(Duration::from_millis(2_000), Reason::HostShutdown);
            }
        }
        // until each has recorded its exit and sent the event, which is
        // a moment after it stops being live: the host exits next
        let reported = || {
            self.terminals
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .values()
                .all(Terminal::exit_reported)
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        while !reported() && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Forgets the terminals earlier hosts ended, by the rule `prune`
    /// applies to this host's own, and the final screens no record names.
    /// The host exits when idle, so these would otherwise stay for good.
    fn forget_earlier(&self) {
        let held: BTreeSet<String> = self
            .terminals
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .keys()
            .cloned()
            .collect();
        let records = &self.context.records;
        // those a host stopped or lost without recording it ended now, as
        // far as anyone can tell
        records.end_lost(|id| held.contains(id), &crate::now());
        for id in records.forget_ended(|id| held.contains(id), &prune_cutoff(), KEPT_ENDED) {
            let _ = fs::remove_file(self.context.screens.join(format!("{id}.snap")));
        }
        let Ok(screens) = fs::read_dir(&self.context.screens) else {
            return;
        };
        for entry in screens.flatten() {
            let name = entry.file_name();
            let Some(id) = name.to_str().and_then(|n| n.strip_suffix(".snap")) else {
                continue;
            };
            if !records.has(id) && !held.contains(id) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    /// Forgets ended terminals beyond the newest 200 or older than 24
    /// hours, with their final screens, and the ephemeral terminals whose
    /// exit is reported.
    fn prune(&self) {
        let mut terminals = self.terminals.lock().unwrap_or_else(|e| e.into_inner());
        let mut ephemeral = self.ephemeral.lock().unwrap_or_else(|e| e.into_inner());
        let done: Vec<String> = ephemeral
            .iter()
            .filter(|id| terminals.get(*id).is_none_or(Terminal::exit_reported))
            .cloned()
            .collect();
        for id in done {
            ephemeral.remove(&id);
            terminals.remove(&id);
            self.context.records.remove(&id);
            let _ = fs::remove_file(self.context.screens.join(format!("{id}.snap")));
        }
        drop(ephemeral);
        let mut ended: Vec<(String, String)> = terminals
            .values()
            .filter_map(|t| {
                let info = t.info();
                Some((info.ended_at?, info.id))
            })
            .collect();
        ended.sort();
        let cutoff = prune_cutoff();
        let excess = ended.len().saturating_sub(KEPT_ENDED);
        for (n, (ended_at, id)) in ended.into_iter().enumerate() {
            if n < excess || ended_at < cutoff {
                terminals.remove(&id);
                self.context.records.remove(&id);
                let _ = fs::remove_file(self.context.screens.join(format!("{id}.snap")));
            }
        }
    }

    fn live_terminals(&self) -> usize {
        self.terminals
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter(|t| t.live())
            .count()
    }
}

/// When an ended terminal is forgotten: 24 hours after it ended.
fn prune_cutoff() -> String {
    (chrono::Utc::now() - chrono::Duration::hours(24))
        .to_rfc3339_opts(chrono::SecondsFormat::Micros, true)
}

/// `events.subscribe {after?, instance?}`, answered here so that the reply
/// and the events after it go out in order. Returns whether the message
/// was one.
fn subscribe(payload: &[u8], connection: u64, out: &Outbox, shared: &Shared) -> bool {
    let Ok(message) = serde_json::from_slice::<Value>(payload) else {
        return false;
    };
    if message.get("method").and_then(Value::as_str) != Some("events.subscribe") {
        return false;
    }
    let Some(id) = message.get("id").cloned() else {
        return true;
    };
    let params = params(&message);
    // an `after` from another instance, or with none, is not a position here
    let after = params
        .get("after")
        .and_then(Value::as_u64)
        .filter(|_| params.get("instance").and_then(Value::as_str) == Some(&shared.instance));
    let terminals: Vec<Value> = shared
        .terminals
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .values()
        .map(|t| t.info().to_json())
        .collect();
    shared
        .context
        .events
        .subscribe(connection, out, after, |seq| {
            result(
                id,
                json!({"instance": shared.instance, "seq": seq, "terminals": terminals}),
            )
        });
    true
}

/// The answer to a method that is not served.
fn unsupported(id: Value, method: &str) -> (Option<Value>, bool) {
    (
        Some(error(
            id,
            -32601,
            "unsupported",
            &format!("no method {method:?}"),
        )),
        false,
    )
}

fn result(id: Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

fn error(id: Value, code: i64, data_code: &str, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {"code": code, "message": message, "data": {"code": data_code}},
    })
}

/// Waits for each of `answers`, all under one deadline `within` from now,
/// so that terminals that do not answer cannot add up past it.
async fn answered_within<F: std::future::Future>(answers: Vec<F>, within: Duration) {
    let deadline = tokio::time::Instant::now() + within;
    for answer in answers {
        let _ = tokio::time::timeout_at(deadline, answer).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn answers_that_never_come_are_waited_for_under_one_deadline() {
        let started = std::time::Instant::now();
        let stuck = (0..3).map(|_| std::future::pending::<()>()).collect();
        answered_within(stuck, Duration::from_millis(200)).await;
        // one deadline for all three, not 200 ms each
        assert!(
            started.elapsed() < Duration::from_millis(500),
            "{:?}",
            started.elapsed()
        );
    }
}
