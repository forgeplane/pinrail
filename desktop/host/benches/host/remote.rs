//! The remote mode: the host behind a pipe that adds a delay and limits the
//! bandwidth, as a network to a server does, reached through the same
//! `HostLink` the core uses.
//!
//! - The added delay of a keystroke's echo, above the round trip, with the
//!   link idle and while an upload runs.
//! - The bytes on the link for a scripted agent turn that redraws as Claude
//!   Code does, as a share of the terminal's raw output.
//! - The host's CPU with 10 busy agents, each redrawing a spinner ten times
//!   a second with a viewer attached. The viewers read in this process, so
//!   their CPU counts too, and the result overstates the host's.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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
    let (queue, mut queued) = mpsc::channel::<(Instant, Vec<u8>)>(1);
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
        if queue
            .send((Instant::now(), buffer[..n].to_vec()))
            .await
            .is_err()
        {
            break;
        }
    }
    drop(queue);
    let _ = deliver.await;
}

/// A link to the host through the pipe, once it is ready.
async fn linked(host: &Host) -> (HostLink, Counter) {
    let (socket, counted) = start_pipe(&host.data_dir, host.registration.socket.clone()).await;
    let link = HostLink::start(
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

/// The median delay above the round trip, in ms, of 20 keystrokes typed
/// into `cat`, each from the frame sent to the frame of its echo.
async fn echo_delay(channel: &mut Channel) -> f64 {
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
        let round_trip = 2.0 * ONE_WAY.as_secs_f64() * 1000.0;
        delays.push(sent.elapsed().as_secs_f64() * 1000.0 - round_trip);
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    delays.sort_by(f64::total_cmp);
    delays[delays.len() / 2].max(0.0)
}

/// Uploads one file after another, as the core uploads an attached file,
/// until `stop` is set.
async fn upload_until(link: HostLink, stop: Arc<AtomicBool>) {
    use base64::Engine;
    const PART: usize = 4 * 1024;
    let data = base64::engine::general_purpose::STANDARD.encode(vec![7u8; PART]);
    let mut piece = 1usize;
    let mut offset = 0u64;
    while !stop.load(Ordering::Relaxed) {
        let started = Instant::now();
        let parts: Vec<_> = (0..piece)
            .map(|i| {
                let (link, data) = (link.clone(), data.clone());
                let at = offset + (i * PART) as u64;
                tokio::spawn(async move {
                    link.call_bulk(
                        "machine.upload",
                        json!({"agent": "bench", "session": "s1", "name": "upload.bin",
                               "offset": at, "data": data}),
                    )
                    .await
                })
            })
            .collect();
        for part in parts {
            part.await.expect("a part").expect("a part written");
        }
        offset += (piece * PART) as u64;
        // as the core does: larger while acknowledged within 250 ms
        let took = started.elapsed();
        piece = if took <= Duration::from_millis(250) {
            (piece * 2).min(256)
        } else if took > Duration::from_millis(500) {
            (piece / 2).max(1)
        } else {
            piece
        };
        if offset > 64 << 20 {
            offset = 0;
        }
    }
}

/// The echo delay above the round trip, idle and while an upload runs.
pub fn echo_delays(runtime: &tokio::runtime::Runtime) -> (f64, f64) {
    runtime.block_on(async {
        let host = start_host();
        let (link, _) = linked(&host).await;
        let terminal = spawn(&link, &host, &["cat"]).await;
        let mut channel = attach(&link, &terminal).await;
        drain(&mut channel).await;
        let idle = echo_delay(&mut channel).await;
        let stop = Arc::new(AtomicBool::new(false));
        let uploading = tokio::spawn(upload_until(link.clone(), stop.clone()));
        // the pieces grow to their size first
        tokio::time::sleep(Duration::from_secs(2)).await;
        let busy = echo_delay(&mut channel).await;
        stop.store(true, Ordering::Relaxed);
        let _ = uploading.await;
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
