//! The core's link to the host: it starts or adopts the host, reconnects
//! when the connection drops, starts a new host when the host is gone, and
//! resumes the events of the same host where it left off.

use crate::common;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use pinrail_host::client::Client;
use pinrail_host::frame::kind;
use pinrail_host::launch::{Launcher, Method};
use pinrail_host::link::{Connector, HostError, HostEvent, HostLink, HostState};
use pinrail_host::registration::Registration;
use serde_json::{Value, json};
use tokio::sync::broadcast;

use common::{Folders, folders, free_port};

fn launcher(folders: &Folders) -> Connector {
    let mut env: Vec<(String, String)> = std::env::vars()
        .filter(|(k, _)| !["TMPDIR", "XDG_RUNTIME_DIR", "SHELL", "HOME"].contains(&k.as_str()))
        .collect();
    for (k, v) in [
        ("TMPDIR", &folders.runtime),
        ("XDG_RUNTIME_DIR", &folders.runtime),
        ("HOME", &folders.home),
    ] {
        env.push((k.to_string(), v.to_string_lossy().into_owned()));
    }
    env.push(("SHELL".to_string(), "/bin/sh".to_string()));
    Connector::Launch(Arc::new(Launcher {
        bundled: PathBuf::from(env!("CARGO_BIN_EXE_pinrail-host")),
        data_dir: folders.data.clone(),
        env,
        methods: vec![Method::Detached],
    }))
}

/// The next `Connected` event.
async fn connected(events: &mut broadcast::Receiver<HostEvent>) -> (String, Value) {
    loop {
        match tokio::time::timeout(common::within(20), events.recv())
            .await
            .expect("connected in time")
            .unwrap()
        {
            HostEvent::Connected {
                instance,
                terminals,
                ..
            } => return (instance, terminals),
            _ => continue,
        }
    }
}

/// The next host event called `method`.
async fn event(events: &mut broadcast::Receiver<HostEvent>, method: &str) -> Value {
    loop {
        match tokio::time::timeout(common::within(10), events.recv())
            .await
            .unwrap_or_else(|_| panic!("no {method}"))
            .unwrap()
        {
            HostEvent::Event { method: m, params } if m == method => return params,
            _ => continue,
        }
    }
}

fn registration(folders: &Folders) -> Registration {
    Registration::read(&folders.data.join("host/host.json")).unwrap()
}

/// Stops the host the test started, whatever happened.
struct StopHost(PathBuf);

impl Drop for StopHost {
    fn drop(&mut self) {
        if let Some(registration) = Registration::read(&self.0.join("host/host.json")) {
            common::kill(registration.pid);
        }
        // and the holders, which would start a host again for the programs
        // they keep
        common::kill_holders(&self.0.join("host/holders"));
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_link_starts_a_host_and_starts_a_new_one_when_it_is_gone() {
    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    let link = HostLink::start(launcher(&folders), "pinrail-core/test");
    let mut events = link.events();
    let (first, terminals) = connected(&mut events).await;
    assert_eq!(terminals, json!([]));
    assert_eq!(
        link.state(),
        HostState::Ready {
            instance: first.clone()
        }
    );
    let info = link.call("host.info", json!({})).await.unwrap();
    assert_eq!(info["terminals"], 0);

    // the host dies: calls fail as offline, and a new host is started
    let pid = registration(&folders).pid;
    common::kill(pid);
    let (second, _) = connected(&mut events).await;
    assert_ne!(second, first);
    assert_ne!(registration(&folders).pid, pid);
    assert!(link.call("host.info", json!({})).await.is_ok());
    link.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn after_a_dropped_connection_the_link_gets_the_events_it_missed() {
    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    let link = HostLink::start(launcher(&folders), "pinrail-core/test");
    let mut events = link.events();
    let (instance, _) = connected(&mut events).await;
    // a holder runs before the other controller comes: its spawn then
    // takes far less than the second the link waits before it reconnects,
    // whatever starting a holder takes, such as the first-launch check
    link.call(
        "terminal.spawn",
        json!({"argv": common::sleep(30), "cwd": "/", "cols": 80, "rows": 24}),
    )
    .await
    .unwrap();

    // whether the link ever says another computer uses the host
    let taken = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut states = link.watch();
    let seen = taken.clone();
    tokio::spawn(async move {
        while states.changed().await.is_ok() {
            if matches!(*states.borrow_and_update(), HostState::TakenOver { .. }) {
                seen.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
    });
    // another controller takes the host for a while and starts a terminal
    let registration = registration(&folders);
    let blocking = tokio::task::spawn_blocking(move || {
        let mut other = Client::connect(&registration).unwrap();
        other
            .call(
                "terminal.spawn",
                json!({"argv": common::shell("exit 3"), "cwd": "/", "cols": 80, "rows": 24}),
            )
            .unwrap()
    });
    let spawned = blocking.await.unwrap();
    let id = spawned["terminal"].as_str().unwrap().to_string();

    // a controller that names no link, as an upgrade's or a stop's, is
    // not another computer: the link takes the host back on its own, and
    // resumes its events
    let (again, terminals) = tokio::time::timeout(Duration::from_secs(10), connected(&mut events))
        .await
        .expect("the link took the host back on its own");
    assert!(!taken.load(std::sync::atomic::Ordering::SeqCst));
    assert_eq!(again, instance);
    assert!(
        terminals
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["terminal"] == id.as_str())
    );
    let exited = event(&mut events, "exited").await;
    assert_eq!(exited["terminal"], id.as_str());
    link.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_terminal_channel_through_the_link_gets_its_frames() {
    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    let link = HostLink::start(launcher(&folders), "pinrail-core/test");
    connected(&mut link.events()).await;
    let spawned = link
        .call(
            "terminal.spawn",
            json!({"argv": common::shell("echo hello there; sleep 30"), "cwd": "/",
                   "cols": 80, "rows": 24}),
        )
        .await
        .unwrap();
    let terminal = spawned["terminal"].as_str().unwrap().to_string();
    let mut channel = link
        .attach(json!({"terminal": terminal, "cols": 80, "rows": 24, "formats": ["vt"]}))
        .await
        .unwrap();
    assert_eq!(channel.format, "vt");
    let first = tokio::time::timeout(common::within(5), channel.frames.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first.kind, kind::META);
    let begin: Value = serde_json::from_slice(&first.payload).unwrap();
    assert_eq!(begin["type"], "snapshot_begin");
    channel.send(kind::DATA, b"x".to_vec()).unwrap();
    link.call("terminal.stop", json!({"terminal": terminal}))
        .await
        .unwrap();
    link.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_that_cannot_reach_its_host_keeps_trying_and_calls_fail_as_offline() {
    let folders = folders();
    let link = HostLink::start(
        Connector::Socket {
            socket: folders.runtime.join("nothing.sock"),
            secret: "0".repeat(64),
        },
        "pinrail-core/test",
    );
    let mut state = link.watch();
    let reconnecting = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let HostState::Reconnecting { attempt, .. } = state.borrow_and_update().clone() {
                return attempt;
            }
            state.changed().await.unwrap();
        }
    })
    .await
    .unwrap();
    assert!(reconnecting >= 1);
    assert_eq!(
        link.call("host.info", json!({})).await,
        Err(HostError::Offline)
    );
    link.stop();
    tokio::time::timeout(Duration::from_secs(5), async {
        while link.state() != HostState::Offline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
}

/// A host that answers `hello` and the subscription, then closes the
/// connection, `times` times.
async fn host_that_drops(mut listener: pinrail_host::net::AsyncListener, times: usize) {
    use pinrail_host::frame::{self, Frame};
    for _ in 0..times {
        let Ok(stream) = listener.accept().await else {
            return;
        };
        let (mut reader, mut writer) = pinrail_host::net::split(stream);
        let _hello = frame::read(&mut reader).await;
        let hello = json!({"jsonrpc": "2.0", "id": 0,
                           "result": {"generation": pinrail_host::GENERATION, "instance": "i1"}});
        frame::write(&mut writer, &Frame::json(&hello))
            .await
            .unwrap();
        let Ok(Some(subscribe)) = frame::read(&mut reader).await else {
            return;
        };
        let subscribe: Value = serde_json::from_slice(&subscribe.payload).unwrap();
        let answer = json!({"jsonrpc": "2.0", "id": subscribe["id"], "result": {"terminals": []}});
        frame::write(&mut writer, &Frame::json(&answer))
            .await
            .unwrap();
        // ready for a moment, then gone
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[tokio::test]
async fn each_reconnect_after_a_ready_connection_starts_the_backoff_again() {
    #[cfg(unix)]
    let dir = tempfile::Builder::new()
        .prefix("pl")
        .tempdir_in("/tmp")
        .unwrap();
    #[cfg(unix)]
    let socket = dir.path().join("host.sock");
    // a pipe needs no folder, only a name of the test's own
    #[cfg(windows)]
    let socket = PathBuf::from(format!(
        r"\\.\pipe\pinrail-link-test-{}",
        pinrail_host::random_hex(4)
    ));
    let listener = pinrail_host::net::AsyncListener::bind(&socket).unwrap();
    tokio::spawn(host_that_drops(listener, 3));
    let link = HostLink::start(
        Connector::Socket {
            socket,
            secret: "secret".to_string(),
        },
        "test",
    );
    let mut states = link.watch();
    let mut attempts = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    while attempts.len() < 3 {
        tokio::select! {
            changed = states.changed() => changed.unwrap(),
            () = tokio::time::sleep_until(deadline) => panic!("{attempts:?}"),
        }
        let state = states.borrow().clone();
        if let HostState::Reconnecting { attempt, .. } = state {
            attempts.push(attempt);
        }
    }
    link.stop();
    // every connection became ready, so each retry starts from the first delay
    assert_eq!(attempts, [1, 1, 1]);
}

/// A link whose connection is a POSIX shell running `script`, with `args`
/// as `$0`, `$1` and on: Git for Windows' `sh` on Windows.
fn a_shell(script: &str, args: Vec<String>) -> Connector {
    let mut argv = common::shell(script);
    let program = PathBuf::from(argv.remove(0));
    argv.extend(args);
    Connector::Command {
        program,
        args: argv,
    }
}

/// A link whose connection is `pinrail-host connect --start`, run by a
/// shell that first prints a greeting, as a login shell may, and writes
/// its process id to `pid`, which the command keeps.
fn over_a_command(folders: &Folders, pid: &std::path::Path) -> Connector {
    let script = r#"echo "Welcome to box"
echo $$ > "$1"
export TMPDIR="$2" XDG_RUNTIME_DIR="$2" HOME="$3" SHELL=/bin/sh PINRAIL_HOST_START=detached
exec "$0" connect --start --data-dir "$4""#;
    a_shell(
        script,
        vec![
            env!("CARGO_BIN_EXE_pinrail-host").into(),
            pid.to_string_lossy().into_owned(),
            folders.runtime.to_string_lossy().into_owned(),
            folders.home.to_string_lossy().into_owned(),
            folders.data.to_string_lossy().into_owned(),
        ],
    )
}

/// Ends the `connect` process of a link made by [`over_a_command`], by the
/// process id its shell wrote to `pid`.
#[cfg(unix)]
fn end_connection(pid: &std::path::Path, _data: &std::path::Path) {
    let connection: u32 = std::fs::read_to_string(pid)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    common::kill(connection);
}

/// Ends the `connect` process of a link made by [`over_a_command`], found
/// by its data folder. The process id that Git's `sh` writes can be that of
/// a process of its own, which `connect` runs under.
#[cfg(windows)]
fn end_connection(_pid: &std::path::Path, data: &std::path::Path) {
    // the folder goes in through the environment, so that no character of
    // it is read as PowerShell or as a wildcard
    let script = "$folder = [WildcardPattern]::Escape($env:PINRAIL_TEST_DATA); \
         Get-CimInstance Win32_Process -Filter \"Name='pinrail-host.exe'\" | \
         Where-Object { $_.CommandLine -like \"* connect *$folder*\" } | \
         ForEach-Object { Stop-Process -Id $_.ProcessId -Force }";
    let status = std::process::Command::new("powershell")
        .args(["-NoProfile", "-Command", script])
        .env("PINRAIL_TEST_DATA", data)
        .status()
        .unwrap();
    assert!(status.success());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_over_a_command_starts_the_host_and_reconnects_to_it() {
    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    let pid = folders.runtime.join("connect.pid");
    let link = HostLink::start(over_a_command(&folders, &pid), "pinrail-core/test");
    let mut events = link.events();
    let (first, terminals) = connected(&mut events).await;
    assert_eq!(terminals, json!([]));
    assert_eq!(
        link.call("host.info", json!({})).await.unwrap()["terminals"],
        0
    );

    // the connection drops, as when the network goes: the link connects
    // again to the same host, which kept running
    end_connection(&pid, &folders.data);
    let (second, _) = connected(&mut events).await;
    assert_eq!(second, first);
    assert!(link.call("host.info", json!({})).await.is_ok());
    link.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_command_that_fails_says_why_on_its_error_output() {
    let link = HostLink::start(
        a_shell(
            "echo 'p@box: Permission denied (publickey).' >&2; exit 255",
            Vec::new(),
        ),
        "pinrail-core/test",
    );
    let mut state = link.watch();
    let reason = tokio::time::timeout(common::within(10), async {
        loop {
            if let HostState::Reconnecting { reason, .. } = state.borrow_and_update().clone() {
                return reason;
            }
            state.changed().await.unwrap();
        }
    })
    .await
    .unwrap();
    assert_eq!(reason, "p@box: Permission denied (publickey).");
    link.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_over_a_command_compresses_what_the_host_sends() {
    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    // what the host sends, copied on its way to the link
    let carried = folders.runtime.join("carried");
    let script = r#"export TMPDIR="$1" XDG_RUNTIME_DIR="$1" HOME="$2" SHELL=/bin/sh PINRAIL_HOST_START=detached
"$0" connect --start --data-dir "$3" | tee "$4""#;
    let connector = a_shell(
        script,
        vec![
            env!("CARGO_BIN_EXE_pinrail-host").into(),
            folders.runtime.to_string_lossy().into_owned(),
            folders.home.to_string_lossy().into_owned(),
            folders.data.to_string_lossy().into_owned(),
            carried.to_string_lossy().into_owned(),
        ],
    );
    let link = HostLink::start(connector, "pinrail-core/test");
    connected(&mut link.events()).await;
    // lines of a redraw, much alike, as an agent prints them
    let output = folders.runtime.join("output.txt");
    let lines: String = (0..2000)
        .map(|i| format!("\x1b[2K\x1b[32m*\x1b[0m Working on step {i} of the plan\r\n"))
        .collect();
    std::fs::write(&output, &lines).unwrap();
    let go = folders.runtime.join("go");
    let script = format!(
        "while [ ! -e '{}' ]; do sleep 0.01; done; cat '{}'; printf DONE-PRINTING; sleep 30",
        go.display(),
        output.display()
    );
    let spawned = link
        .call(
            "terminal.spawn",
            json!({"argv": common::shell(&script), "cwd": "/", "cols": 80, "rows": 24}),
        )
        .await
        .unwrap();
    let terminal = spawned["terminal"].as_str().unwrap().to_string();
    let mut channel = link
        .attach(
            json!({"terminal": terminal, "cols": 80, "rows": 24, "history": 0,
                       "formats": ["vt"]}),
        )
        .await
        .unwrap();
    let before = std::fs::metadata(&carried).unwrap().len();
    std::fs::write(&go, "").unwrap();
    let mut seen = Vec::new();
    while !seen.windows(13).any(|w| w == b"DONE-PRINTING") {
        let frame = tokio::time::timeout(common::within(10), channel.frames.recv())
            .await
            .expect("the output in time")
            .unwrap();
        if frame.kind == kind::DATA {
            let _ = channel.send(
                kind::CREDIT,
                (frame.payload.len() as u32).to_le_bytes().to_vec(),
            );
            seen.extend_from_slice(&frame.payload);
        }
    }
    // every byte arrives, and far fewer cross the connection
    assert!(
        seen.len() >= lines.len(),
        "{} of {}",
        seen.len(),
        lines.len()
    );
    let crossed = std::fs::metadata(&carried).unwrap().len() - before;
    assert!(
        crossed * 3 < lines.len() as u64,
        "{crossed} bytes crossed for {} of output",
        lines.len()
    );
    link.call("terminal.stop", json!({"terminal": terminal}))
        .await
        .unwrap();
    link.stop();
}

/// Carries each connection to `listener` to the host through the encrypted
/// channel, over a stream in memory. What crosses that stream is added to
/// `carried`, and `cut` cuts the connection that runs.
async fn through_a_channel(
    mut listener: pinrail_host::net::AsyncListener,
    host_socket: PathBuf,
    carried: Arc<std::sync::Mutex<Vec<u8>>>,
    cut: Arc<tokio::sync::Notify>,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Copies until either side ends, flushing what it read each time.
    async fn copy(
        mut from: impl tokio::io::AsyncRead + Unpin,
        mut to: impl tokio::io::AsyncWrite + Unpin,
        carried: Option<&std::sync::Mutex<Vec<u8>>>,
    ) {
        let mut buf = vec![0; 64 * 1024];
        while let Ok(read @ 1..) = from.read(&mut buf).await {
            if let Some(carried) = carried {
                carried.lock().unwrap().extend_from_slice(&buf[..read]);
            }
            if to.write_all(&buf[..read]).await.is_err() || to.flush().await.is_err() {
                break;
            }
        }
    }

    let device = pinrail_channel::Keys::generate().unwrap();
    let host = pinrail_channel::Keys::generate().unwrap();
    while let Ok(core) = listener.accept().await {
        let (near, relay_near) = tokio::io::duplex(8 * 1024);
        let (relay_far, far) = tokio::io::duplex(8 * 1024);
        let (near_r, near_w) = tokio::io::split(near);
        let (far_r, far_w) = tokio::io::split(far);
        let (relay_near_r, relay_near_w) = tokio::io::split(relay_near);
        let (relay_far_r, relay_far_w) = tokio::io::split(relay_far);
        let link = async {
            let (near, far) = tokio::join!(
                pinrail_channel::connect(near_r, near_w, &device, host.public()),
                pinrail_channel::accept(far_r, far_w, &host, |key| key == device.public()),
            );
            let (near, far) = (near.unwrap(), far.unwrap());
            let (core_r, core_w) = pinrail_host::net::split(core);
            let to_host = pinrail_host::net::connect_async(&host_socket)
                .await
                .unwrap();
            let (host_r, host_w) = pinrail_host::net::split(to_host);
            tokio::join!(
                copy(core_r, near.writer, None),
                copy(near.reader, core_w, None),
                copy(far.reader, host_w, None),
                copy(host_r, far.writer, None),
            );
        };
        tokio::select! {
            () = cut.notified() => {}
            () = copy(relay_near_r, relay_far_w, Some(&carried)) => {}
            () = copy(relay_far_r, relay_near_w, Some(&carried)) => {}
            () = link => {}
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_works_through_the_encrypted_channel() {
    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    // a first link starts the host
    let starter = HostLink::start(launcher(&folders), "pinrail-core/test");
    connected(&mut starter.events()).await;
    starter.stop();
    let registration = registration(&folders);

    let socket = if cfg!(windows) {
        PathBuf::from(format!(r"\\.\pipe\pinrail-channel-{}", std::process::id()))
    } else {
        folders.runtime.join("channel.sock")
    };
    let listener = pinrail_host::net::AsyncListener::bind(&socket).unwrap();
    let carried = Arc::new(std::sync::Mutex::new(Vec::new()));
    let cut = Arc::new(tokio::sync::Notify::new());
    tokio::spawn(through_a_channel(
        listener,
        registration.socket.clone(),
        carried.clone(),
        cut.clone(),
    ));
    // compressed, as a link that crosses the network is
    let link = HostLink::start_compressed(
        Connector::Socket {
            socket,
            secret: registration.secret.clone(),
        },
        "pinrail-core/test",
    );
    let mut events = link.events();
    let (instance, _) = connected(&mut events).await;

    let script = "read line; echo \"got $line\"; i=0; \
                  while [ $i -lt 3000 ]; do echo \"line $i of the output\"; i=$((i+1)); done; \
                  printf DONE-PRINTING; sleep 30";
    let spawned = link
        .call(
            "terminal.spawn",
            json!({"argv": common::shell(script), "cwd": "/", "cols": 80, "rows": 24}),
        )
        .await
        .unwrap();
    let terminal = spawned["terminal"].as_str().unwrap().to_string();
    let mut channel = link
        .attach(json!({"terminal": terminal, "cols": 80, "rows": 24, "formats": ["vt"]}))
        .await
        .unwrap();
    channel.send(kind::DATA, b"typed\r".to_vec()).unwrap();
    let mut output = Vec::new();
    while !output.windows(13).any(|w| w == b"DONE-PRINTING") {
        let frame = tokio::time::timeout(common::within(20), channel.frames.recv())
            .await
            .expect("the output in time")
            .expect("the channel is open");
        if frame.kind == kind::DATA {
            output.extend(frame.payload);
        }
    }
    assert!(output.windows(9).any(|w| w == b"got typed"));
    let secret = registration.secret.as_bytes();
    assert!(
        !carried
            .lock()
            .unwrap()
            .windows(secret.len())
            .any(|w| w == secret)
    );

    // a link that is cut comes back to the same host
    cut.notify_one();
    let (again, terminals) = connected(&mut events).await;
    assert_eq!(again, instance);
    assert_eq!(terminals[0]["terminal"], terminal.as_str());
    link.stop();
}

/// The next state of `link` that `matches` accepts.
async fn state_until(link: &HostLink, matches: impl Fn(&HostState) -> bool) -> HostState {
    let mut states = link.watch();
    tokio::time::timeout(common::within(20), async {
        loop {
            let state = states.borrow_and_update().clone();
            if matches(&state) {
                return state;
            }
            states.changed().await.unwrap();
        }
    })
    .await
    .expect("the state in time")
}

#[tokio::test(flavor = "multi_thread")]
async fn a_paired_device_connects_directly_until_it_is_removed() {
    use pinrail_host::link::Route;
    use pinrail_host::pairing;
    use pinrail_host::paths::Paths;

    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    let starter = HostLink::start(launcher(&folders), "pinrail-core/test");
    connected(&mut starter.events()).await;
    starter.stop();
    let registration = registration(&folders);

    let device = pinrail_channel::Keys::generate().unwrap();
    let host = pairing::pair(&Paths::new(&folders.data), device.public(), "laptop").unwrap();
    let port = free_port();
    let control = registration.clone();
    let listening = tokio::task::spawn_blocking(move || {
        Client::connect(&control).unwrap().call(
            "host.direct",
            json!({"addresses": ["127.0.0.1"], "port": port}),
        )
    })
    .await
    .unwrap()
    .unwrap();
    let address: std::net::SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
    assert_eq!(listening["listening"], json!([address]));

    // the first address answers nothing, so the link tries the next
    let direct = |device: &pinrail_channel::Keys| Connector::Direct {
        addresses: vec!["127.0.0.1:1".parse().unwrap(), address],
        device: device.clone(),
        host,
    };
    let link = HostLink::start(direct(&device), "pinrail-core/test");
    let mut events = link.events();
    connected(&mut events).await;
    assert_eq!(link.route(), Some(Route::Direct(address)));
    let listed = link.call("terminal.list", json!({})).await.unwrap();
    assert_eq!(listed, json!([]));

    // a device that is not paired is refused, and after a few refusals in
    // a row the link says it may no longer be paired
    let stranger = pinrail_channel::Keys::generate().unwrap();
    let refused = HostLink::start(direct(&stranger), "pinrail-core/test");
    let first = state_until(&refused, |s| matches!(s, HostState::Reconnecting { .. })).await;
    assert!(
        matches!(first, HostState::Reconnecting { refused: false, .. }),
        "{first:?}"
    );
    state_until(&refused, |s| {
        matches!(s, HostState::Reconnecting { refused: true, .. })
    })
    .await;
    refused.stop();

    // removing the device closes its connection, and refuses the next
    let key = pairing::key_text(device.public());
    tokio::task::spawn_blocking(move || {
        Client::observe(&registration)
            .unwrap()
            .call("machine.unpair", json!({"device": key}))
    })
    .await
    .unwrap()
    .unwrap();
    loop {
        let event = tokio::time::timeout(common::within(10), events.recv())
            .await
            .expect("disconnected in time")
            .unwrap();
        if matches!(event, HostEvent::Disconnected { .. }) {
            break;
        }
    }
    // and the link stops trying until it is told to
    state_until(&link, |s| *s == HostState::Unpaired).await;
    assert_eq!(link.route(), None);
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    assert_eq!(link.state(), HostState::Unpaired);
    link.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_races_its_routes_remembers_the_winner_and_moves_to_the_first() {
    use pinrail_host::link::Route;
    use pinrail_host::pairing;
    use pinrail_host::paths::Paths;

    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    let starter = HostLink::start(launcher(&folders), "pinrail-core/test");
    connected(&mut starter.events()).await;
    starter.stop();
    let registration = registration(&folders);
    let device = pinrail_channel::Keys::generate().unwrap();
    let host = pairing::pair(&Paths::new(&folders.data), device.public(), "laptop").unwrap();

    // the direct address takes connections and never answers them
    let hanging = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = hanging.local_addr().unwrap();
    let held = tokio::spawn(async move {
        let mut kept = Vec::new();
        while let Ok((stream, _)) = hanging.accept().await {
            kept.push(stream);
        }
    });
    let routes = Connector::Routes(vec![
        Connector::Direct {
            addresses: vec![address],
            device,
            host,
        },
        Connector::Socket {
            socket: registration.socket.clone(),
            secret: registration.secret.clone(),
        },
    ]);
    let started = std::time::Instant::now();
    let link = HostLink::start(routes, "pinrail-core/test");
    connected(&mut link.events()).await;
    // the local route starts half a second after the direct one, and does
    // not wait for it to give up
    let took = started.elapsed();
    assert!(took >= Duration::from_millis(500), "{took:?}");
    assert!(took < Duration::from_secs(4), "{took:?}");
    assert_eq!(link.route(), Some(Route::Local));

    // the direct route works from now on
    held.abort();
    let _ = held.await;
    let control = registration.clone();
    tokio::task::spawn_blocking(move || {
        Client::observe(&control).unwrap().call(
            "host.direct",
            json!({"addresses": ["127.0.0.1"], "port": address.port()}),
        )
    })
    .await
    .unwrap()
    .unwrap();

    // on this network the local route won, so it starts first again
    let mut events = link.events();
    link.reconnect();
    connected(&mut events).await;
    assert_eq!(link.route(), Some(Route::Local));

    // a call that waits on the host while the link moves: pair_wait waits
    // for a device for 10 seconds
    let pairing = link
        .call("host.pair_code", json!({"address": "127.0.0.1"}))
        .await
        .unwrap();
    let waiting = link.clone();
    let in_flight = tokio::spawn(async move {
        waiting
            .call("host.pair_wait", json!({"pairing": pairing["pairing"]}))
            .await
    });

    // a change of network moves the link to the first route, with no
    // reconnecting in between: the events, unlike the state, are each kept
    let mut moving = link.events();
    link.look_again();
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    while link.route() != Some(Route::Direct(address)) {
        assert!(std::time::Instant::now() < deadline, "{:?}", link.route());
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(
        link.call("terminal.list", json!({})).await.unwrap(),
        json!([])
    );
    // the call gets its answer on the connection it was sent on
    assert_eq!(
        in_flight.await.unwrap(),
        Ok(json!({"device": null})),
        "the call in flight during the move"
    );
    let mut seen = Vec::new();
    while let Ok(event) = moving.try_recv() {
        seen.push(event);
    }
    // the move, and nothing else: no drop, no second connect
    assert!(
        matches!(
            seen.as_slice(),
            [HostEvent::Disconnected { reason }, HostEvent::Connected { .. }]
                if reason == "moving to a better route"
        ),
        "{seen:?}"
    );

    // the connection it moved to reconnects when told to, as any other
    let mut events = link.events();
    link.reconnect();
    connected(&mut events).await;
    link.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_request_from_the_server_waits_while_the_link_moves_to_a_better_route() {
    use base64::Engine;
    use pinrail_host::link::Route;
    use pinrail_host::pairing;
    use pinrail_host::paths::Paths;
    use std::io::{Read, Write};

    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    let starter = HostLink::start(launcher(&folders), "pinrail-core/test");
    connected(&mut starter.events()).await;
    starter.stop();
    let registration = registration(&folders);
    let device = pinrail_channel::Keys::generate().unwrap();
    let host = pairing::pair(&Paths::new(&folders.data), device.public(), "laptop").unwrap();
    // the direct route does not work yet, so the link takes the local one
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], free_port()));
    let link = HostLink::start(
        Connector::Routes(vec![
            Connector::Direct {
                addresses: vec![address],
                device,
                host,
            },
            Connector::Socket {
                socket: registration.socket.clone(),
                secret: registration.secret.clone(),
            },
        ]),
        "pinrail-core/test",
    );
    let mut events = link.events();
    connected(&mut events).await;
    assert_eq!(link.route(), Some(Route::Local));

    // an agent's pinrail command waits for the person
    let url = link.call("api.start", json!({})).await.unwrap()["url"]
        .as_str()
        .unwrap()
        .trim_start_matches("http://")
        .to_string();
    let asking = std::thread::spawn(move || {
        let mut stream = std::net::TcpStream::connect(&url).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(30)))
            .unwrap();
        write!(
            stream,
            "GET /api/v1/reviews/r1/wait HTTP/1.1\r\nhost: {url}\r\n\
             authorization: Run t0k3n\r\n\r\n"
        )
        .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response[9..12].to_string()
    });
    let forwarded = loop {
        match tokio::time::timeout(Duration::from_secs(10), events.recv()).await {
            Ok(Ok(HostEvent::Event { method, params })) if method == "api" => break params,
            Ok(Ok(_)) => {}
            other => panic!("no forwarded request: {other:?}"),
        }
    };

    // the direct route works now, and the link moves to it
    let control = registration.clone();
    tokio::task::spawn_blocking(move || {
        Client::observe(&control).unwrap().call(
            "host.direct",
            json!({"addresses": ["127.0.0.1"], "port": address.port()}),
        )
    })
    .await
    .unwrap()
    .unwrap();
    link.look_again();
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    while link.route() != Some(Route::Direct(address)) {
        assert!(std::time::Instant::now() < deadline, "{:?}", link.route());
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    // the old connection has gone by the time the person answers
    tokio::time::sleep(Duration::from_millis(500)).await;
    link.call(
        "api.reply",
        json!({"id": forwarded["id"], "status": 200, "headers": [],
               "body": base64::engine::general_purpose::STANDARD.encode("{}")}),
    )
    .await
    .unwrap();
    assert_eq!(asking.join().unwrap(), "200");
    link.stop();
}

/// A host that a shell stands in for, reached as a command: it answers the
/// hello and, with `subscribed`, the subscription, then stops reading what
/// the link writes and pings every half second.
fn a_host_that_stops_reading(dir: &std::path::Path, subscribed: Value) -> Connector {
    use pinrail_host::frame::Frame;
    let frames = |messages: &[Value]| -> Vec<u8> {
        messages
            .iter()
            .flat_map(|m| Frame::json(m).encode())
            .collect()
    };
    let hello = frames(&[json!({"jsonrpc": "2.0", "id": 0, "result": {
        "generation": pinrail_host::GENERATION, "instance": "i_1"}})]);
    let ping = frames(&[json!({"jsonrpc": "2.0", "method": "ping"})]);
    std::fs::write(dir.join("hello"), hello).unwrap();
    std::fs::write(dir.join("subscribed"), frames(&[subscribed])).unwrap();
    std::fs::write(dir.join("ping"), ping).unwrap();
    // the subscription reaches the pipe before its input closes; what the
    // link writes after cannot be written
    let script = r#"printf 'PINRAIL-LINK/1\n'
cat "$0/hello"
sleep 0.5
exec 0<&-
cat "$0/subscribed"
while sleep 0.5; do cat "$0/ping"; done"#;
    a_shell(script, vec![dir.to_string_lossy().into_owned()])
}

#[tokio::test(flavor = "multi_thread")]
async fn a_connection_that_cannot_be_written_to_ends_though_the_host_pings() {
    let dir = tempfile::tempdir().unwrap();
    let subscribed = json!({"jsonrpc": "2.0", "id": 1, "result": {"terminals": []}});
    let link = HostLink::start(
        a_host_that_stops_reading(dir.path(), subscribed),
        "pinrail-core/test",
    );
    state_until(&link, |s| matches!(s, HostState::Ready { .. })).await;
    let call = tokio::time::timeout(common::within(10), link.call("terminal.list", json!({})))
        .await
        .expect("the call ends");
    assert_eq!(call, Err(HostError::Unknown));
    state_until(&link, |s| matches!(s, HostState::Reconnecting { .. })).await;
    link.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_subscription_ends_the_connection() {
    let dir = tempfile::tempdir().unwrap();
    let refused = json!({"jsonrpc": "2.0", "id": 1, "error": {
        "code": -32602, "message": "no", "data": {"code": "invalid"}}});
    let link = HostLink::start(
        a_host_that_stops_reading(dir.path(), refused),
        "pinrail-core/test",
    );
    let state = state_until(&link, |s| matches!(s, HostState::Reconnecting { .. })).await;
    let HostState::Reconnecting { reason, .. } = state else {
        unreachable!()
    };
    assert!(reason.contains("events.subscribe"), "{reason}");
    link.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_computer_waits_for_the_host_until_told_to_take_it_over() {
    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    let as_computer =
        |name: &str| HostLink::start_as(launcher(&folders), "pinrail-core/test", name, name);
    let first = as_computer("MacBook");
    first.retry_in_use_every(Duration::from_millis(300));
    state_until(&first, |s| matches!(s, HostState::Ready { .. })).await;
    // an agent of the first computer, and a terminal of the person's
    for labels in [json!({"run": "run_1"}), json!({"shell": {}})] {
        first
            .call(
                "terminal.spawn",
                json!({"argv": common::sleep(60), "cwd": "/", "cols": 80, "rows": 24,
                       "labels": labels}),
            )
            .await
            .unwrap();
    }
    let mut kept = first.watch();
    kept.borrow_and_update();

    // the second computer finds the host in use, and leaves it to the first
    let second = as_computer("Studio");
    second.retry_in_use_every(Duration::from_millis(300));
    let found = state_until(&second, |s| matches!(s, HostState::TakenOver { .. })).await;
    let HostState::TakenOver { by, lost } = &found else {
        unreachable!()
    };
    assert_eq!(
        (by.name.as_deref(), by.agents, *lost),
        (Some("MacBook"), Some(1), false)
    );
    assert!(by.since.is_some());
    // over several of its tries
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(second.state(), found);
    assert!(!kept.has_changed().unwrap(), "{:?}", first.state());
    assert!(first.call("host.info", json!({})).await.is_ok());

    // taking it over
    second.take_over();
    state_until(&second, |s| matches!(s, HostState::Ready { .. })).await;
    let taken = state_until(&first, |s| matches!(s, HostState::TakenOver { .. })).await;
    let HostState::TakenOver { by, lost } = &taken else {
        unreachable!()
    };
    assert_eq!((by.name.as_deref(), *lost), (Some("Studio"), true));
    assert!(second.call("host.info", json!({})).await.is_ok());
    // it stays lost over the tries that find the host in use
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(first.state(), taken);

    // once the second computer has gone, the first gets the host again
    second.stop();
    state_until(&first, |s| matches!(s, HostState::Ready { .. })).await;
    first.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_link_of_the_same_computer_replaces_its_old_connection() {
    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    // the link of a Pinrail that restarts, whose old connection the host
    // still holds
    let old = HostLink::start_as(
        launcher(&folders),
        "pinrail-core/test",
        "this-computer",
        "Laptop",
    );
    state_until(&old, |s| matches!(s, HostState::Ready { .. })).await;

    let new = HostLink::start_as(
        launcher(&folders),
        "pinrail-core/test",
        "this-computer",
        "Laptop",
    );
    new.retry_in_use_every(Duration::from_secs(30));
    let mut seen = new.watch();
    let taken = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let watching = tokio::spawn({
        let taken = taken.clone();
        async move {
            loop {
                if matches!(*seen.borrow_and_update(), HostState::TakenOver { .. }) {
                    taken.store(true, std::sync::atomic::Ordering::SeqCst);
                }
                if seen.changed().await.is_err() {
                    return;
                }
            }
        }
    });
    state_until(&new, |s| matches!(s, HostState::Ready { .. })).await;
    old.stop();
    tokio::time::sleep(Duration::from_millis(500)).await;
    state_until(&new, |s| matches!(s, HostState::Ready { .. })).await;
    assert!(new.call("host.info", json!({})).await.is_ok());
    watching.abort();
    new.stop();
    assert!(
        !taken.load(std::sync::atomic::Ordering::SeqCst),
        "the new link was shown as another computer's"
    );
}

/// A host that answers `hello` with the generation after this one `newer`
/// times, then with this one, and takes the subscription.
async fn host_upgraded_after(mut listener: pinrail_host::net::AsyncListener, newer: usize) {
    use pinrail_host::frame::{self, Frame};
    let mut answered = 0;
    loop {
        let Ok(stream) = listener.accept().await else {
            return;
        };
        let (mut reader, mut writer) = pinrail_host::net::split(stream);
        let _hello = frame::read(&mut reader).await;
        let generation = if answered < newer {
            pinrail_host::GENERATION + 1
        } else {
            pinrail_host::GENERATION
        };
        answered += 1;
        let hello = json!({"jsonrpc": "2.0", "id": 0,
                           "result": {"generation": generation, "instance": "i1"}});
        frame::write(&mut writer, &Frame::json(&hello))
            .await
            .unwrap();
        if generation != pinrail_host::GENERATION {
            continue;
        }
        let Ok(Some(subscribe)) = frame::read(&mut reader).await else {
            return;
        };
        let subscribe: Value = serde_json::from_slice(&subscribe.payload).unwrap();
        let answer = json!({"jsonrpc": "2.0", "id": subscribe["id"], "result": {"terminals": []}});
        frame::write(&mut writer, &Frame::json(&answer))
            .await
            .unwrap();
        // ready until the link stops
        let _ = frame::read(&mut reader).await;
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

#[tokio::test]
async fn a_take_over_is_asked_for_in_one_attempt_only() {
    #[cfg(unix)]
    let dir = tempfile::Builder::new()
        .prefix("pl")
        .tempdir_in("/tmp")
        .unwrap();
    #[cfg(unix)]
    let socket = dir.path().join("host.sock");
    #[cfg(windows)]
    let socket = PathBuf::from(format!(
        r"\\.\pipe\pinrail-link-test-{}",
        pinrail_host::random_hex(4)
    ));
    let mut listener = pinrail_host::net::AsyncListener::bind(&socket).unwrap();
    // a host that closes each connection on its hello, as one that stops
    let (asked, mut hellos) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok(stream) = listener.accept().await {
            let (mut reader, _writer) = pinrail_host::net::split(stream);
            if let Ok(Some(hello)) = pinrail_host::frame::read(&mut reader).await {
                let hello: Value = serde_json::from_slice(&hello.payload).unwrap();
                let _ = asked.send(hello["params"]["take_over"] == true);
            }
        }
    });
    let link = HostLink::start(
        Connector::Socket {
            socket,
            secret: "secret".to_string(),
        },
        "test",
    );
    link.take_over();
    let mut seen = Vec::new();
    while seen.len() < 3 {
        let next = tokio::time::timeout(Duration::from_secs(20), hellos.recv()).await;
        seen.push(next.expect("no hello").unwrap());
    }
    link.stop();
    // the first hello after the request asks; the attempts after it do not
    assert_eq!(seen.iter().filter(|asked| **asked).count(), 1, "{seen:?}");
    assert!(!seen[seen.len() - 1], "{seen:?}");
}

/// A host that answers each `hello` and takes the subscription, and
/// reports whether each hello asked to take the host over. It answers a
/// hello that asks only once `release` is notified.
async fn host_holding_a_take_over(
    mut listener: pinrail_host::net::AsyncListener,
    asked: tokio::sync::mpsc::UnboundedSender<bool>,
    release: Arc<tokio::sync::Notify>,
) {
    use pinrail_host::frame::{self, Frame};
    while let Ok(stream) = listener.accept().await {
        let (asked, release) = (asked.clone(), release.clone());
        tokio::spawn(async move {
            let (mut reader, mut writer) = pinrail_host::net::split(stream);
            let Ok(Some(hello)) = frame::read(&mut reader).await else {
                return;
            };
            let hello: Value = serde_json::from_slice(&hello.payload).unwrap();
            let take_over = hello["params"]["take_over"] == true;
            let _ = asked.send(take_over);
            if take_over {
                release.notified().await;
            }
            let answer = json!({"jsonrpc": "2.0", "id": 0,
                                "result": {"generation": pinrail_host::GENERATION, "instance": "i1"}});
            if frame::write(&mut writer, &Frame::json(&answer))
                .await
                .is_err()
            {
                return;
            }
            let Ok(Some(subscribe)) = frame::read(&mut reader).await else {
                return;
            };
            let subscribe: Value = serde_json::from_slice(&subscribe.payload).unwrap();
            let answer =
                json!({"jsonrpc": "2.0", "id": subscribe["id"], "result": {"terminals": []}});
            let _ = frame::write(&mut writer, &Frame::json(&answer)).await;
            // ready until the link stops
            while let Ok(Some(_)) = frame::read(&mut reader).await {}
        });
    }
}

/// A reconnect asked for while the hello that asks to take the host over
/// waits for its answer, as `take_over` itself asks for one, leaves that
/// attempt alone. A named pipe drops a hello that the client closes the
/// connection on before the host reads it.
#[tokio::test]
async fn a_reconnect_leaves_the_attempt_that_asks_to_take_over() {
    #[cfg(unix)]
    let dir = tempfile::Builder::new()
        .prefix("pl")
        .tempdir_in("/tmp")
        .unwrap();
    #[cfg(unix)]
    let socket = dir.path().join("host.sock");
    #[cfg(windows)]
    let socket = PathBuf::from(format!(
        r"\\.\pipe\pinrail-link-test-{}",
        pinrail_host::random_hex(4)
    ));
    let listener = pinrail_host::net::AsyncListener::bind(&socket).unwrap();
    let (asked, mut hellos) = tokio::sync::mpsc::unbounded_channel();
    let release = Arc::new(tokio::sync::Notify::new());
    tokio::spawn(host_holding_a_take_over(listener, asked, release.clone()));
    let link = HostLink::start(
        Connector::Socket {
            socket,
            secret: "secret".to_string(),
        },
        "test",
    );
    link.take_over();
    let mut seen = Vec::new();
    while !seen.contains(&true) {
        let next = tokio::time::timeout(Duration::from_secs(20), hellos.recv()).await;
        seen.push(next.expect("no hello").unwrap());
    }
    link.reconnect();
    tokio::time::sleep(Duration::from_millis(300)).await;
    release.notify_one();
    state_until(&link, |s| matches!(s, HostState::Ready { .. })).await;
    while let Ok(asked) = hellos.try_recv() {
        seen.push(asked);
    }
    link.stop();
    // ready on the connection that asked, with no hello after it
    assert_eq!(seen.last(), Some(&true), "{seen:?}");
}

#[tokio::test]
async fn a_newer_host_is_tried_again_until_it_speaks_this_generation() {
    #[cfg(unix)]
    let dir = tempfile::Builder::new()
        .prefix("pl")
        .tempdir_in("/tmp")
        .unwrap();
    #[cfg(unix)]
    let socket = dir.path().join("host.sock");
    #[cfg(windows)]
    let socket = PathBuf::from(format!(
        r"\\.\pipe\pinrail-link-test-{}",
        pinrail_host::random_hex(4)
    ));
    let listener = pinrail_host::net::AsyncListener::bind(&socket).unwrap();
    tokio::spawn(host_upgraded_after(listener, 2));
    let link = HostLink::start(
        Connector::Socket {
            socket,
            secret: "secret".to_string(),
        },
        "test",
    );
    link.retry_incompatible_every(Duration::from_millis(300));
    let mut states = link.watch();
    let mut seen = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let state = states.borrow_and_update().clone();
        if let HostState::Incompatible { newer, .. } = &state {
            assert_eq!(*newer, Some(true), "{state:?}");
        }
        let ready = matches!(state, HostState::Ready { .. });
        seen.push(state);
        if ready {
            break;
        }
        tokio::select! {
            changed = states.changed() => changed.unwrap(),
            () = tokio::time::sleep_until(deadline) => panic!("{seen:?}"),
        }
    }
    assert!(
        seen.iter()
            .any(|s| matches!(s, HostState::Incompatible { .. })),
        "{seen:?}"
    );
    // no Connecting between the tries of an incompatible host
    let incompatible = seen
        .iter()
        .position(|s| matches!(s, HostState::Incompatible { .. }))
        .unwrap();
    assert!(
        !seen[incompatible..].contains(&HostState::Connecting),
        "{seen:?}"
    );
    link.stop();
}

#[tokio::test]
async fn a_link_with_several_routes_stops_watching_the_network_when_it_stops() {
    let unanswered = |port| Connector::Socket {
        socket: PathBuf::from(format!("/tmp/pinrail-no-such-{port}.sock")),
        secret: String::new(),
    };
    let routes = Connector::Routes(vec![unanswered(1), unanswered(2)]);
    let before = pinrail_host::network::watchers();
    let link = HostLink::start(routes, "test");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while pinrail_host::network::watchers() <= before {
        assert!(tokio::time::Instant::now() < deadline, "not watching");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    link.stop();
    while pinrail_host::network::watchers() > before {
        assert!(
            tokio::time::Instant::now() < deadline,
            "still watching after the link stopped"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn each_connection_of_a_link_has_the_next_number() {
    let folders = folders();
    let _stop = StopHost(folders.data.clone());
    let link = HostLink::start(launcher(&folders), "pinrail-core/test");
    assert_eq!(link.generation(), 0);
    let mut events = link.events();
    let generation = |event: HostEvent| match event {
        HostEvent::Connected { generation, .. } => Some(generation),
        _ => None,
    };
    let next = async |events: &mut broadcast::Receiver<HostEvent>| loop {
        let event = tokio::time::timeout(common::within(15), events.recv())
            .await
            .expect("connected in time")
            .unwrap();
        if let Some(number) = generation(event) {
            return number;
        }
    };
    assert_eq!(next(&mut events).await, 1);
    assert_eq!(link.generation(), 1);
    link.reconnect();
    assert_eq!(next(&mut events).await, 2);
    assert_eq!(link.generation(), 2);
    link.stop();
}
