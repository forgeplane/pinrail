//! The remote mode: the host behind a pipe that adds a delay and limits the
//! bandwidth, as a network to a server does, reached through the same
//! `HostLink` the core uses.
//!
//! - The added delay of a keystroke's echo, above the pipe's own round
//!   trip, with the link idle and while an upload runs.
//! - The speed of an upload.
//! - The bytes on the link for a scripted agent turn that redraws as Claude
//!   Code does, as a share of the terminal's raw output.
//! - The host's CPU with 10 busy agents, each redrawing a spinner ten times
//!   a second with a viewer attached. The viewers read in this process, so
//!   their CPU counts too, and the result overstates the host's.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use pinrail_host::frame::kind;
use pinrail_host::link::{Channel, Connector, HostLink, HostState};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::mpsc;

use super::{COLS, Host, ROWS, best_of_three, cpu_seconds, start_host};

/// The delay each way: a round trip of 50 ms.
pub const ONE_WAY: Duration = Duration::from_millis(25);
/// The bandwidth each way, in bytes a second.
pub const BANDWIDTH: f64 = 2_000_000.0;
/// The most bytes the pipe holds each way, as a TCP window would: the
/// bandwidth for one round trip.
const WINDOW: usize = 100_000;

/// The bytes the pipe carried from the host.
#[derive(Clone, Default)]
struct Counter(Arc<AtomicU64>);

/// Starts the pipe in `dir`, in front of the host's socket, and answers
/// its socket and what it counts.
async fn start_pipe(dir: &Path, host_socket: PathBuf) -> (PathBuf, Counter) {
    let socket = dir.join("pipe.sock");
    let listener = UnixListener::bind(&socket).expect("the pipe's socket");
    let counted = Counter::default();
    let counter = counted.clone();
    tokio::spawn(async move {
        while let Ok((core_side, _)) = listener.accept().await {
            let Ok(host_side) = UnixStream::connect(&host_socket).await else {
                continue;
            };
            let (core_read, core_write) = core_side.into_split();
            let (host_read, host_write) = host_side.into_split();
            tokio::spawn(carry(core_read, host_write, None));
            tokio::spawn(carry(host_read, core_write, Some(counter.clone())));
        }
    });
    (socket, counted)
}

/// Carries the bytes of one direction: each read is delivered [`ONE_WAY`]
/// after it was read, no faster than [`BANDWIDTH`], and no more than
/// [`WINDOW`] bytes are on their way at once.
async fn carry(
    mut from: tokio::net::unix::OwnedReadHalf,
    mut to: tokio::net::unix::OwnedWriteHalf,
    counter: Option<Counter>,
) {
    // the window bounds what is on its way
    let (queue, mut queued) = mpsc::unbounded_channel::<(Instant, Vec<u8>)>();
    let on_the_way = Arc::new(tokio::sync::Semaphore::new(WINDOW));
    let window = on_the_way.clone();
    let deliver = tokio::spawn(async move {
        let mut free_at = Instant::now();
        while let Some((read_at, bytes)) = queued.recv().await {
            let at = (read_at + ONE_WAY).max(free_at);
            tokio::time::sleep_until(at.into()).await;
            free_at = at + Duration::from_secs_f64(bytes.len() as f64 / BANDWIDTH);
            if to.write_all(&bytes).await.is_err() {
                break;
            }
            window.add_permits(bytes.len());
        }
    });
    let mut buffer = vec![0u8; 16 * 1024];
    loop {
        let n = match from.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let Ok(permit) = on_the_way.acquire_many(n as u32).await else {
            break;
        };
        permit.forget();
        if let Some(counter) = &counter {
            counter.0.fetch_add(n as u64, Ordering::Relaxed);
        }
        if queue.send((Instant::now(), buffer[..n].to_vec())).is_err() {
            break;
        }
    }
    drop(queue);
    let _ = deliver.await;
}

/// A link to the host through the pipe, once it is ready.
async fn linked(host: &Host) -> (HostLink, Counter) {
    let (socket, counted) = start_pipe(&host.data_dir, host.registration.socket.clone()).await;
    // compressed, as a link over SSH is
    let link = HostLink::start_compressed(
        Connector::Socket {
            socket,
            secret: host.registration.secret.clone(),
        },
        "bench-host",
    );
    let mut state = link.watch();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !matches!(*state.borrow(), HostState::Ready { .. }) {
        assert!(Instant::now() < deadline, "the link did not connect");
        let _ = tokio::time::timeout(Duration::from_millis(100), state.changed()).await;
    }
    (link, counted)
}

async fn spawn(link: &HostLink, host: &Host, argv: &[&str]) -> String {
    let spawned = link
        .call(
            "terminal.spawn",
            json!({"argv": argv, "cwd": host.data_dir, "cols": COLS, "rows": ROWS,
                   "env_base": "host"}),
        )
        .await
        .expect("a terminal");
    spawned["terminal"]
        .as_str()
        .expect("a terminal")
        .to_string()
}

async fn attach(link: &HostLink, terminal: &str) -> Channel {
    link.attach(
        json!({"terminal": terminal, "mode": "observe", "cols": COLS, "rows": ROWS,
                       "history": 0, "formats": ["vt"]}),
    )
    .await
    .expect("a viewer")
}

/// The next frame of the viewer, with DATA credited back as the core does;
/// None after `wait`.
async fn next(channel: &mut Channel, wait: Duration) -> Option<pinrail_host::frame::Frame> {
    let frame = tokio::time::timeout(wait, channel.frames.recv())
        .await
        .ok()??;
    if frame.kind == kind::DATA {
        let _ = channel.send(
            kind::CREDIT,
            (frame.payload.len() as u32).to_le_bytes().to_vec(),
        );
    }
    Some(frame)
}

/// Reads and credits the viewer's frames until it is quiet for a moment.
async fn drain(channel: &mut Channel) {
    while next(channel, Duration::from_millis(300)).await.is_some() {}
}

/// The median round trip of the pipe alone, in ms, to a socket that sends
/// back each byte it reads: the delay it adds, and what its timers add,
/// which Tokio rounds up to the next millisecond.
async fn pipe_round_trip() -> f64 {
    let dir = tempfile::Builder::new()
        .prefix("pp")
        .tempdir_in("/tmp")
        .expect("a folder");
    let echo = dir.path().join("echo.sock");
    let listener = UnixListener::bind(&echo).expect("the echo's socket");
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut byte = [0u8; 1];
                while stream.read_exact(&mut byte).await.is_ok() {
                    if stream.write_all(&byte).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    let (socket, _) = start_pipe(dir.path(), echo).await;
    let mut stream = UnixStream::connect(&socket).await.expect("the pipe");
    let mut trips = Vec::new();
    for key in 0..20u8 {
        let sent = Instant::now();
        stream.write_all(&[key]).await.expect("a byte sent");
        let mut byte = [0u8; 1];
        stream.read_exact(&mut byte).await.expect("the byte back");
        trips.push(sent.elapsed().as_secs_f64() * 1000.0);
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    trips.sort_by(f64::total_cmp);
    trips[trips.len() / 2]
}

/// The median delay, in ms, of 20 keystrokes typed into `cat`, each from
/// the frame sent to the frame of its echo, above `round_trip`.
async fn echo_delay(channel: &mut Channel, round_trip: f64) -> f64 {
    let mut delays = Vec::new();
    for key in b'a'..b'a' + 20 {
        let sent = Instant::now();
        channel.send(kind::DATA, vec![key]).expect("input sent");
        loop {
            let frame = next(channel, Duration::from_secs(10))
                .await
                .expect("the echo");
            if frame.kind == kind::DATA && frame.payload.contains(&key) {
                break;
            }
        }
        delays.push(sent.elapsed().as_secs_f64() * 1000.0 - round_trip);
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    delays.sort_by(f64::total_cmp);
    delays[delays.len() / 2].max(0.0)
}

/// Uploads `size` bytes as the core uploads an attached file, and answers
/// the MB/s it reached.
async fn upload(link: HostLink, size: u64) -> f64 {
    let mut data = tokio::io::repeat(7).take(size);
    let started = Instant::now();
    pinrail_host_client::uploads::send(&link, "bench", "s1", "upload.bin", &mut data)
        .await
        .expect("the upload");
    size as f64 / 1e6 / started.elapsed().as_secs_f64()
}

/// The echo delay above the round trip, idle and while an upload runs.
pub fn echo_delays(runtime: &tokio::runtime::Runtime) -> (f64, f64) {
    runtime.block_on(async {
        let host = start_host();
        let (link, _) = linked(&host).await;
        let terminal = spawn(&link, &host, &["cat"]).await;
        let mut channel = attach(&link, &terminal).await;
        drain(&mut channel).await;
        let round_trip = pipe_round_trip().await;
        let idle = echo_delay(&mut channel, round_trip).await;
        let uploading = tokio::spawn(upload(link.clone(), 64 << 20));
        // the window grows to its size first
        tokio::time::sleep(Duration::from_secs(2)).await;
        let busy = echo_delay(&mut channel, round_trip).await;
        uploading.abort();
        let _ = link
            .call(
                "terminal.stop",
                json!({"terminal": terminal, "grace_ms": 0}),
            )
            .await;
        link.stop();
        (idle, (busy - idle).max(0.0))
    })
}

/// The MB/s of an 8 MiB upload. Base64 makes each part a third larger, so
/// the most it can reach is three quarters of [`BANDWIDTH`].
pub fn upload_throughput(runtime: &tokio::runtime::Runtime) -> f64 {
    runtime.block_on(async {
        let host = start_host();
        let (link, _) = linked(&host).await;
        let result = upload(link.clone(), 8 << 20).await;
        link.stop();
        result
    })
}

/// A turn of an agent that redraws as Claude Code does: a spinner and a
/// status line redrawn in place many times, tool calls with their output,
/// and a reply in Markdown.
pub fn agent_turn() -> String {
    const SPINNER: &[&str] = &["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    let mut out = String::new();
    for step in 0..6 {
        for tick in 0..60 {
            let frame = SPINNER[tick % SPINNER.len()];
            out.push_str(&format!(
                "\r\x1b[2K\x1b[38;5;174m{frame}\x1b[0m \x1b[1mThinking…\x1b[0m \
                 \x1b[2m({}s · ↓ {} tokens · esc to interrupt)\x1b[0m",
                step * 6 + tick / 10,
                1200 + step * 340 + tick * 7
            ));
        }
        out.push_str("\r\x1b[2K\x1b[32m⏺\x1b[0m \x1b[1mBash\x1b[0m(cargo test -p core)\r\n");
        for line in 0..12 {
            out.push_str(&format!(
                "  \x1b[2m⎿\x1b[0m  test runtime::tests::case_{step}_{line} ... \x1b[32mok\x1b[0m\r\n"
            ));
        }
    }
    for line in 0..20 {
        out.push_str(&format!(
            "\x1b[1m{line}.\x1b[0m The change keeps \x1b[36m`Runtime::start`\x1b[0m as it was, \
             and moves the check into the link, so that each host answers it once.\r\n"
        ));
    }
    out
}

/// The bytes on the link for [`agent_turn`] in a terminal with a viewer,
/// as a share of the turn's raw bytes.
pub fn turn_bytes_ratio(runtime: &tokio::runtime::Runtime) -> f64 {
    runtime.block_on(async {
        let host = start_host();
        let turn = agent_turn();
        let file = host.data_dir.join("turn.txt");
        std::fs::write(&file, &turn).expect("the turn written");
        let go = host.data_dir.join("go");
        let script = format!(
            "while [ ! -e '{}' ]; do sleep 0.01; done; cat '{}'; printf 'END-OF-TURN'; sleep 600",
            go.display(),
            file.display()
        );
        let (link, counted) = linked(&host).await;
        let terminal = spawn(&link, &host, &["sh", "-c", &script]).await;
        let mut channel = attach(&link, &terminal).await;
        drain(&mut channel).await;
        let before = counted.0.load(Ordering::Relaxed);
        std::fs::write(&go, "").expect("the go file");
        let mut seen = Vec::new();
        while !seen.windows(11).any(|w| w == b"END-OF-TURN") {
            let frame = next(&mut channel, Duration::from_secs(30))
                .await
                .expect("the turn's output");
            if frame.kind == kind::DATA {
                seen.extend_from_slice(&frame.payload);
                let keep = seen.len().saturating_sub(64);
                seen.drain(..keep);
            }
        }
        drain(&mut channel).await;
        let carried = counted.0.load(Ordering::Relaxed) - before;
        let _ = link
            .call(
                "terminal.stop",
                json!({"terminal": terminal, "grace_ms": 0}),
            )
            .await;
        link.stop();
        carried as f64 / turn.len() as f64
    })
}

/// The process's CPU over 5 seconds, as a share of one core, while 10
/// agents each redraw a spinner ten times a second, each with a viewer.
pub fn busy_cpu(runtime: &tokio::runtime::Runtime) -> f64 {
    runtime.block_on(async {
        let host = start_host();
        let (link, _) = linked(&host).await;
        let spinner = "i=0; while :; do printf '\\r\\033[2K\\033[38;5;174m*\\033[0m Thinking… %d tokens' $i; \
                       i=$((i+1)); sleep 0.1; done";
        let mut terminals = Vec::new();
        let mut viewers = Vec::new();
        for _ in 0..10 {
            let terminal = spawn(&link, &host, &["sh", "-c", spinner]).await;
            let mut channel = attach(&link, &terminal).await;
            viewers.push(tokio::spawn(async move {
                while next(&mut channel, Duration::from_secs(60)).await.is_some() {}
            }));
            terminals.push(terminal);
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
        let result = tokio::task::spawn_blocking(|| {
            best_of_three(
                || {
                    let (cpu, wall) = (cpu_seconds(), Instant::now());
                    std::thread::sleep(Duration::from_secs(5));
                    (cpu_seconds() - cpu) / wall.elapsed().as_secs_f64() * 100.0
                },
                false,
            )
        })
        .await
        .expect("the measure");
        for terminal in &terminals {
            let _ = link
                .call("terminal.stop", json!({"terminal": terminal, "grace_ms": 0}))
                .await;
        }
        for viewer in viewers {
            viewer.abort();
        }
        link.stop();
        result
    })
}
