//! Agents on a server: the core links to the server's host over `ssh`,
//! starts, attaches to and stops runs there, and after a dropped link
//! reconnects, and a window resumes the output where it stopped.
//!
//! The server is a stand-in: an `ssh` that runs the remote command in a
//! home folder of the test's, where the real `pinrail-host` is installed
//! as Pinrail installs it, and the stand-in agent is on the login shell's
//! `PATH`.

#![cfg(unix)]

use crate::common;
use crate::common::free_port;

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use pinrail_core::runtime;
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use common::{App, call};

pub(crate) type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// The `pinrail-host` program, built once for the tests that run it as a
/// server's host.
fn host_program() -> PathBuf {
    static BUILT: OnceLock<PathBuf> = OnceLock::new();
    BUILT
        .get_or_init(|| {
            let cargo = std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into());
            let status = std::process::Command::new(cargo)
                .args([
                    "build",
                    "--quiet",
                    "-p",
                    "pinrail-host",
                    "--bin",
                    "pinrail-host",
                ])
                .current_dir(env!("CARGO_MANIFEST_DIR"))
                .status()
                .unwrap();
            assert!(status.success(), "building pinrail-host failed");
            // the test runs from target/<profile>/deps
            let exe = std::env::current_exe().unwrap();
            let profile = exe.parent().unwrap().parent().unwrap();
            let built = profile.join("pinrail-host");
            // cargo links the program again on every build, even when it
            // is up to date, so it is briefly missing while another test
            // process builds it: the servers run a link to it that is
            // replaced in one step
            let dir = profile.join("remote-tests");
            std::fs::create_dir_all(&dir).unwrap();
            let program = dir.join("pinrail-host");
            let staged = dir.join(format!("pinrail-host.{}", std::process::id()));
            let _ = std::fs::remove_file(&staged);
            let mut tries = 0;
            while let Err(error) = std::fs::hard_link(&built, &staged) {
                tries += 1;
                assert!(tries < 100, "linking {} failed: {error}", built.display());
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            std::fs::rename(&staged, &program).unwrap();
            program
        })
        .clone()
}

pub(crate) fn kill(pid: u32) {
    let _ = std::process::Command::new("kill")
        .args(["-9", &pid.to_string()])
        .stderr(std::process::Stdio::null())
        .status();
}

/// A server in `dir`: a stand-in `ssh` that logs every target in, and runs
/// the remote command in `dir/state/home`, whose host is the real
/// `pinrail-host`, installed where Pinrail installs it.
struct Server {
    ssh: PathBuf,
    state: PathBuf,
}

impl Server {
    fn new(dir: &Path) -> Server {
        use std::os::unix::fs::PermissionsExt;
        let state = dir.join("state");
        let home = state.join("home");
        let bin = home.join(".local/share/pinrail/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(state.join("run")).unwrap();
        std::os::unix::fs::symlink(host_program(), bin.join("pinrail-host")).unwrap();
        // the login shell finds the stand-in agent as `claude`
        let path = common::stand_in_path_as(&home, &["claude"]);
        std::fs::write(home.join(".profile"), format!("PATH=\"{path}\"\n")).unwrap();
        let ssh = dir.join("ssh");
        std::fs::write(
            &ssh,
            format!(
                r#"#!/bin/sh
state='{state}'
for last; do :; done
case "$1" in -M|-O) exit 0 ;; esac
if [ -e "$state/offline" ]; then
  echo "ssh: connect to host box port 22: Connection refused" >&2
  exit 255
fi
[ "$last" = true ] && exit 0
export HOME="$state/home" SHELL=/bin/sh TMPDIR="$state/run" XDG_RUNTIME_DIR="$state/run"
export PINRAIL_DATA_DIR="$HOME/.local/share/pinrail" PINRAIL_HOST_START=detached
# or the agents' folders would be the ones of the person running the tests
unset XDG_CONFIG_HOME CLAUDE_CONFIG_DIR CODEX_HOME COPILOT_HOME GROK_HOME PI_CODING_AGENT_DIR
cd "$HOME"
# the link's connection, which a test drops by its process id
case "$last" in *connect*) echo $$ > "$state/link.pid" ;; esac
# a probe that fails once, as a shell slow to start does
case "$last" in *"sh -s"*) [ -e "$state/fail-probe" ] && rm "$state/fail-probe" && exit 1 ;; esac
exec sh -c "$last"
"#,
                state = state.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o755)).unwrap();
        Server { ssh, state }
    }

    /// Makes the next probe of the server fail.
    fn fail_next_probe(&self) {
        std::fs::write(self.state.join("fail-probe"), "").unwrap();
    }

    /// Puts a stand-in `loginctl` on the login shell's `PATH`, with
    /// lingering off. It turns lingering on when asked, unless `refuse`,
    /// as a system that allows it only to administrators does.
    fn with_loginctl(&self, refuse: bool) {
        use std::os::unix::fs::PermissionsExt;
        let home = self.state.join("home");
        let bin = home.join("system-bin");
        std::fs::create_dir_all(&bin).unwrap();
        let enable = if refuse {
            "echo 'Could not enable linger: Access denied' >&2; exit 1"
        } else {
            "echo yes > \"$HOME/linger\""
        };
        let loginctl = bin.join("loginctl");
        std::fs::write(
            &loginctl,
            format!(
                "#!/bin/sh\ncase \"$1\" in\n  show-user) cat \"$HOME/linger\" 2>/dev/null || echo no ;;\n  enable-linger) {enable} ;;\nesac\n"
            ),
        )
        .unwrap();
        std::fs::set_permissions(&loginctl, std::fs::Permissions::from_mode(0o755)).unwrap();
        let profile = std::fs::read_to_string(home.join(".profile")).unwrap();
        let profile = profile.replacen("PATH=\"", &format!("PATH=\"{}:", bin.display()), 1);
        std::fs::write(home.join(".profile"), profile).unwrap();
    }

    /// Has the login shell's `uname` say Linux on x86-64, whatever this
    /// computer is.
    fn says_it_runs_linux(&self) {
        use std::os::unix::fs::PermissionsExt;
        let home = self.state.join("home");
        let bin = home.join("system-bin");
        std::fs::create_dir_all(&bin).unwrap();
        let uname = bin.join("uname");
        std::fs::write(
            &uname,
            "#!/bin/sh\ncase \"$1\" in -m) echo x86_64 ;; *) echo Linux ;; esac\n",
        )
        .unwrap();
        std::fs::set_permissions(&uname, std::fs::Permissions::from_mode(0o755)).unwrap();
        let profile = std::fs::read_to_string(home.join(".profile")).unwrap();
        let profile = profile.replacen("PATH=\"", &format!("PATH=\"{}:", bin.display()), 1);
        std::fs::write(home.join(".profile"), profile).unwrap();
    }

    /// Turns the server off: SSH can no longer reach it, and its host and
    /// the link's connection end.
    fn go_offline(&self) {
        std::fs::write(self.state.join("offline"), "").unwrap();
        let data = self.state.join("home/.local/share/pinrail");
        if let Some(registration) =
            pinrail_host::registration::Registration::read(&data.join("host/host.json"))
        {
            kill(registration.pid);
        }
        self.drop_link();
    }

    /// Makes SSH refuse to connect, while the host keeps running.
    fn refuse_ssh(&self) {
        std::fs::write(self.state.join("offline"), "").unwrap();
    }

    /// Drops the link's connection, as a network that goes away does.
    fn drop_link(&self) {
        let pid = std::fs::read_to_string(self.state.join("link.pid")).unwrap();
        kill(pid.trim().parse().unwrap());
    }
}

impl Drop for Server {
    /// Stops the host the test's link started, and its holders.
    fn drop(&mut self) {
        let data = self.state.join("home/.local/share/pinrail");
        if let Some(registration) =
            pinrail_host::registration::Registration::read(&data.join("host/host.json"))
        {
            kill(registration.pid);
        }
        if let Ok(holders) = std::fs::read_dir(data.join("host/holders")) {
            for holder in holders.flatten() {
                if let Some(pid) = std::fs::read_to_string(holder.path())
                    .ok()
                    .and_then(|s| s.lines().next()?.trim().parse().ok())
                {
                    kill(pid);
                }
            }
        }
    }
}

/// A core with a server added and linked, served on a port of its own.
struct Linked {
    app: App,
    port: u16,
    host: String,
    server: Server,
    _dir: tempfile::TempDir,
}

async fn linked() -> Linked {
    linked_to(|_| {}).await
}

/// The same, with a server that `change` sets up further.
async fn linked_to(change: impl FnOnce(&Server)) -> Linked {
    linked_with(change, |_| {}).await
}

/// The same, with a core that `configure` sets up further.
async fn linked_with(
    change: impl FnOnce(&Server),
    configure: impl FnOnce(&mut pinrail_core::config::Config) + Send + 'static,
) -> Linked {
    let dir = tempfile::tempdir().unwrap();
    let local = dir.path().join("local");
    let registration = common::host(&local);
    let server = Server::new(dir.path());
    change(&server);
    let ssh = server.ssh.clone();
    let archives = dir.path().join("archives");
    let app = common::app_with(move |config| {
        config.host_archives = Some(archives);
        config.ssh_program = ssh;
        config.session_env = [("SSH_AUTH_SOCK".into(), "/session/agent".into())].into();
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
        configure(config);
    });
    runtime::watch(app.state.clone());
    let (status, added) = call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "p@box"})),
    )
    .await;
    assert_eq!(status, 201, "{added}");
    assert_eq!(added["kind"], "ssh", "{added}");
    let host = added["id"].as_str().unwrap().to_string();
    let (_, checked) = call(&app, "POST", &format!("/api/v1/hosts/{host}/check"), None).await;
    assert_eq!(checked["link"]["install"], "current", "{checked}");
    linked_within(&app, &host).await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let router = app.router.clone();
    tokio::spawn(async move { axum::serve(listener, router).await });
    Linked {
        app,
        port,
        host,
        server,
        _dir: dir,
    }
}

/// Waits until the core's link to `host` is ready.
async fn linked_within(app: &App, host: &str) {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let ready = app.state.runtime().link(host).is_some_and(|link| {
            matches!(link.state(), pinrail_host::link::HostState::Ready { .. })
        });
        if ready {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "the server's host did not link: {:?}",
            app.state.runtime().link(host).map(|link| link.state())
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

impl Linked {
    async fn start(&self, folder: &Path) -> Value {
        let (status, run) = call(
            &self.app,
            "POST",
            "/api/v1/runs",
            Some(json!({"host": self.host, "agent": "claude-code",
                        "folder": folder, "cols": 80, "rows": 24})),
        )
        .await;
        assert_eq!(status, 201, "{run}");
        run["run"].clone()
    }

    async fn run(&self, id: &str) -> Value {
        let (status, run) = call(&self.app, "GET", &format!("/api/v1/runs/{id}"), None).await;
        assert_eq!(status, 200, "{run}");
        run
    }

    async fn attach(&self, terminal: &str, query: &str) -> Socket {
        let (status, body) = call(
            &self.app,
            "POST",
            &format!("/api/v1/terminals/{terminal}/tickets"),
            None,
        )
        .await;
        assert_eq!(status, 201, "{body}");
        let url = format!(
            "ws://127.0.0.1:{}/api/v1/terminals/{terminal}/attach?ticket={}&cols=80&rows=24&{query}",
            self.port,
            body["ticket"].as_str().unwrap()
        );
        let mut request = url.into_client_request().unwrap();
        request
            .headers_mut()
            .insert("origin", "tauri://localhost".parse().unwrap());
        tokio_tungstenite::connect_async(request).await.unwrap().0
    }
}

/// What the window reads.
#[derive(Debug)]
pub(crate) enum Read {
    Text(Value),
    Output(u64, Vec<u8>),
    Snapshot,
    Closed(Option<u16>),
}

/// The next message of the window, which a failure names by what it was
/// `waiting_for`.
pub(crate) async fn read(socket: &mut Socket, waiting_for: &str) -> Read {
    let message = tokio::time::timeout(Duration::from_secs(10), socket.next())
        .await
        .unwrap_or_else(|_| panic!("nothing came within 10 seconds, waiting for {waiting_for}"));
    match message {
        Some(Ok(Message::Text(text))) => Read::Text(serde_json::from_str(&text).unwrap()),
        Some(Ok(Message::Binary(bytes))) => match bytes[0] {
            0x01 => Read::Output(
                u64::from_le_bytes(bytes[1..9].try_into().unwrap()),
                bytes[9..].to_vec(),
            ),
            0x02 => Read::Snapshot,
            other => panic!("binary message {other:#x}"),
        },
        Some(Ok(Message::Close(frame))) => Read::Closed(frame.map(|f| u16::from(f.code))),
        None | Some(Err(_)) => Read::Closed(None),
        Some(Ok(other)) => panic!("{other:?}"),
    }
}

/// Reads until a text message of type `t`, and returns it.
pub(crate) async fn text(socket: &mut Socket, t: &str) -> Value {
    loop {
        match read(socket, &format!("the message {t:?}")).await {
            Read::Text(value) if value["t"] == t => return value,
            Read::Closed(code) => panic!("closed with {code:?} before {t}"),
            _ => {}
        }
    }
}

/// Reads output until it holds `wanted`, checking that each piece starts
/// where the last ended, and returns the offset after it and what came.
pub(crate) async fn output_until(
    socket: &mut Socket,
    mut offset: u64,
    wanted: &str,
) -> (u64, String) {
    let mut seen = Vec::new();
    loop {
        match read(socket, &format!("the output {wanted:?}")).await {
            Read::Output(at, bytes) => {
                assert_eq!(at, offset, "output out of order");
                offset += bytes.len() as u64;
                socket
                    .send(Message::Text(
                        json!({"t": "credit", "bytes": bytes.len()})
                            .to_string()
                            .into(),
                    ))
                    .await
                    .unwrap();
                seen.extend(bytes);
                let text = String::from_utf8_lossy(&seen).into_owned();
                if text.contains(wanted) {
                    return (offset, text);
                }
            }
            Read::Closed(code) => panic!("closed with {code:?} before {wanted:?}"),
            _ => {}
        }
    }
}

/// Waits until the file `name` in `folder` exists, and returns it.
async fn written(folder: &Path, name: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Ok(text) = std::fs::read_to_string(folder.join(name)) {
            return text;
        }
        assert!(Instant::now() < deadline, "the agent wrote no {name}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_on_a_server_starts_attaches_and_stops_through_its_host() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("records"), "").unwrap();

    // Settings shows that the core is linked to the server's host
    let (_, shown) = call(
        &linked.app,
        "GET",
        &format!("/api/v1/hosts/{}", linked.host),
        None,
    )
    .await;
    assert_eq!(shown["link"]["connection"]["state"], "ready", "{shown}");

    let run = linked.start(&folder).await;
    assert_eq!(run["host"], linked.host.as_str());
    let id = run["id"].as_str().unwrap();
    // listed and shown, it names the server as Settings does
    let (_, listed) = call(&linked.app, "GET", "/api/v1/runs", None).await;
    assert_eq!(listed["runs"][0]["host"], linked.host.as_str(), "{listed}");
    assert_eq!(listed["runs"][0]["host_name"], "box", "{listed}");
    assert_eq!(linked.run(id).await["host_name"], "box");
    // its session names the server, whose folder it is
    let (_, session) = call(
        &linked.app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            run["session"]["id"].as_str().unwrap()
        ),
        None,
    )
    .await;
    assert_eq!(
        session["session"]["host"],
        linked.host.as_str(),
        "{session}"
    );
    // this computer's SSH agent is not the server's
    assert_eq!(written(&folder, "ssh_agent").await.trim(), "");
    // the agent runs on the server, in its folder, with its run token,
    // and with the server's data folder, not this computer's
    assert!(!written(&folder, "token").await.is_empty());
    assert_eq!(
        written(&folder, "data_dir").await,
        linked
            .server
            .state
            .join("home/.local/share/pinrail")
            .to_string_lossy()
    );
    let terminal = linked.run(id).await["terminal"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(
        terminal.starts_with(&format!("{}:t_", linked.host)),
        "{terminal}"
    );

    // a window attaches to its terminal and types to it
    let mut socket = linked.attach(&terminal, "history=100").await;
    let hello = text(&mut socket, "hello").await;
    assert_eq!(hello["terminal"], terminal.as_str());
    socket
        .send(Message::Binary(b"\x10hello\r".to_vec().into()))
        .await
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !std::fs::read_to_string(folder.join("heard")).is_ok_and(|h| h.contains("hello")) {
        assert!(Instant::now() < deadline, "the agent heard nothing");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let (status, _) = call(
        &linked.app,
        "POST",
        &format!("/api/v1/runs/{id}/stop"),
        None,
    )
    .await;
    assert!(status.is_success(), "{status}");
    let deadline = Instant::now() + Duration::from_secs(15);
    while linked.run(id).await["state"] != "ended" {
        assert!(Instant::now() < deadline, "the run did not end");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(linked.run(id).await["end_reason"], "stopped");
}

/// An archive in `dir` for an x86-64 Linux server, with this version of
/// the host in another build: the same program with other bytes.
fn archive_of_another_build(dir: &Path) {
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    let staging = dir.join("staging");
    std::fs::create_dir_all(&staging).unwrap();
    let host = staging.join("pinrail-host");
    std::fs::copy(host_program(), &host).unwrap();
    if cfg!(target_os = "macos") {
        // signed again under another identifier, which changes its bytes
        let status = std::process::Command::new("codesign")
            .args(["--force", "--sign", "-", "--identifier", "dev.another"])
            .arg(&host)
            .status()
            .unwrap();
        assert!(status.success());
    } else {
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&host)
            .unwrap();
        file.write_all(b"\0").unwrap();
    }
    let cli = staging.join("pinrail");
    let says = format!("#!/bin/sh\necho 'pinrail {}'\n", pinrail_core::VERSION);
    std::fs::write(&cli, says).unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    let archives = dir.join("archives");
    std::fs::create_dir_all(&archives).unwrap();
    let name = format!(
        "pinrail-host-{}-x86_64-unknown-linux-musl.tar.gz",
        pinrail_core::VERSION
    );
    let status = std::process::Command::new("tar")
        .arg("-czf")
        .arg(archives.join(name))
        .arg("-C")
        .arg(&staging)
        .args(["pinrail-host", "pinrail"])
        .status()
        .unwrap();
    assert!(status.success());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_host_installed_over_the_running_one_takes_over_its_agents() {
    let linked = linked_to(Server::says_it_runs_linux).await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("records"), "").unwrap();
    let run = linked.start(&folder).await;
    let id = run["id"].as_str().unwrap();
    written(&folder, "token").await;
    let data = linked.server.state.join("home/.local/share/pinrail");
    let build = || {
        pinrail_host::registration::Registration::read(&data.join("host/host.json"))
            .and_then(|r| r.build)
    };
    let before = build().unwrap();
    // the server lost its list of devices, which reinstalling repairs
    paired(&linked.app, &linked.host).await;
    // the core reads the list once more after it paired, and would take a
    // list that is gone by then for another computer unpairing this one
    let deadline = Instant::now() + Duration::from_secs(20);
    let db = linked.app.state.runtime().hosts();
    while db.host_devices(&linked.host).unwrap().is_empty() {
        assert!(Instant::now() < deadline, "the devices were not read");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let paths = pinrail_host::paths::Paths::new(&data);
    std::fs::remove_file(paths.devices()).unwrap();

    // the version stays the same, so only the build tells them apart
    archive_of_another_build(linked._dir.path());
    let install = format!("/api/v1/hosts/{}/install", linked.host);
    let (status, installed) = call(&linked.app, "POST", &install, None).await;
    assert_eq!(status, 200, "{installed}");

    let deadline = Instant::now() + Duration::from_secs(20);
    while build().is_none_or(|now| now == before) {
        assert!(Instant::now() < deadline, "the old host still runs");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    linked_within(&linked.app, &linked.host).await;
    paired(&linked.app, &linked.host).await;
    assert_eq!(pinrail_host::pairing::devices(&paths).unwrap().len(), 1);
    // the agent went on, and takes what is sent to it
    assert_eq!(linked.run(id).await["state"], "running");
    common::notify(&folder, "still here").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_host_installed_while_the_direct_route_is_in_use_replaces_the_running_one() {
    let linked = linked_to(Server::says_it_runs_linux).await;
    let (app, host) = (&linked.app, &linked.host);
    let old_key = paired(app, host).await;
    linked_within(app, host).await;
    let on = json!({"addresses": ["127.0.0.1"], "port": free_port()});
    let direct = format!("/api/v1/hosts/{host}/direct");
    assert_eq!(call(app, "PUT", &direct, Some(on)).await.0, 200);
    routed(app, host, "direct").await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("records"), "").unwrap();
    let run = linked.start(&folder).await;
    let id = run["id"].as_str().unwrap();
    written(&folder, "token").await;
    let data = linked.server.state.join("home/.local/share/pinrail");
    let build = || {
        pinrail_host::registration::Registration::read(&data.join("host/host.json"))
            .and_then(|r| r.build)
    };
    let before = build().unwrap();
    // the new host makes a new key, which this computer pairs with again
    let paths = pinrail_host::paths::Paths::new(&data);
    std::fs::remove_file(paths.host_key()).unwrap();

    archive_of_another_build(linked._dir.path());
    let install = format!("/api/v1/hosts/{host}/install");
    let (status, installed) = call(app, "POST", &install, None).await;
    assert_eq!(status, 200, "{installed}");
    assert_ne!(build().unwrap(), before, "the old host still runs");

    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let key = app.state.runtime().hosts().host_key(host).unwrap();
        if key.is_some_and(|key| key != old_key) {
            break;
        }
        assert!(Instant::now() < deadline, "not paired with the new key");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    routed(app, host, "direct").await;
    assert_eq!(linked.run(id).await["state"], "running");
    common::notify(&folder, "still here").await;
}

/// Waits until the core is paired with `host`, and gives the host's key.
async fn paired(app: &App, host: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(key) = app.state.runtime().hosts().host_key(host).unwrap() {
            return key;
        }
        assert!(
            Instant::now() < deadline,
            "the server was not paired, marked as unpaired: {:?}",
            app.state.runtime().hosts().host_unpaired(host)
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_is_paired_once_and_not_again_when_it_reconnects() {
    use pinrail_host::pairing;
    let linked = linked().await;
    let (app, host) = (&linked.app, &linked.host);
    let key = paired(app, host).await;
    let data = linked.server.state.join("home/.local/share/pinrail");
    let paths = pinrail_host::paths::Paths::new(&data);
    let (host_keys, new) = pairing::keys(&paths.host_key()).unwrap();
    assert!(!new);
    assert_eq!(key, pairing::key_text(host_keys.public()));
    let (device, new) =
        pinrail_core::hosts::device::device_keys(&app.state.config().data_dir).unwrap();
    assert!(!new);
    let devices = pairing::devices(&paths).unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(&devices[0].key, device.public());
    assert!(!devices[0].name.is_empty());

    // a device that was taken off the server's list does not add itself
    // again when it reconnects
    std::fs::write(paths.devices(), r#"{"devices":[]}"#).unwrap();
    let mut events = app.state.runtime().link(host).unwrap().events();
    linked.server.drop_link();
    tokio::time::timeout(Duration::from_secs(30), async {
        use pinrail_host::link::HostEvent;
        while !matches!(events.recv().await.unwrap(), HostEvent::Connected { .. }) {}
    })
    .await
    .expect("linked again");
    // the server is marked as no longer paired before pairing could run
    let deadline = Instant::now() + Duration::from_secs(30);
    while !app.state.runtime().hosts().host_unpaired(host).unwrap() {
        assert!(Instant::now() < deadline, "not marked as unpaired");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(pairing::devices(&paths).unwrap(), []);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_paired_device_is_removed_from_a_server_now_or_at_the_next_connection() {
    use pinrail_host::pairing;
    let linked = linked().await;
    let (app, host) = (&linked.app, &linked.host);
    paired(app, host).await;
    let data = linked.server.state.join("home/.local/share/pinrail");
    let paths = pinrail_host::paths::Paths::new(&data);
    pairing::pair(&paths, &[1; 32], "Studio").unwrap();
    pairing::pair(&paths, &[2; 32], "Old laptop").unwrap();
    let names = || -> Vec<String> {
        let devices = pairing::devices(&paths).unwrap();
        devices.into_iter().skip(1).map(|d| d.name).collect()
    };

    let all = format!("/api/v1/hosts/{host}/devices");
    let (status, listed) = call(app, "GET", &all, None).await;
    assert_eq!(status, 200, "{listed}");
    let devices = listed["devices"].as_array().unwrap();
    assert_eq!(devices.len(), 3, "{listed}");
    assert_eq!(devices[0]["this"], true, "{listed}");
    assert_eq!(devices[1]["name"], "Studio", "{listed}");
    assert_eq!(devices[1]["this"], false, "{listed}");

    // this computer stays, and a key that is not listed is not found
    let this = format!("{all}/{}", devices[0]["key"].as_str().unwrap());
    assert_eq!(call(app, "DELETE", &this, None).await.0, 422);
    let unknown = format!("{all}/{}", pairing::key_text(&[9; 32]));
    assert_eq!(call(app, "DELETE", &unknown, None).await.0, 404);

    let studio = format!("{all}/{}", pairing::key_text(&[1; 32]));
    let (status, left) = call(app, "DELETE", &studio, None).await;
    assert_eq!(status, 200, "{left}");
    assert_eq!(left["devices"].as_array().unwrap().len(), 2, "{left}");
    assert_eq!(names(), ["Old laptop"]);

    // one removed while the server is away goes when it connects again
    let db = app.state.runtime().hosts();
    assert!(
        db.remove_host_device(host, &pairing::key_text(&[2; 32]))
            .unwrap()
    );
    linked.server.drop_link();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !names().is_empty() {
        assert!(Instant::now() < deadline, "the device is still paired");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    // removing the server from Pinrail unpairs this computer
    linked_within(app, host).await;
    let (status, _) = call(app, "DELETE", &format!("/api/v1/hosts/{host}"), None).await;
    assert_eq!(status, 204);
    assert_eq!(pairing::devices(&paths).unwrap(), []);
}

/// Every file and folder in `dir`, by its path there.
fn contents(dir: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut folders = vec![dir.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
            let path = entry.path();
            found.push(path.strip_prefix(dir).unwrap().display().to_string());
            if path.is_dir() && !path.is_symlink() {
                folders.push(path);
            }
        }
    }
    found.sort();
    found
}

#[tokio::test(flavor = "multi_thread")]
async fn uninstalling_stops_what_runs_on_the_server_and_leaves_nothing_of_pinrail() {
    let linked = linked().await;
    let (app, host) = (&linked.app, &linked.host);
    let home = linked.server.state.join("home");
    let data = home.join(".local/share/pinrail");
    let programs = home.join(".local/bin");
    std::fs::create_dir_all(&programs).unwrap();
    std::fs::write(data.join("bin/pinrail"), "").unwrap();
    std::os::unix::fs::symlink(data.join("bin/pinrail"), programs.join("pinrail")).unwrap();
    // an agent connected, with a file of a session's, a run and a terminal
    std::fs::create_dir_all(home.join(".claude")).unwrap();
    std::fs::write(
        home.join(".claude/settings.json"),
        r#"{"model":"opus","hooks":{"Stop":[{"hooks":[{"type":"command","command":"mine"}]}]}}"#,
    )
    .unwrap();
    call(app, "PUT", "/api/v1/hosts/skill", Some(skill("one"))).await;
    let agent = format!("/api/v1/hosts/{host}/agents/claude-code");
    let (status, connected) = call(app, "PUT", &agent, None).await;
    assert_eq!(status, 200, "{connected}");
    std::fs::create_dir_all(data.join("sessions/s1")).unwrap();
    std::fs::write(data.join("sessions/s1/notes.txt"), "notes").unwrap();
    let folder = home.join("project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("records"), "").unwrap();
    let run = linked.start(&folder).await;
    let id = run["id"].as_str().unwrap();
    written(&folder, "token").await;
    let (status, shell) = call(app, "POST", "/api/v1/shells", Some(json!({"host": host}))).await;
    assert_eq!(status, 201, "{shell}");
    let registration =
        pinrail_host::registration::Registration::read(&data.join("host/host.json")).unwrap();
    let sockets = std::fs::read_to_string(data.join("host/socket_dir")).unwrap();

    paired(app, host).await;
    let install = format!("/api/v1/hosts/{host}/install");
    let (status, left) = call(app, "DELETE", &install, None).await;
    assert_eq!(status, 200, "{left}");

    // and the pairing went with the server's key
    assert_eq!(app.state.runtime().hosts().host_key(host).unwrap(), None);
    // the server stays, and can be installed on again
    assert_eq!(left["link"]["install"], "needed", "{left}");
    assert_eq!(left["link"]["connection"], Value::Null, "{left}");
    // the run ended as stopped, and its session stays
    let run = linked.run(id).await;
    assert_eq!(run["state"], "ended", "{run}");
    let session = format!(
        "/api/v1/sessions/claude-code/{}",
        run["session"]["id"].as_str().unwrap()
    );
    assert_eq!(call(app, "GET", &session, None).await.0, 200);
    let (_, shells) = call(app, "GET", "/api/v1/shells", None).await;
    assert_eq!(shells["shells"], json!([]));
    assert!(!registration.may_be_live(), "the host still runs");

    assert!(!data.exists(), "{:?}", contents(&data));
    assert!(!Path::new(&sockets).exists(), "{sockets}");
    assert_eq!(contents(&programs), Vec::<String>::new());
    // the person's own settings stay, without Pinrail's
    assert!(!home.join(".claude/skills/pinrail/SKILL.md").exists());
    let settings = std::fs::read_to_string(home.join(".claude/settings.json")).unwrap();
    assert!(
        settings.contains("mine") && settings.contains("opus"),
        "{settings}"
    );
    assert!(!settings.contains("pinrail"), "{settings}");
    // the core does not link to it, which would start a host again: the
    // server is known to have no host now
    assert!(!app.state.logins().linkable(host));
    assert!(!app.state.logins().installing_on(host));
    assert!(app.state.runtime().link(host).is_none());
    assert!(!data.exists(), "{:?}", contents(&data));
}

#[tokio::test(flavor = "multi_thread")]
async fn uninstalling_leaves_files_that_are_not_pinrail_s() {
    let linked = linked().await;
    let home = linked.server.state.join("home");
    let data = home.join(".local/share/pinrail");
    std::fs::create_dir_all(home.join(".local/bin")).unwrap();
    std::fs::write(home.join(".local/bin/pinrail"), "someone else's").unwrap();
    std::fs::write(data.join("notes.txt"), "mine").unwrap();
    let install = format!("/api/v1/hosts/{}/install", linked.host);
    let (status, left) = call(&linked.app, "DELETE", &install, None).await;
    assert_eq!(status, 200, "{left}");
    assert_eq!(contents(&data), ["notes.txt"]);
    assert_eq!(
        std::fs::read_to_string(home.join(".local/bin/pinrail")).unwrap(),
        "someone else's"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_where_the_app_keeps_its_data_is_not_uninstalled_from() {
    let linked = linked().await;
    let data = linked.server.state.join("home/.local/share/pinrail");
    std::fs::write(data.join("pinrail.db"), "").unwrap();
    let install = format!("/api/v1/hosts/{}/install", linked.host);
    let (status, refused) = call(&linked.app, "DELETE", &install, None).await;
    assert_eq!(status, 409, "{refused}");
    assert!(data.join("bin/pinrail-host").exists());
    linked_within(&linked.app, &linked.host).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn after_a_dropped_link_a_window_gets_the_output_it_missed_once() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("records"), "").unwrap();
    let run = linked.start(&folder).await;
    let id = run["id"].as_str().unwrap();
    written(&folder, "token").await;
    let terminal = linked.run(id).await["terminal"]
        .as_str()
        .unwrap()
        .to_string();

    let mut socket = linked.attach(&terminal, "history=100").await;
    text(&mut socket, "hello").await;
    let begin = text(&mut socket, "snapshot_begin").await;
    loop {
        if let Read::Text(value) = read(&mut socket, "the snapshot's end").await
            && value["t"] == "snapshot_end"
        {
            break;
        }
    }
    let cut = begin["cut"].as_u64().unwrap();
    common::notify(&folder, "first").await;
    let (offset, _) = output_until(&mut socket, cut, "first").await;

    // the link drops, and the agent goes on while it is down
    linked.server.drop_link();
    common::notify(&folder, "second").await;

    // the window stays open, and gets what it missed once, and nothing it
    // had again
    let (_, missed) = output_until(&mut socket, offset, "second").await;
    assert!(!missed.contains("first"), "{missed:?}");

    // a window that attaches again, as after a longer outage, resumes from
    // where it stopped
    linked_within(&linked.app, &linked.host).await;
    let mut again = linked
        .attach(&terminal, &format!("history=100&resume_from={offset}"))
        .await;
    text(&mut again, "hello").await;
    let resume = text(&mut again, "resume").await;
    assert_eq!(resume["offset"], offset);
    let (_, missed) = output_until(&mut again, offset, "second").await;
    assert!(!missed.contains("first"), "{missed:?}");
}

/// Sends `body` to `path` of the forwarder at `url` with the run's token,
/// as the `pinrail` command of the run does, and returns the status and
/// the body of the response.
async fn forwarded(url: &str, path: &str, token: Option<&str>, body: Value) -> (u16, Value) {
    let (url, path, token) = (url.to_string(), path.to_string(), token.map(str::to_string));
    tokio::task::spawn_blocking(move || {
        use std::io::{Read, Write};
        let address = url.trim_start_matches("http://");
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        let body = body.to_string();
        let auth = token
            .map(|t| format!("authorization: Run {t}\r\n"))
            .unwrap_or_default();
        write!(
            stream,
            "POST {path} HTTP/1.1\r\nhost: {address}\r\n{auth}content-type: application/json\r\n\
             content-length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        let status = response[9..12].parse().unwrap();
        let body = response
            .split_once("\r\n\r\n")
            .map(|(_, b)| b)
            .unwrap_or("");
        (status, serde_json::from_str(body).unwrap_or(Value::Null))
    })
    .await
    .unwrap()
}

/// Whether the core has a stage called `title`.
async fn has_stage(app: &App, title: &str) -> bool {
    let (_, found) = call(app, "GET", &format!("/api/v1/stages?q={title}"), None).await;
    found["stages"]
        .as_array()
        .is_some_and(|stages| stages.iter().any(|s| s.to_string().contains(title)))
}

#[tokio::test(flavor = "multi_thread")]
async fn an_upload_from_a_server_tells_the_extension_that_the_files_are_elsewhere() {
    use crate::browser_link::{CHROME, Served, hear, pair, say, tab};
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    let run = linked.start(&folder).await;
    let token = written(&folder, "token").await;
    let url = written(&folder, "url").await;
    let session = run["session"]["agent_session"].as_str().unwrap();
    let id = common::sid(&linked.app, "claude-code", session);
    let served = Served {
        app: linked.app,
        port: linked.port,
    };
    let (browser, _) = pair(&served.app, CHROME, &["browser:link"]).await;
    let mut shared = tab(7, &id);
    shared["sessions"][0]["actions"] = json!(true);
    let mut socket = served.link(&browser, json!([shared])).await;

    let path = format!("/api/v1/sessions/claude-code/{session}/browser/commands");
    let asking =
        json!({"command": "upload", "params": {"selector": "#f", "files": ["/srv/a.txt"]}});
    let asked = tokio::spawn(async move { forwarded(&url, &path, Some(&token), asking).await });
    let sent = hear(&mut socket).await;
    assert_eq!(sent["params"]["remote"], true, "{sent}");
    say(
        &mut socket,
        json!({"t": "reply", "id": sent["id"], "ok": false, "error": "files_needed", "message": "Send them."}),
    )
    .await;
    let (code, answer) = asked.await.unwrap();
    assert_eq!((code, &answer["error"]), (409, &json!("files_needed")));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_pinrail_command_on_a_server_reaches_the_core_and_waits_while_the_link_is_down() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    let run = linked.start(&folder).await;
    let token = written(&folder, "token").await;
    // the run reaches its host's forwarder, which server.json there names
    let url = written(&folder, "url").await;
    assert!(url.starts_with("http://127.0.0.1:"), "{url:?}");
    let info: Value = serde_json::from_str(
        &std::fs::read_to_string(
            linked
                .server
                .state
                .join("home/.local/share/pinrail/server.json"),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(info["url"], url.as_str());
    let session = run["session"]["agent_session"].as_str().unwrap();
    let status = format!("/api/v1/sessions/claude-code/{session}/status");

    // a status crosses to the core and comes back with its answer
    let (code, answer) = forwarded(
        &url,
        &status,
        Some(&token),
        json!({"text": "Readingtheserver", "kind": "start"}),
    )
    .await;
    assert_eq!(code, 200, "{answer}");
    assert_eq!(answer["stage"]["text"], "Readingtheserver", "{answer}");
    // without the token of a run on the server, nothing crosses
    let (code, _) = forwarded(&url, &status, None, json!({"text": "x", "kind": "step"})).await;
    assert_eq!(code, 401);

    // while the link is down, statuses are answered at once, and reach
    // the core in order once it is back
    linked.server.drop_link();
    let deadline = Instant::now() + Duration::from_secs(10);
    while linked
        .app
        .state
        .runtime()
        .link(&linked.host)
        .is_some_and(|l| matches!(l.state(), pinrail_host::link::HostState::Ready { .. }))
    {
        assert!(Instant::now() < deadline, "the link did not drop");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    for title in ["Firstwhiledown", "Secondwhiledown"] {
        let (code, answer) = forwarded(
            &url,
            &status,
            Some(&token),
            json!({"text": title, "kind": "start"}),
        )
        .await;
        assert_eq!((code, answer), (202, json!({"queued": true})));
    }
    linked_within(&linked.app, &linked.host).await;
    let deadline = Instant::now() + Duration::from_secs(10);
    while !has_stage(&linked.app, "Secondwhiledown").await {
        assert!(
            Instant::now() < deadline,
            "the queued statuses did not arrive"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(has_stage(&linked.app, "Firstwhiledown").await);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_on_a_server_uses_the_pinrail_installed_with_its_host() {
    use std::os::unix::fs::PermissionsExt;
    let linked = linked_to(|server| {
        let home = server.state.join("home");
        // the server's own app put its command first on the PATH
        for folder in [".local/bin", ".local/share/pinrail/bin"] {
            let pinrail = home.join(folder).join("pinrail");
            std::fs::create_dir_all(pinrail.parent().unwrap()).unwrap();
            std::fs::write(&pinrail, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&pinrail, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let profile = std::fs::read_to_string(home.join(".profile")).unwrap();
        let first = format!("PATH=\"{}:", home.join(".local/bin").display());
        std::fs::write(
            home.join(".profile"),
            profile.replacen("PATH=\"", &first, 1),
        )
        .unwrap();
    })
    .await;
    let home = linked.server.state.join("home");
    let folder = home.join("project");
    std::fs::create_dir_all(&folder).unwrap();
    linked.start(&folder).await;
    let installed = home.join(".local/share/pinrail/bin/pinrail");
    let installed = installed.to_string_lossy();
    assert_eq!(written(&folder, "cli").await, installed);
    assert_eq!(written(&folder, "on_path").await.trim(), installed);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_on_a_server_has_stopped_once_its_run_has_ended() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("listen"), "").unwrap();
    let run = linked.start(&folder).await;
    let id = run["id"].as_str().unwrap();
    let session = run["session"]["id"].as_str().unwrap();
    let nowhere = linked.server.state.join("nowhere");
    let checked = || {
        let now = chrono::Utc::now();
        let app = &linked.app.state;
        app.reviews().check_presence(&nowhere, now).unwrap();
        let presence = common::db(&linked.app)
            .presence("claude-code", session)
            .unwrap()
            .unwrap();
        (presence.state, presence.stop_reason)
    };

    // its process is one of the server's: this computer has none like it
    let report = pinrail_core::db::Report {
        event: pinrail_core::db::ReportEvent::Working,
        at: chrono::Utc::now(),
        process: Some((i64::from(std::process::id()), "on the server".to_string())),
        origin: Default::default(),
        transcript_path: None,
        agent_turn: None,
        cut: false,
        source: Default::default(),
    };
    let now = chrono::Utc::now();
    let reviews = linked.app.state.reviews();
    reviews
        .report("claude-code", session, &report, false, now)
        .unwrap();
    assert_eq!(checked(), ("working".to_string(), None));

    // the agent is killed, and no hook says so
    let (row, _) = linked.app.state.runtime().run(id).unwrap().unwrap();
    kill(u32::try_from(row.process.unwrap().0).unwrap());
    let deadline = Instant::now() + Duration::from_secs(20);
    while linked.run(id).await["state"] != "ended" {
        assert!(Instant::now() < deadline, "the run did not end");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(
        checked(),
        ("stopped".to_string(), Some("exited".to_string()))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn pinrail_on_the_server_answers_another_computers_agent_at_once() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    linked.start(&folder).await;
    let token = written(&folder, "token").await;
    let url = written(&folder, "url").await;

    // Pinrail opens on the server and takes its host over
    let data = linked.server.state.join("home/.local/share/pinrail");
    let registration =
        pinrail_host::registration::Registration::read(&data.join("host/host.json")).unwrap();
    let on_server = common::app_with(move |config| {
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
    });
    runtime::watch(on_server.state.clone());
    let deadline = Instant::now() + Duration::from_secs(20);
    while local_state(&on_server).await != "taken_over" {
        assert!(
            Instant::now() < deadline,
            "{}",
            local_state(&on_server).await
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    call(&on_server, "POST", "/api/v1/hosts/local/take-over", None).await;
    while local_state(&on_server).await != "ready" {
        assert!(
            Instant::now() < deadline,
            "{}",
            local_state(&on_server).await
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // the agent the first computer started asks something: it learns at
    // once that this Pinrail does not know its run
    let asked = tokio::time::timeout(
        Duration::from_secs(10),
        forwarded(
            &url,
            "/api/v1/questions",
            Some(&token),
            json!({"questions": []}),
        ),
    )
    .await;
    let (code, answer) = asked.expect("the request waited for an answer");
    assert_eq!(code, 401, "{answer}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_report_of_another_computers_run_stays_on_the_server_for_it() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    let run = linked.start(&folder).await;
    let token = written(&folder, "token").await;
    let url = written(&folder, "url").await;
    let session = run["session"]["agent_session"].as_str().unwrap();
    let status = format!("/api/v1/sessions/claude-code/{session}/status");

    // a hook's report of a run another computer started there
    let (code, _) = forwarded(
        &url,
        "/api/v1/sessions/claude-code/s-theirs/reports",
        Some("their-token"),
        json!({"event": "stop"}),
    )
    .await;
    assert_eq!(code, 202);
    // once this core has looked at it, statuses are answered at once again
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let (code, answer) = forwarded(
            &url,
            &status,
            Some(&token),
            json!({"text": "Lookingaround", "kind": "start"}),
        )
        .await;
        if code == 200 {
            break;
        }
        assert_eq!(code, 202, "{answer}");
        assert!(
            Instant::now() < deadline,
            "the report held the statuses back"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // and the report waits on the server for the computer whose run it is
    let outbox = linked
        .server
        .state
        .join("home/.local/share/pinrail/host/outbox.jsonl");
    let kept = std::fs::read_to_string(outbox).unwrap();
    let paths: Vec<String> = kept
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter_map(|e| e["request"]["path"].as_str().map(str::to_string))
        .collect();
    assert_eq!(paths, ["/api/v1/sessions/claude-code/s-theirs/reports"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_sent_while_the_link_is_down_is_typed_once_it_is_back() {
    use pinrail_core::db::{Report, ReportEvent, Source};
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("listen"), "").unwrap();
    let run = linked.start(&folder).await;
    written(&folder, "token").await;
    let session = run["session"]["id"].as_str().unwrap();
    let now = chrono::Utc::now();
    let started = Report {
        event: ReportEvent::Started { source: None },
        at: now,
        process: None,
        origin: Default::default(),
        transcript_path: None,
        agent_turn: None,
        cut: false,
        source: Source::Hook,
    };
    linked
        .app
        .state
        .reviews()
        .report("claude-code", session, &started, true, now)
        .unwrap();

    linked.server.refuse_ssh();
    linked.server.drop_link();
    let link = linked.app.state.runtime().link(&linked.host).unwrap();
    tokio::time::timeout(
        Duration::from_secs(10),
        link.watch()
            .wait_for(|s| !matches!(s, pinrail_host::link::HostState::Ready { .. })),
    )
    .await
    .expect("the link did not drop")
    .unwrap();
    let (status, sent) = call(
        &linked.app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{session}/messages"),
        Some(json!({"text": "Fix the path."})),
    )
    .await;
    assert_eq!(status, 201, "{sent}");
    // the one try at typing it fails while the link is down
    tokio::time::sleep(Duration::from_millis(300)).await;

    std::fs::remove_file(linked.server.state.join("offline")).unwrap();
    link.reconnect();
    linked_within(&linked.app, &linked.host).await;
    let deadline = Instant::now() + Duration::from_secs(10);
    let heard = || std::fs::read_to_string(folder.join("heard")).unwrap_or_default();
    while !heard().contains("Fix the path.") {
        assert!(Instant::now() < deadline, "not typed: {:?}", heard());
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // and only once
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(heard().matches("Fix the path.").count(), 1);
}

/// The skill as the app sends it, with `sha` in its front matter.
fn skill(sha: &str) -> Value {
    use base64::Engine;
    let text = format!(
        "---\nname: pinrail\nmetadata:\n  managed-by: Pinrail\n  sha: {sha}\n  base: {sha}\n---\nUse Pinrail.\n"
    );
    json!({
        "files": [{"path": "SKILL.md", "data": base64::engine::general_purpose::STANDARD.encode(text)}],
        "sha": sha,
        "base": sha,
    })
}

/// The state of the agent `id` in a listing of a server's agents.
fn state_of(listing: &Value, id: &str) -> String {
    listing["agents"]
        .as_array()
        .and_then(|agents| agents.iter().find(|agent| agent["id"] == id))
        .and_then(|agent| agent["state"].as_str())
        .unwrap_or_default()
        .to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_on_a_server_is_connected_kept_up_to_date_and_disconnected() {
    let linked = linked().await;
    let (app, host) = (&linked.app, &linked.host);
    let home = linked.server.state.join("home");
    std::fs::create_dir_all(home.join(".claude")).unwrap();
    let skill_md = home.join(".claude/skills/pinrail/SKILL.md");

    // nothing to write before the app sends the skill
    let agent = format!("/api/v1/hosts/{host}/agents/claude-code");
    let (status, refused) = call(app, "PUT", &agent, None).await;
    assert_eq!(status, 502, "{refused}");

    // the agents of a server just added are set up once the skill is there:
    // turned off, so that the test connects the agent itself
    let automatic = async |on: bool| {
        let change = json!({"agents": {"auto_update": on}});
        let (status, changed) = call(app, "PATCH", "/api/v1/settings", Some(change)).await;
        assert_eq!(status, 200, "{changed}");
    };
    automatic(false).await;
    let (status, _) = call(app, "PUT", "/api/v1/hosts/skill", Some(skill("one"))).await;
    assert_eq!(status, 204);
    let (status, listed) = call(app, "GET", &format!("/api/v1/hosts/{host}/agents"), None).await;
    assert_eq!(status, 200, "{listed}");
    assert_eq!(state_of(&listed, "claude-code"), "absent", "{listed}");

    let (status, connected) = call(app, "PUT", &agent, None).await;
    assert_eq!(status, 200, "{connected}");
    assert_eq!(
        state_of(&connected, "claude-code"),
        "connected",
        "{connected}"
    );
    assert!(
        std::fs::read_to_string(&skill_md)
            .unwrap()
            .contains("sha: one")
    );
    let settings = std::fs::read_to_string(home.join(".claude/settings.json")).unwrap();
    assert!(settings.contains("hook claude-code"), "{settings}");

    // a new skill from the app is written on the server at once
    automatic(true).await;
    call(app, "PUT", "/api/v1/hosts/skill", Some(skill("two"))).await;
    let deadline = Instant::now() + Duration::from_secs(10);
    while !std::fs::read_to_string(&skill_md)
        .unwrap()
        .contains("sha: two")
    {
        assert!(
            Instant::now() < deadline,
            "the skill on the server was not updated"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let (status, gone) = call(app, "DELETE", &agent, None).await;
    assert_eq!(status, 200, "{gone}");
    assert_eq!(state_of(&gone, "claude-code"), "absent", "{gone}");
    assert!(!skill_md.exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_never_ran_on_a_server_is_found_by_its_program_and_connected() {
    let linked = linked().await;
    let (app, host) = (&linked.app, &linked.host);
    let home = linked.server.state.join("home");
    let runtime = app.state.runtime();
    // the server has `claude`, which makes its folder when it first runs
    assert!(!home.join(".claude").exists());
    let (status, listed) = call(app, "GET", &format!("/api/v1/hosts/{host}/agents"), None).await;
    assert_eq!(status, 200, "{listed}");
    let found: Vec<&Value> = listed["agents"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|agent| agent["found"] == true)
        .map(|agent| &agent["id"])
        .collect();
    assert_eq!(found, ["claude-code"], "{listed}");

    runtime.set_skill(skill("one"));
    assert_eq!(runtime.set_up_agents(host).await.unwrap(), ["claude-code"]);
    assert!(home.join(".claude/skills/pinrail/SKILL.md").exists());
    let settings = std::fs::read_to_string(home.join(".claude/settings.json")).unwrap();
    assert!(settings.contains("hook claude-code"), "{settings}");
}

/// Stands between a server's link and its host, and can make the host
/// carry out two calls that write the skill in the wrong order, as a host
/// that runs them at the same time may.
struct Reordering {
    /// Whether the next call that writes the skill is held back.
    hold_next: std::sync::atomic::AtomicBool,
    /// Whether a call is held back now.
    holding: tokio::sync::watch::Sender<bool>,
    /// The calls that write the skill sent to the host, by their ids.
    sent: std::sync::Mutex<std::collections::HashSet<u64>>,
    /// How many of them the host answered.
    answered: tokio::sync::watch::Sender<usize>,
}

impl Reordering {
    /// How long a call is held back when no other one follows it.
    const HOLD: Duration = Duration::from_secs(2);

    /// Links the server again through the stand-in, and waits until the
    /// update made at each connection is over.
    async fn on(linked: &Linked) -> std::sync::Arc<Reordering> {
        let state = &linked.server.state;
        let file = state.join("home/.local/share/pinrail/host/host.json");
        let mut registration: Value =
            serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let host = PathBuf::from(registration["socket"].as_str().unwrap());
        let socket = state.join("between");
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        registration["socket"] = json!(socket);
        std::fs::write(&file, registration.to_string()).unwrap();

        let between = std::sync::Arc::new(Reordering {
            hold_next: false.into(),
            holding: tokio::sync::watch::Sender::new(false),
            sent: Default::default(),
            answered: tokio::sync::watch::Sender::new(0),
        });
        let accepting = between.clone();
        tokio::spawn(async move {
            while let Ok((link, _)) = listener.accept().await {
                let host = tokio::net::UnixStream::connect(&host).await.unwrap();
                let (from_link, to_link) = link.into_split();
                let (from_host, to_host) = host.into_split();
                tokio::spawn(accepting.clone().calls(from_link, to_host));
                tokio::spawn(accepting.clone().answers(from_host, to_link));
            }
        });
        linked.server.drop_link();
        between.answered(1).await;
        between
    }

    /// Passes on what the link sends. A call held back goes to the host
    /// once the host answered the next one, or after [`Self::HOLD`].
    async fn calls(
        self: std::sync::Arc<Self>,
        from: tokio::net::unix::OwnedReadHalf,
        mut to: tokio::net::unix::OwnedWriteHalf,
    ) {
        use pinrail_host::frame::{self, Frame, FrameReader};
        let mut from = FrameReader::new(from);
        let mut held: Option<(Frame, tokio::time::Instant)> = None;
        let mut answered = self.answered.subscribe();
        loop {
            let until = held.as_ref().map(|(_, until)| *until);
            let read = tokio::select! {
                read = from.next() => Some(read),
                _ = tokio::time::timeout_at(
                    until.unwrap_or_else(tokio::time::Instant::now),
                    answered.changed(),
                ), if until.is_some() => None,
            };
            let Some(read) = read else {
                let (call, _) = held.take().unwrap();
                self.holding.send_replace(false);
                if frame::write(&mut to, &call).await.is_err() {
                    return;
                }
                continue;
            };
            let Ok(Some(mut frame)) = read else { return };
            let mut message: Value = serde_json::from_slice(&frame.payload).unwrap_or_default();
            match message["method"].as_str() {
                // without compression, so that the frames can be read here
                Some("hello") => {
                    message["params"]["features"] = json!([]);
                    frame = Frame::json(&message);
                }
                Some("machine.update_skills" | "machine.connect") => {
                    self.sent
                        .lock()
                        .unwrap()
                        .insert(message["id"].as_u64().unwrap());
                    if self
                        .hold_next
                        .swap(false, std::sync::atomic::Ordering::SeqCst)
                    {
                        answered.mark_unchanged();
                        held = Some((frame, tokio::time::Instant::now() + Self::HOLD));
                        self.holding.send_replace(true);
                        continue;
                    }
                    // the call held back waits for this one's answer
                    if let Some((_, until)) = &mut held {
                        *until += Duration::from_secs(30);
                    }
                }
                _ => {}
            }
            if frame::write(&mut to, &frame).await.is_err() {
                return;
            }
        }
    }

    /// Passes on what the host sends, and counts the answers to the calls
    /// that write the skill.
    async fn answers(
        self: std::sync::Arc<Self>,
        from: tokio::net::unix::OwnedReadHalf,
        mut to: tokio::net::unix::OwnedWriteHalf,
    ) {
        use pinrail_host::frame::{self, FrameReader};
        let mut from = FrameReader::new(from);
        while let Ok(Some(frame)) = from.next().await {
            if frame::write(&mut to, &frame).await.is_err() {
                return;
            }
            let message: Value = serde_json::from_slice(&frame.payload).unwrap_or_default();
            if message["method"].is_null()
                && let Some(id) = message["id"].as_u64()
                && self.sent.lock().unwrap().remove(&id)
            {
                self.answered.send_modify(|answered| *answered += 1);
            }
        }
    }

    fn hold_next(&self) {
        self.hold_next
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    /// Waits until a call is held back.
    async fn holding(&self) {
        let mut holding = self.holding.subscribe();
        tokio::time::timeout(Duration::from_secs(10), holding.wait_for(|held| *held))
            .await
            .expect("no call wrote the skill")
            .unwrap();
    }

    /// Waits until the host answered `count` calls that write the skill.
    async fn answered(&self, count: usize) {
        let mut answered = self.answered.subscribe();
        tokio::time::timeout(Duration::from_secs(30), answered.wait_for(|n| *n >= count))
            .await
            .unwrap_or_else(|_| panic!("the host did not answer {count} calls"))
            .unwrap();
    }
}

/// A server whose Claude Code has the skill `one`, linked through a
/// [`Reordering`], and the path of that skill.
async fn linked_reordering() -> (Linked, std::sync::Arc<Reordering>, PathBuf) {
    let linked = linked().await;
    let home = linked.server.state.join("home");
    std::fs::create_dir_all(home.join(".claude")).unwrap();
    let runtime = linked.app.state.runtime();
    runtime.set_skill(skill("one"));
    // now, so that it does not happen during the test
    runtime.set_up_agents(&linked.host).await.unwrap();
    let skill_md = home.join(".claude/skills/pinrail/SKILL.md");
    assert!(skill_md.exists());
    let between = Reordering::on(&linked).await;
    (linked, between, skill_md)
}

#[tokio::test(flavor = "multi_thread")]
async fn the_newer_of_two_skills_sent_together_is_left_on_a_server() {
    let (linked, between, skill_md) = linked_reordering().await;
    let app = &linked.app;

    between.hold_next();
    call(app, "PUT", "/api/v1/hosts/skill", Some(skill("two"))).await;
    between.holding().await;
    call(app, "PUT", "/api/v1/hosts/skill", Some(skill("three"))).await;
    // another server does not wait for this one
    let other = app.state.runtime().update_skills("another");
    let other = tokio::time::timeout(Reordering::HOLD / 2, other).await;
    assert!(other.is_ok(), "another server waited for this one");

    between.answered(3).await;
    let left = std::fs::read_to_string(&skill_md).unwrap();
    assert!(left.contains("sha: three"), "{left}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_connected_while_a_newer_skill_is_sent_has_the_newer_one() {
    let (linked, between, skill_md) = linked_reordering().await;
    let app = &linked.app;
    let agent = format!("/api/v1/hosts/{}/agents/claude-code", linked.host);
    let (status, gone) = call(app, "DELETE", &agent, None).await;
    assert_eq!(status, 200, "{gone}");
    assert!(!skill_md.exists());

    between.hold_next();
    let newer = async {
        between.holding().await;
        call(app, "PUT", "/api/v1/hosts/skill", Some(skill("two"))).await;
    };
    let ((status, connected), ()) = tokio::join!(call(app, "PUT", &agent, None), newer);
    assert_eq!(status, 200, "{connected}");

    between.answered(3).await;
    let left = std::fs::read_to_string(&skill_md).unwrap();
    assert!(left.contains("sha: two"), "{left}");
}

/// The probe of a server added and checked, with a stand-in `loginctl`
/// that refuses to turn lingering on, or not.
async fn checked_with_loginctl(refuse: bool) -> Value {
    let dir = tempfile::tempdir().unwrap();
    let server = Server::new(dir.path());
    server.with_loginctl(refuse);
    let ssh = server.ssh.clone();
    let app = common::app_with(move |config| config.ssh_program = ssh);
    let (status, added) = call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "p@box"})),
    )
    .await;
    assert_eq!(status, 201, "{added}");
    let host = added["id"].as_str().unwrap();
    let (_, checked) = call(&app, "POST", &format!("/api/v1/hosts/{host}/check"), None).await;
    assert_eq!(checked["link"]["install"], "current", "{checked}");
    checked["link"]["probe"].clone()
}

#[tokio::test]
async fn a_server_with_lingering_off_has_it_turned_on_when_it_allows() {
    let probe = checked_with_loginctl(false).await;
    assert_eq!(probe["linger"], true, "{probe}");
}

#[tokio::test]
async fn a_server_that_refuses_lingering_reports_it_off() {
    let probe = checked_with_loginctl(true).await;
    assert_eq!(probe["linger"], false, "{probe}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_new_session_page_browses_a_server_s_folders_and_offers_its_recent_ones() {
    let linked = linked().await;
    let home = linked.server.state.join("home");
    let folder = home.join("project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::create_dir_all(home.join("notes")).unwrap();

    // the server's home folder, and a folder in it
    let (status, listing) = call(
        &linked.app,
        "GET",
        &format!("/api/v1/hosts/{}/folders", linked.host),
        None,
    )
    .await;
    assert_eq!(status, 200, "{listing}");
    let names = listing["folders"].as_array().unwrap();
    assert!(names.contains(&json!("project")), "{listing}");
    assert!(names.contains(&json!("notes")), "{listing}");
    let (_, inside) = call(
        &linked.app,
        "GET",
        &format!("/api/v1/hosts/{}/folders?path=~/project", linked.host),
        None,
    )
    .await;
    assert_eq!(inside["path"], json!(folder), "{inside}");

    // a folder a session on the server started in is among the server's
    // recent folders, and not among this computer's
    linked.start(&folder).await;
    let (status, recent) = call(
        &linked.app,
        "GET",
        &format!("/api/v1/folders/recent?host={}", linked.host),
        None,
    )
    .await;
    assert_eq!(status, 200, "{recent}");
    let first = &recent["folders"][0];
    assert_eq!(first["folder"], json!(folder), "{recent}");
    assert_eq!(first["exists"], true, "{recent}");
    let (_, here) = call(&linked.app, "GET", "/api/v1/folders/recent", None).await;
    let here = here["folders"].as_array().unwrap();
    assert!(
        !here.iter().any(|f| f["folder"] == json!(folder)),
        "{here:?}"
    );

    // a folder Claude Code worked in on the server before Pinrail saw it is
    // suggested too, named by its agent
    let old = home.join("old");
    std::fs::create_dir_all(&old).unwrap();
    let sessions = home.join(".claude/projects/-old");
    std::fs::create_dir_all(&sessions).unwrap();
    std::fs::write(
        sessions.join("s1.jsonl"),
        format!("{}\n", json!({ "cwd": old })),
    )
    .unwrap();
    let (_, recent) = call(
        &linked.app,
        "GET",
        &format!("/api/v1/folders/recent?host={}", linked.host),
        None,
    )
    .await;
    let suggested = recent["folders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["folder"] == json!(old))
        .unwrap_or_else(|| panic!("{recent}"));
    assert_eq!(suggested["agent"], "claude-code", "{recent}");
}

/// Claude Code's transcript lines for a person's prompt and the agent's
/// reply to it.
fn claude_turn(prompt_id: &str, prompt: &str, reply: &str) -> String {
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    [
        json!({"type": "user", "promptId": prompt_id, "origin": {"kind": "human"},
            "isSidechain": false, "timestamp": now, "message": {"role": "user", "content": prompt}}),
        json!({"type": "assistant", "isSidechain": false, "timestamp": now,
            "message": {"role": "assistant", "content": [{"type": "text", "text": reply}]}}),
    ]
    .iter()
    .map(|line| format!("{line}\n"))
    .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turn_on_a_server_whose_stop_hook_was_lost_takes_its_reply_from_the_transcript_there() {
    use pinrail_core::db::{Report, ReportEvent, Source};
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("records"), "").unwrap();
    let run = linked.start(&folder).await;
    written(&folder, "token").await;
    let session = (
        run["session"]["agent"].as_str().unwrap().to_string(),
        run["session"]["id"].as_str().unwrap().to_string(),
    );
    let transcript = linked
        .server
        .state
        .join("home/.claude/projects/project/s1.jsonl");
    std::fs::create_dir_all(transcript.parent().unwrap()).unwrap();

    // the prompt hook reports the turn and the transcript on the server
    std::fs::write(&transcript, claude_turn("p1", "Check the notes", "")).unwrap();
    let now = chrono::Utc::now();
    let prompt = Report {
        event: ReportEvent::Prompt {
            prompt: Some("Check the notes".into()),
        },
        at: now,
        process: None,
        origin: Default::default(),
        transcript_path: Some(transcript.to_string_lossy().into_owned()),
        agent_turn: Some("p1".into()),
        cut: false,
        source: Source::Hook,
    };
    linked
        .app
        .state
        .reviews()
        .report(&session.0, &session.1, &prompt, true, now)
        .unwrap();
    // the agent replies, its Stop hook is lost, and only the terminal
    // says the turn is done
    std::fs::write(
        &transcript,
        claude_turn("p1", "Check the notes", "The notes cover every change."),
    )
    .unwrap();
    common::record(&folder, "state=done:app=claude-code").await;

    let db = common::db(&linked.app);
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let turns = db.turns(&session.0, &session.1).unwrap();
        let reply = turns
            .first()
            .and_then(|t| t.replies.last())
            .map(|r| r.text.clone());
        if reply.as_deref() == Some("The notes cover every change.") {
            break;
        }
        assert!(Instant::now() < deadline, "{turns:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_skill_can_be_shared_from_a_thread_outside_the_runtime_while_a_server_is_linked() {
    let linked = linked().await;
    // the app sends the skill as it starts, on its main thread
    let app = linked.app.state.clone();
    let shared = std::thread::spawn(move || runtime::share_skill(&app, skill("s1"))).join();
    assert!(shared.is_ok(), "sharing the skill panicked");
    assert_eq!(linked.app.state.runtime().skill().unwrap()["sha"], "s1");
}

/// Bytes that are not all alike, so that a part out of place shows.
fn bytes(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i * 7 % 251) as u8).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_attached_to_a_session_on_a_server_lands_in_its_folder_there() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("records"), "").unwrap();
    let run = linked.start(&folder).await;
    let (agent, id) = (
        run["session"]["agent"].as_str().unwrap(),
        run["session"]["id"].as_str().unwrap(),
    );
    // larger than a few pieces, and not a whole number of parts
    let sent = bytes(300 * 1024 + 123);
    let (status, saved) = crate::api::put_bytes(
        &linked.app,
        &format!("/api/v1/sessions/{agent}/{id}/files/shot.png"),
        "application/octet-stream",
        sent.clone(),
        true,
    )
    .await;
    assert_eq!(status, 201, "{saved}");
    // the message names the file's path on the server
    let there = linked.server.state.join(format!(
        "home/.local/share/pinrail/sessions/{agent}/{id}/files/shot.png"
    ));
    assert_eq!(saved["path"], json!(there), "{saved}");
    assert_eq!(saved["name"], "shot.png");
    assert_eq!(std::fs::read(&there).unwrap(), sent);
}

#[tokio::test(flavor = "multi_thread")]
async fn files_attached_before_a_start_on_a_server_are_named_by_their_path_there() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("records"), "").unwrap();
    let (status, staged) = crate::api::put_bytes(
        &linked.app,
        "/api/v1/staged-files/d1/notes.txt",
        "application/octet-stream",
        b"the notes".to_vec(),
        true,
    )
    .await;
    assert_eq!(status, 201, "{staged}");
    let (status, started) = call(
        &linked.app,
        "POST",
        "/api/v1/runs",
        Some(
            json!({"host": linked.host, "agent": "claude-code", "folder": folder,
                    "task": "Read the notes", "files": {"draft": "d1", "names": ["notes.txt"]},
                    "cols": 80, "rows": 24}),
        ),
    )
    .await;
    assert_eq!(status, 201, "{started}");
    let (agent, id) = (
        started["session"]["agent"].as_str().unwrap(),
        started["session"]["id"].as_str().unwrap(),
    );
    let there = linked.server.state.join(format!(
        "home/.local/share/pinrail/sessions/{agent}/{id}/files/notes.txt"
    ));
    assert_eq!(std::fs::read(&there).unwrap(), b"the notes");
    // the first message, in the agent's command, names it there
    let argv = common::db(&linked.app)
        .run_argv(started["run"]["id"].as_str().unwrap())
        .unwrap()
        .unwrap();
    let named = there.to_string_lossy().into_owned();
    assert!(argv.iter().any(|a| a.contains(&named)), "{argv:?}");
}

/// The route of the server's link, once it is connected by `route`.
async fn routed(app: &App, host: &str, route: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let status = app.state.runtime().server_status(host);
        if let Some(status) = &status
            && status["state"] == "ready"
            && status["route"] == route
        {
            return status.clone();
        }
        assert!(
            Instant::now() < deadline,
            "not connected by {route}: {status:?}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_connects_directly_once_direct_connections_are_on() {
    let linked = linked().await;
    let (app, host) = (&linked.app, &linked.host);
    paired(app, host).await;
    linked_within(app, host).await;
    routed(app, host, "ssh").await;

    let direct = format!("/api/v1/hosts/{host}/direct");
    let (status, found) = call(app, "GET", &direct, None).await;
    assert_eq!(status, 200, "{found}");
    assert!(found["addresses"].is_array(), "{found}");
    assert_eq!(found["direct"], Value::Null, "{found}");

    let refused = json!({"addresses": ["0.0.0.0"]});
    assert_eq!(call(app, "PUT", &direct, Some(refused)).await.0, 422);
    let port = free_port();
    let on = json!({"addresses": ["127.0.0.1"], "port": port});
    let (status, set) = call(app, "PUT", &direct, Some(on)).await;
    assert_eq!(status, 200, "{set}");
    assert_eq!(
        set["direct"],
        json!({"addresses": ["127.0.0.1"], "port": port})
    );
    let status = routed(app, host, "direct").await;
    assert_eq!(status["address"], "127.0.0.1", "{status}");
    assert_eq!(status["network"], "other", "{status}");
    // the link works as it did over SSH
    let (status, folders) = call(app, "GET", &format!("/api/v1/hosts/{host}/folders"), None).await;
    assert_eq!(status, 200, "{folders}");

    let (status, off) = call(app, "DELETE", &direct, None).await;
    assert_eq!(status, 200, "{off}");
    assert_eq!(off["direct"], Value::Null, "{off}");
    routed(app, host, "ssh").await;
    assert!(std::net::TcpStream::connect(("127.0.0.1", port)).is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_started_before_the_forwarder_is_recorded_still_reaches_it() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    // as right after the server connects, before its forwarder answers
    linked.app.state.runtime().forget_forwarder(&linked.host);
    linked.start(&folder).await;
    let url = written(&folder, "url").await;
    let info: Value = serde_json::from_str(
        &std::fs::read_to_string(
            linked
                .server
                .state
                .join("home/.local/share/pinrail/server.json"),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(info["url"], url.as_str());
}

/// `pinrail-host pair-code` run on the server as a person runs it there,
/// and the lines it prints.
struct PairCode {
    child: std::process::Child,
    input: std::process::ChildStdin,
    lines: std::sync::mpsc::Receiver<String>,
}

impl Drop for PairCode {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl PairCode {
    fn start(server: &Server, port: u16) -> PairCode {
        use std::io::BufRead;
        use std::process::Stdio;
        let home = server.state.join("home");
        let mut child =
            std::process::Command::new(home.join(".local/share/pinrail/bin/pinrail-host"))
                .args([
                    "pair-code",
                    "--address",
                    "127.0.0.1",
                    "--port",
                    &port.to_string(),
                ])
                .env("HOME", &home)
                .env("SHELL", "/bin/sh")
                .env("TMPDIR", server.state.join("run"))
                .env("XDG_RUNTIME_DIR", server.state.join("run"))
                .env("PINRAIL_DATA_DIR", home.join(".local/share/pinrail"))
                .env("PINRAIL_HOST_START", "detached")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
        let input = child.stdin.take().unwrap();
        let output = std::io::BufReader::new(child.stdout.take().unwrap());
        let (send, lines) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in output.lines().map_while(Result::ok) {
                let _ = send.send(line);
            }
        });
        PairCode {
            child,
            input,
            lines,
        }
    }

    fn line_with(&self, wanted: &str) -> String {
        loop {
            let line = self
                .lines
                .recv_timeout(Duration::from_secs(30))
                .unwrap_or_else(|_| panic!("no line with {wanted:?}"));
            if line.contains(wanted) {
                return line;
            }
        }
    }

    fn answer(&mut self, yes: bool) {
        use std::io::Write;
        self.input
            .write_all(if yes { b"y\n" } else { b"n\n" })
            .unwrap();
    }
}

/// The state of the pairing `id` once it has left `waiting`.
async fn paired_by_code(app: &App, id: &str) -> Value {
    let (status, state) = call(
        app,
        "GET",
        &format!("/api/v1/hosts/pairings/{id}?wait=true"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{state}");
    assert_ne!(state["state"], "waiting", "{state}");
    state
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_paired_with_a_code_is_added_and_connects_directly() {
    let dir = tempfile::tempdir().unwrap();
    let registration = common::host(&dir.path().join("local"));
    let server = Server::new(dir.path());
    let app = common::app_with(move |config| {
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
    });
    runtime::watch(app.state.clone());

    let mut pairing = PairCode::start(&server, free_port());
    let link = pairing.line_with("pinrail://pair?").trim().to_string();
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/hosts/pairings",
        Some(json!({"link": link, "name": "pi"})),
    )
    .await;
    assert_eq!(status, 201, "{started}");
    let code = started["code"].as_str().unwrap().to_string();
    // the server shows the same code, and the person there confirms it
    let asks = pairing.line_with("asks to pair");
    assert!(asks.contains(&code), "{asks} does not show {code}");
    pairing.answer(true);
    let done = paired_by_code(&app, started["id"].as_str().unwrap()).await;
    assert_eq!(done["state"], "paired", "{done}");
    assert_eq!(done["host"]["name"], "pi", "{done}");
    assert_eq!(done["host"]["kind"], "direct", "{done}");
    let host = done["host"]["id"].as_str().unwrap().to_string();

    let status = routed(&app, &host, "direct").await;
    assert_eq!(status["address"], "127.0.0.1", "{status}");
    let (status, folders) = call(&app, "GET", &format!("/api/v1/hosts/{host}/folders"), None).await;
    assert_eq!(status, 200, "{folders}");
    let (_, listed) = call(&app, "GET", &format!("/api/v1/hosts/{host}"), None).await;
    assert_eq!(listed["link"]["state"], "paired", "{listed}");
    assert_eq!(listed["link"]["connection"]["state"], "ready", "{listed}");
    // recorded once the link has asked the host about itself
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    loop {
        let (_, shown) = call(&app, "GET", &format!("/api/v1/hosts/{host}"), None).await;
        if shown["system"] == std::env::consts::OS {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "{shown}");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(listed["link"].get("install"), None, "{listed}");

    // the same link works once, SSH does not reach the server, and its
    // direct connection cannot be turned off
    let (status, again) = call(
        &app,
        "POST",
        "/api/v1/hosts/pairings",
        Some(json!({"link": link, "name": "pi again"})),
    )
    .await;
    assert_eq!(status, 502, "{again}");
    let (_, hosts) = call(&app, "GET", "/api/v1/hosts", None).await;
    assert_eq!(hosts["hosts"].as_array().unwrap().len(), 2, "{hosts}");
    let check = format!("/api/v1/hosts/{host}/check");
    assert_eq!(call(&app, "POST", &check, None).await.0, 422);
    let direct = format!("/api/v1/hosts/{host}/direct");
    assert_eq!(call(&app, "DELETE", &direct, None).await.0, 422);

    // removing it unpairs this computer on the server
    let (status, _) = call(&app, "DELETE", &format!("/api/v1/hosts/{host}"), None).await;
    assert_eq!(status, 204);
    let data = server.state.join("home/.local/share/pinrail");
    let devices = pinrail_host::pairing::devices(&pinrail_host::paths::Paths::new(&data)).unwrap();
    assert_eq!(devices, []);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_whose_code_the_person_refuses_is_not_added() {
    let dir = tempfile::tempdir().unwrap();
    let server = Server::new(dir.path());
    let app = common::app();

    let (status, bad) = call(
        &app,
        "POST",
        "/api/v1/hosts/pairings",
        Some(json!({"link": "https://pinrail.dev"})),
    )
    .await;
    assert_eq!(status, 422, "{bad}");
    assert_eq!(bad["violations"][0]["path"], "link", "{bad}");

    let mut pairing = PairCode::start(&server, free_port());
    let link = pairing.line_with("pinrail://pair?").trim().to_string();
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/hosts/pairings",
        Some(json!({"link": link})),
    )
    .await;
    assert_eq!(status, 201, "{started}");
    pairing.line_with("asks to pair");
    pairing.answer(false);
    let id = started["id"].as_str().unwrap();
    let done = paired_by_code(&app, id).await;
    assert_eq!(done["state"], "refused", "{done}");
    let (_, hosts) = call(&app, "GET", "/api/v1/hosts", None).await;
    assert_eq!(hosts["hosts"].as_array().unwrap().len(), 1, "{hosts}");
    // a pairing that ended is forgotten once read
    let (status, _) = call(&app, "GET", &format!("/api/v1/hosts/pairings/{id}"), None).await;
    assert_eq!(status, 404);

    // the link worked once: with no device paired, the server no longer
    // listens on the address it added for it
    let (status, used) = call(
        &app,
        "POST",
        "/api/v1/hosts/pairings",
        Some(json!({"link": link})),
    )
    .await;
    assert_eq!(status, 502, "{used}");
    let message = used["message"].as_str().unwrap_or_default();
    assert!(message.contains("could not reach the host"), "{used}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_pairing_cancelled_here_is_not_paired_at_the_server() {
    let dir = tempfile::tempdir().unwrap();
    let server = Server::new(dir.path());
    let app = common::app();
    let mut pairing = PairCode::start(&server, free_port());
    let link = pairing.line_with("pinrail://pair?").trim().to_string();
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/hosts/pairings",
        Some(json!({"link": link})),
    )
    .await;
    assert_eq!(status, 201, "{started}");
    pairing.line_with("asks to pair");
    let id = started["id"].as_str().unwrap();
    let pairing_url = format!("/api/v1/hosts/pairings/{id}");
    assert_eq!(call(&app, "DELETE", &pairing_url, None).await.0, 204);
    // the person at the server says yes too late
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    pairing.answer(true);
    let exited = tokio::task::spawn_blocking(move || pairing.child.wait().unwrap())
        .await
        .unwrap();
    assert!(!exited.success(), "{exited:?}");
    let data = server.state.join("home/.local/share/pinrail");
    let devices = pinrail_host::pairing::devices(&pinrail_host::paths::Paths::new(&data)).unwrap();
    assert_eq!(devices, []);
    let (_, hosts) = call(&app, "GET", "/api/v1/hosts", None).await;
    assert_eq!(hosts["hosts"].as_array().unwrap().len(), 1, "{hosts}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_pairing_that_added_its_server_cannot_be_cancelled() {
    let dir = tempfile::tempdir().unwrap();
    let server = Server::new(dir.path());
    let app = common::app();
    let mut pairing = PairCode::start(&server, free_port());
    let link = pairing.line_with("pinrail://pair?").trim().to_string();
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/hosts/pairings",
        Some(json!({"link": link})),
    )
    .await;
    assert_eq!(status, 201, "{started}");
    pairing.line_with("asks to pair");
    pairing.answer(true);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    loop {
        let (_, hosts) = call(&app, "GET", "/api/v1/hosts", None).await;
        // the server, added by its address, takes its machine's name
        if hosts["hosts"][1]["name"]
            .as_str()
            .is_some_and(|n| n != "127.0.0.1")
        {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "{hosts}");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let id = started["id"].as_str().unwrap();
    let (status, ended) = call(
        &app,
        "DELETE",
        &format!("/api/v1/hosts/pairings/{id}"),
        None,
    )
    .await;
    assert_eq!(status, 409, "{ended}");
}

#[tokio::test(flavor = "multi_thread")]
async fn pinrail_on_a_server_in_use_shows_its_own_host_in_use_and_takes_it_over() {
    let first = linked().await;
    // Pinrail opens on the server, and finds its host used by the first
    let data = first.server.state.join("home/.local/share/pinrail");
    let registration =
        pinrail_host::registration::Registration::read(&data.join("host/host.json")).unwrap();
    let on_server = common::app_with(move |config| {
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
    });
    runtime::watch(on_server.state.clone());
    let deadline = Instant::now() + Duration::from_secs(20);
    while local_state(&on_server).await != "taken_over" {
        assert!(
            Instant::now() < deadline,
            "{}",
            local_state(&on_server).await
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // taking it over
    let (status, taken) = call(&on_server, "POST", "/api/v1/hosts/local/take-over", None).await;
    assert_eq!(status, 200, "{taken}");
    let deadline = Instant::now() + Duration::from_secs(20);
    while local_state(&on_server).await != "ready" {
        assert!(
            Instant::now() < deadline,
            "{}",
            local_state(&on_server).await
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let server_state = || {
        first
            .app
            .state
            .runtime()
            .server_status(&first.host)
            .map(|s| s["state"].clone())
    };
    let deadline = Instant::now() + Duration::from_secs(20);
    while server_state() != Some(json!("taken_over")) {
        assert!(Instant::now() < deadline, "{:?}", server_state());
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_computer_takes_a_server_in_use_only_on_request() {
    let first = linked().await;
    let local = first._dir.path().join("second");
    let registration = common::host(&local);
    let ssh = first.server.ssh.clone();
    let second = common::app_with(move |config| {
        config.ssh_program = ssh;
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
    });
    runtime::watch(second.state.clone());
    let (status, added) = call(
        &second,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "p@box"})),
    )
    .await;
    assert_eq!(status, 201, "{added}");
    let other = added["id"].as_str().unwrap().to_string();
    call(
        &second,
        "POST",
        &format!("/api/v1/hosts/{other}/check"),
        None,
    )
    .await;
    // the server is in use, and the second computer leaves it to the first
    // the link may not be registered yet when the first poll runs
    let in_use = |app: &App, host: &str| {
        app.state
            .runtime()
            .server_status(host)
            .is_some_and(|s| s["state"] == "taken_over")
    };
    let deadline = Instant::now() + Duration::from_secs(20);
    while !in_use(&second, &other) {
        assert!(
            Instant::now() < deadline,
            "the second computer took the server: {:?}",
            second.state.runtime().server_status(&other)
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(
        first
            .app
            .state
            .runtime()
            .server_status(&first.host)
            .unwrap()["state"],
        "ready"
    );

    let found = second.state.runtime().server_status(&other).unwrap();
    assert_eq!(found["lost"], false, "{found}");
    assert_eq!(found["by"]["agents"], 0, "{found}");
    for key in ["name", "since"] {
        assert!(found["by"][key].is_string(), "{found}");
    }

    // until it takes the server over, and the first waits
    let take_over = format!("/api/v1/hosts/{other}/take-over");
    let (status, taken) = call(&second, "POST", &take_over, None).await;
    assert_eq!(status, 200, "{taken}");
    linked_within(&second, &other).await;
    let deadline = Instant::now() + Duration::from_secs(20);
    while !in_use(&first.app, &first.host) {
        assert!(
            Instant::now() < deadline,
            "the first computer kept the server"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let lost = first.app.state.runtime().server_status(&first.host);
    assert_eq!(lost.unwrap()["lost"], true);

    // and the first takes it back
    let take_over = format!("/api/v1/hosts/{}/take-over", first.host);
    let (status, taken) = call(&first.app, "POST", &take_over, None).await;
    assert_eq!(status, 200, "{taken}");
    linked_within(&first.app, &first.host).await;
    let deadline = Instant::now() + Duration::from_secs(20);
    while !in_use(&second, &other) {
        assert!(
            Instant::now() < deadline,
            "the second computer kept the server"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// A core paired by code with a server that listens on 127.0.0.1, with the
/// addresses `unreachable` this computer cannot reach; the core and the
/// host's id.
async fn a_server_paired_by_code(
    dir: &Path,
    unreachable: Vec<std::net::IpAddr>,
) -> (App, Server, PairCode, String) {
    let registration = common::host(&dir.join("local"));
    let server = Server::new(dir);
    let app = common::app_with(move |config| {
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
        config.unreachable = unreachable;
    });
    runtime::watch(app.state.clone());
    let mut pairing = PairCode::start(&server, free_port());
    let link = pairing.line_with("pinrail://pair?").trim().to_string();
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/hosts/pairings",
        Some(json!({"link": link, "name": "pi"})),
    )
    .await;
    assert_eq!(status, 201, "{started}");
    pairing.line_with("asks to pair");
    pairing.answer(true);
    let done = paired_by_code(&app, started["id"].as_str().unwrap()).await;
    let host = done["host"]["id"].as_str().unwrap().to_string();
    routed(&app, &host, "direct").await;
    (app, server, pairing, host)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_paired_with_a_code_keeps_an_address_this_computer_cannot_reach_out() {
    let dir = tempfile::tempdir().unwrap();
    let localhost: std::net::IpAddr = "127.0.0.1".parse().unwrap();
    let (app, _server, _pairing, host) = a_server_paired_by_code(dir.path(), vec![localhost]).await;
    let direct = format!("/api/v1/hosts/{host}/direct");
    let (_, before) = call(&app, "GET", &direct, None).await;

    let elsewhere = json!({"addresses": ["127.0.0.1"], "port": free_port()});
    let (status, refused) = call(&app, "PUT", &direct, Some(elsewhere)).await;
    assert_eq!(status, 422, "{refused}");
    assert!(
        refused["violations"][0]["message"]
            .as_str()
            .unwrap()
            .contains("could not reach pi"),
        "{refused}"
    );
    // the server listens as it did, and the link still works
    let (_, after) = call(&app, "GET", &direct, None).await;
    assert_eq!(after["direct"], before["direct"], "{after}");
    let (status, _) = call(&app, "GET", &format!("/api/v1/hosts/{host}/folders"), None).await;
    assert_eq!(status, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_paired_with_a_code_moves_to_a_port_this_computer_reaches() {
    let dir = tempfile::tempdir().unwrap();
    let (app, _server, _pairing, host) = a_server_paired_by_code(dir.path(), Vec::new()).await;
    let direct = format!("/api/v1/hosts/{host}/direct");
    let port = free_port();
    let moved = json!({"addresses": ["127.0.0.1"], "port": port});
    let (status, set) = call(&app, "PUT", &direct, Some(moved.clone())).await;
    assert_eq!(status, 200, "{set}");
    assert_eq!(set["direct"], moved, "{set}");
    let status = routed(&app, &host, "direct").await;
    assert_eq!(status["address"], "127.0.0.1", "{status}");
    let (status, _) = call(&app, "GET", &format!("/api/v1/hosts/{host}/folders"), None).await;
    assert_eq!(status, 200);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_removed_while_offline_gives_the_command_that_unpairs_this_computer() {
    use pinrail_host::pairing;
    let linked = linked().await;
    let (app, host) = (&linked.app, &linked.host);
    paired(app, host).await;
    let data = linked.server.state.join("home/.local/share/pinrail");
    let paths = pinrail_host::paths::Paths::new(&data);
    assert_eq!(pairing::devices(&paths).unwrap().len(), 1);
    linked.server.go_offline();

    let (status, removed) = call(app, "DELETE", &format!("/api/v1/hosts/{host}"), None).await;
    assert_eq!(status, 200, "{removed}");
    let command = removed["unpair_command"].as_str().unwrap().to_string();
    // the server still trusts this computer, until the command runs there
    assert_eq!(pairing::devices(&paths).unwrap().len(), 1);
    let home = linked.server.state.join("home");
    let ran = std::process::Command::new("sh")
        .args(["-c", &command])
        .env("HOME", &home)
        .env("PINRAIL_DATA_DIR", &data)
        .output()
        .unwrap();
    assert!(ran.status.success(), "{ran:?}");
    assert_eq!(pairing::devices(&paths).unwrap(), []);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_paired_with_a_code_removed_while_offline_gives_the_installers_command() {
    use pinrail_host::pairing;
    let dir = tempfile::tempdir().unwrap();
    let (app, server, _pairing, host) = a_server_paired_by_code(dir.path(), Vec::new()).await;
    let data = server.state.join("home/.local/share/pinrail");
    let paths = pinrail_host::paths::Paths::new(&data);
    assert_eq!(pairing::devices(&paths).unwrap().len(), 1);
    // the server's host stops, and the link with it
    let registration =
        pinrail_host::registration::Registration::read(&paths.registration()).unwrap();
    kill(registration.pid);
    let deadline = Instant::now() + Duration::from_secs(10);
    while app.state.runtime().server_status(&host).unwrap()["state"] == "ready" {
        assert!(Instant::now() < deadline, "the link stayed up");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let (status, removed) = call(&app, "DELETE", &format!("/api/v1/hosts/{host}"), None).await;
    assert_eq!(status, 200, "{removed}");
    let command = removed["unpair_command"].as_str().unwrap().to_string();
    // the installer puts pinrail-host on the PATH, wherever the host is,
    // as inside Pinrail.app on a Mac, and not where SSH installs it
    let _ = std::fs::remove_dir_all(data.join("bin"));
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink(host_program(), bin.join("pinrail-host")).unwrap();
    let ran = std::process::Command::new("sh")
        .args(["-c", &command])
        .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
        .env("HOME", server.state.join("home"))
        .env("PINRAIL_DATA_DIR", &data)
        .output()
        .unwrap();
    assert!(ran.status.success(), "{command}: {ran:?}");
    assert_eq!(pairing::devices(&paths).unwrap(), []);
}

/// The state of the link to this computer's own host, as Settings shows it.
async fn local_state(app: &App) -> Value {
    let (_, hosts) = call(app, "GET", "/api/v1/hosts", None).await;
    hosts["hosts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|h| h["id"] == "local")
        .unwrap()["link"]["state"]
        .clone()
}

/// Removes this computer from the devices the host on `server` pairs, as
/// another computer does in Settings.
async fn unpair_elsewhere(server: &Server, app: &App) {
    let data = server.state.join("home/.local/share/pinrail");
    let registration = pinrail_host::registration::Registration::read(
        &pinrail_host::paths::Paths::new(&data).registration(),
    )
    .unwrap();
    let key = pinrail_core::hosts::device::device_key(&app.state.config().data_dir).unwrap();
    tokio::task::spawn_blocking(move || {
        pinrail_host::client::Client::observe(&registration)
            .unwrap()
            .call("machine.unpair", json!({ "device": key }))
            .unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_that_another_computer_unpaired_this_one_from_connects_over_ssh_until_paired_again()
 {
    use pinrail_host::pairing;
    let linked = linked().await;
    let (app, host) = (&linked.app, &linked.host);
    paired(app, host).await;
    let port = free_port();
    let on = json!({"addresses": ["127.0.0.1"], "port": port});
    let direct = format!("/api/v1/hosts/{host}/direct");
    assert_eq!(call(app, "PUT", &direct, Some(on)).await.0, 200);
    routed(app, host, "direct").await;

    unpair_elsewhere(&linked.server, app).await;
    routed(app, host, "ssh").await;
    // the server's list of devices, read once it is linked, says so
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let (_, listed) = call(app, "GET", &format!("/api/v1/hosts/{host}"), None).await;
        if listed["unpaired"] == true {
            break;
        }
        assert!(Instant::now() < deadline, "not unpaired: {listed}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    // and it stays removed, over reconnects too
    let paths =
        pinrail_host::paths::Paths::new(&linked.server.state.join("home/.local/share/pinrail"));
    let mut events = app.state.runtime().link(host).unwrap().events();
    linked.server.drop_link();
    tokio::time::timeout(Duration::from_secs(30), async {
        use pinrail_host::link::HostEvent;
        while !matches!(events.recv().await.unwrap(), HostEvent::Connected { .. }) {}
    })
    .await
    .expect("linked again");
    assert_eq!(pairing::devices(&paths).unwrap(), []);
    assert_eq!(
        app.state.runtime().server_status(host).unwrap()["route"],
        "ssh"
    );

    // a Pair again that cannot reach the server leaves it unpaired
    linked.server.refuse_ssh();
    let (status, failed) = call(
        app,
        "POST",
        &format!("/api/v1/hosts/{host}/pair-again"),
        None,
    )
    .await;
    assert_eq!(status, 502, "{failed}");
    assert_eq!(failed["error"], "unavailable", "{failed}");
    let (_, listed) = call(app, "GET", &format!("/api/v1/hosts/{host}"), None).await;
    assert_eq!(listed["unpaired"], true, "{listed}");
    std::fs::remove_file(linked.server.state.join("offline")).unwrap();

    let (status, again) = call(
        app,
        "POST",
        &format!("/api/v1/hosts/{host}/pair-again"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{again}");
    assert_eq!(again["unpaired"], false, "{again}");
    assert_eq!(pairing::devices(&paths).unwrap().len(), 1);
    routed(app, host, "direct").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_paired_with_a_code_that_unpaired_this_computer_pairs_again_in_place() {
    let dir = tempfile::tempdir().unwrap();
    let (app, server, _pairing, host) = a_server_paired_by_code(dir.path(), Vec::new()).await;
    unpair_elsewhere(&server, &app).await;
    let deadline = Instant::now() + Duration::from_secs(30);
    let listed = loop {
        let (_, listed) = call(&app, "GET", &format!("/api/v1/hosts/{host}"), None).await;
        if listed["link"]["connection"]["state"] == "unpaired" {
            break listed;
        }
        assert!(Instant::now() < deadline, "{listed}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert_eq!(listed["unpaired"], true, "{listed}");

    // a new link pairs the same server again, keeping its id
    let mut pairing = PairCode::start(&server, free_port());
    let link = pairing.line_with("pinrail://pair?").trim().to_string();
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/hosts/pairings",
        Some(json!({"link": link, "name": "another name"})),
    )
    .await;
    assert_eq!(status, 201, "{started}");
    pairing.line_with("asks to pair");
    pairing.answer(true);
    let done = paired_by_code(&app, started["id"].as_str().unwrap()).await;
    assert_eq!(done["state"], "paired", "{done}");
    assert_eq!(done["host"]["id"], host.as_str(), "{done}");
    assert_eq!(done["host"]["name"], "pi", "{done}");
    assert_eq!(done["host"]["unpaired"], false, "{done}");
    routed(&app, &host, "direct").await;
    let (_, hosts) = call(&app, "GET", "/api/v1/hosts", None).await;
    assert_eq!(hosts["hosts"].as_array().unwrap().len(), 2, "{hosts}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_connected_server_is_told_to_unpair_this_computer_however_soon_its_link_stops() {
    use pinrail_host::pairing;
    // the links are brought in line with the servers all the time
    let linked = linked_with(
        |_| {},
        |config| config.link_servers_every = Duration::from_millis(5),
    )
    .await;
    let (app, host) = (&linked.app, &linked.host);
    paired(app, host).await;
    linked_within(app, host).await;
    let (status, removed) = call(app, "DELETE", &format!("/api/v1/hosts/{host}"), None).await;
    assert_eq!(status, 204, "{removed}");
    let data = linked.server.state.join("home/.local/share/pinrail");
    let paths = pinrail_host::paths::Paths::new(&data);
    assert_eq!(pairing::devices(&paths).unwrap(), []);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_added_again_under_another_ssh_name_does_not_take_it_over() {
    let linked = linked().await;
    let (app, host) = (&linked.app, &linked.host);
    paired(app, host).await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    let run = linked.start(&folder).await;

    let (status, added) = call(
        app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "p@box-alias", "name": "alias"})),
    )
    .await;
    assert_eq!(status, 201, "{added}");
    let alias = added["id"].as_str().unwrap().to_string();
    let first = added_name(app, host).await;
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let (_, checked) = call(app, "POST", &format!("/api/v1/hosts/{alias}/check"), None).await;
        if checked["link"]["duplicate_of"] == first.as_str() {
            break;
        }
        assert!(Instant::now() < deadline, "{checked}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // the first keeps its link and its agent, and the second is not linked
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert!(app.state.runtime().server_status(&alias).is_none());
    assert_eq!(app.state.runtime().hosts().host_key(&alias).unwrap(), None);
    assert_eq!(
        app.state.runtime().server_status(host).unwrap()["state"],
        "ready"
    );
    let id = run["id"].as_str().unwrap();
    assert_eq!(linked.run(id).await["state"], "running");
}

/// The name of the host `id`.
async fn added_name(app: &App, id: &str) -> String {
    let (_, host) = call(app, "GET", &format!("/api/v1/hosts/{id}"), None).await;
    host["name"].as_str().unwrap().to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_window_keeps_its_control_and_size_after_the_link_drops() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("records"), "").unwrap();
    let run = linked.start(&folder).await;
    let id = run["id"].as_str().unwrap();
    written(&folder, "token").await;
    let terminal = linked.run(id).await["terminal"]
        .as_str()
        .unwrap()
        .to_string();
    let size = || async {
        let link = linked.app.state.runtime().link(&linked.host).unwrap();
        let listed = link.call("terminal.list", json!({})).await.unwrap();
        let own = terminal.split_once(':').unwrap().1.to_string();
        let found = listed
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["terminal"] == own.as_str())
            .unwrap()
            .clone();
        (found["cols"].clone(), found["rows"].clone())
    };
    let sized = |cols: u64, rows: u64| async move {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let now = size().await;
            if now == (json!(cols), json!(rows)) {
                return;
            }
            assert!(Instant::now() < deadline, "the terminal is {now:?}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };

    let mut socket = linked
        .attach(&terminal, "history=100&cols=80&rows=24")
        .await;
    text(&mut socket, "hello").await;
    loop {
        if let Read::Text(value) = read(&mut socket, "the snapshot's end").await
            && value["t"] == "snapshot_end"
        {
            break;
        }
    }
    for message in [
        json!({"t": "control", "take": true}),
        json!({"t": "resize", "cols": 100, "rows": 30}),
    ] {
        socket
            .send(Message::Text(message.to_string().into()))
            .await
            .unwrap();
    }
    sized(100, 30).await;

    // the link drops, and the window types once it is attached again
    linked.server.drop_link();
    text(&mut socket, "resume").await;
    socket
        .send(Message::Binary(b"\x10hello\r".to_vec().into()))
        .await
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !std::fs::read_to_string(folder.join("heard")).is_ok_and(|h| h.contains("hello")) {
        assert!(Instant::now() < deadline, "the agent heard nothing");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    // still the window's size, not the one it attached with
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(size().await, (json!(100), json!(30)));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_window_that_took_control_by_typing_keeps_it_after_the_link_drops() {
    let linked = linked().await;
    let folder = linked.server.state.join("home/project");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("records"), "").unwrap();
    let run = linked.start(&folder).await;
    let id = run["id"].as_str().unwrap();
    written(&folder, "token").await;
    let terminal = linked.run(id).await["terminal"]
        .as_str()
        .unwrap()
        .to_string();
    let own = terminal.split_once(':').unwrap().1.to_string();
    let sized = |cols: u64, rows: u64| {
        let (linked, own) = (&linked, own.clone());
        async move {
            let link = linked.app.state.runtime().link(&linked.host).unwrap();
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                let listed = link.call("terminal.list", json!({})).await.unwrap();
                let found = listed
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|t| t["terminal"] == own.as_str())
                    .unwrap()
                    .clone();
                if (found["cols"].clone(), found["rows"].clone()) == (json!(cols), json!(rows)) {
                    return;
                }
                assert!(Instant::now() < deadline, "the terminal is {found}");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    };
    let resize = |cols: u64, rows: u64| {
        Message::Text(
            json!({"t": "resize", "cols": cols, "rows": rows})
                .to_string()
                .into(),
        )
    };

    let mut socket = linked
        .attach(&terminal, "history=100&cols=80&rows=24")
        .await;
    text(&mut socket, "hello").await;
    loop {
        if let Read::Text(value) = read(&mut socket, "the snapshot's end").await
            && value["t"] == "snapshot_end"
        {
            break;
        }
    }
    // a window that watches takes control by typing, with no control frame
    socket.send(resize(100, 30)).await.unwrap();
    socket
        .send(Message::Binary(b"\x10x".to_vec().into()))
        .await
        .unwrap();
    sized(100, 30).await;

    // the link drops; attached again, the window still controls the
    // terminal, and its size goes on to it
    linked.server.drop_link();
    text(&mut socket, "resume").await;
    socket.send(resize(110, 32)).await.unwrap();
    sized(110, 32).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_whose_first_probe_failed_is_probed_again_and_linked() {
    let dir = tempfile::tempdir().unwrap();
    let registration = common::host(&dir.path().join("local"));
    let server = Server::new(dir.path());
    server.fail_next_probe();
    let ssh = server.ssh.clone();
    let app = common::app_with(move |config| {
        config.ssh_program = ssh;
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
    });
    runtime::watch(app.state.clone());
    // the checks that come due, as the server starts them
    pinrail_core::hosts::login::watch(app.state.clone());
    let (status, added) = call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "p@box"})),
    )
    .await;
    assert_eq!(status, 201, "{added}");
    let host = added["id"].as_str().unwrap().to_string();
    // the first probe fails
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let (_, listed) = call(&app, "GET", &format!("/api/v1/hosts/{host}"), None).await;
        if listed["link"]["probe_error"].is_string() {
            break;
        }
        assert!(Instant::now() < deadline, "{listed}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // probed again without a restart, and then linked
    linked_within(&app, &host).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_with_a_direct_route_connects_directly_before_ssh_is_checked() {
    let linked = linked().await;
    let (app, host) = (&linked.app, &linked.host);
    paired(app, host).await;
    let on = json!({"addresses": ["127.0.0.1"], "port": free_port()});
    let direct = format!("/api/v1/hosts/{host}/direct");
    assert_eq!(call(app, "PUT", &direct, Some(on)).await.0, 200);
    routed(app, host, "direct").await;

    // as after a restart away from home: SSH is refused, and the server's
    // login was not checked yet
    linked.server.refuse_ssh();
    app.state.logins().forget(host, "p@box").await;
    app.state.runtime().unlink(host);
    routed(app, host, "direct").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_server_is_linked_as_soon_as_its_login_is_checked() {
    // the links are brought in line by themselves only once an hour, long
    // after the wait for the link fails
    let linked = linked_with(
        |_| {},
        |config| config.link_servers_every = Duration::from_secs(3600),
    )
    .await;
    // and a removed server's link stops at once
    let (app, host) = (&linked.app, &linked.host);
    let (status, removed) = call(app, "DELETE", &format!("/api/v1/hosts/{host}"), None).await;
    assert_eq!(status, 204, "{removed}");
    let deadline = Instant::now() + Duration::from_secs(5);
    while app.state.runtime().link(host).is_some() {
        assert!(
            Instant::now() < deadline,
            "the removed server is still linked"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_agents_on_a_server_just_added_are_set_up_once() {
    let linked = linked_to(|server| {
        std::fs::create_dir_all(server.state.join("home/.claude")).unwrap();
    })
    .await;
    let skill_md = linked
        .server
        .state
        .join("home/.claude/skills/pinrail/SKILL.md");
    // set up once the app sends its skill
    let (status, _) = call(
        &linked.app,
        "PUT",
        "/api/v1/hosts/skill",
        Some(skill("one")),
    )
    .await;
    assert_eq!(status, 204);
    let deadline = Instant::now() + Duration::from_secs(10);
    while !std::fs::read_to_string(&skill_md).is_ok_and(|text| text.contains("sha: one")) {
        assert!(Instant::now() < deadline, "the agent was not set up");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // an agent the person disconnects is not set up again. Disconnecting
    // removes its hooks too: with the hooks left, a missing skill would
    // make it outdated, and the update that follows the set-up would write
    // the skill again.
    let path = format!("/api/v1/hosts/{}/agents/claude-code", linked.host);
    let (status, agents) = call(&linked.app, "DELETE", &path, None).await;
    assert_eq!(status, 200, "{agents}");
    let again = linked
        .app
        .state
        .runtime()
        .set_up_agents(&linked.host)
        .await
        .unwrap();
    assert!(again.is_empty(), "{again:?}");
    assert!(!skill_md.exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_with_its_own_pinrail_skill_on_a_server_just_added_is_left_alone() {
    let own = "---\nname: pinrail\n---\nMy own.\n";
    let linked = linked_to(|server| {
        let skills = server.state.join("home/.claude/skills/pinrail");
        std::fs::create_dir_all(&skills).unwrap();
        std::fs::write(skills.join("SKILL.md"), own).unwrap();
    })
    .await;
    let runtime = linked.app.state.runtime();
    runtime.set_skill(skill("one"));
    // marked again, as the link may have set the agents up already
    runtime.set_up_later(&linked.host);
    let set_up = runtime.set_up_agents(&linked.host).await.unwrap();
    // another agent installed on the computer that runs the test may be
    // set up
    assert!(!set_up.contains(&"claude-code".to_string()), "{set_up:?}");
    let kept = linked
        .server
        .state
        .join("home/.claude/skills/pinrail/SKILL.md");
    assert_eq!(std::fs::read_to_string(kept).unwrap(), own);
}

/// Starts a chat on the server; its answer, and its folder there.
async fn chat_on(linked: &Linked) -> (Value, PathBuf) {
    let (status, started) = call(
        &linked.app,
        "POST",
        "/api/v1/runs",
        Some(
            json!({"host": linked.host, "agent": "claude-code", "chat": true,
                    "cols": 80, "rows": 24}),
        ),
    )
    .await;
    assert_eq!(status, 201, "{started}");
    let folder = linked
        .server
        .state
        .join("home/.local/share/pinrail/host/chats")
        .join(started["session"]["id"].as_str().unwrap());
    assert_eq!(started["run"]["folder"], json!(folder), "{started}");
    assert!(folder.is_dir());
    (started, folder)
}

async fn gone_within(folder: &Path) {
    let deadline = Instant::now() + Duration::from_secs(30);
    while folder.exists() {
        assert!(
            Instant::now() < deadline,
            "{} is still there",
            folder.display()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_on_a_server_has_a_trusted_folder_there_that_goes_with_its_session() {
    let linked = linked_to(|server| {
        std::fs::write(server.state.join("home/.claude.json"), "{}").unwrap();
    })
    .await;
    let (started, folder) = chat_on(&linked).await;
    let session = format!(
        "/api/v1/sessions/claude-code/{}",
        started["session"]["id"].as_str().unwrap()
    );
    let (_, shown) = call(&linked.app, "GET", &session, None).await;
    assert_eq!(shown["session"]["chat"], true, "{shown}");
    assert_eq!(shown["session"]["repo"], Value::Null, "{shown}");
    let config = std::fs::read(linked.server.state.join("home/.claude.json")).unwrap();
    let config: Value = serde_json::from_slice(&config).unwrap();
    let chats = std::fs::canonicalize(folder.parent().unwrap()).unwrap();
    assert_eq!(
        config["projects"][chats.to_str().unwrap()]["hasTrustDialogAccepted"],
        true,
        "{config}"
    );
    let recent = format!("/api/v1/folders/recent?host={}", linked.host);
    let (status, recent) = call(&linked.app, "GET", &recent, None).await;
    assert_eq!(status, 200, "{recent}");
    assert_eq!(recent["folders"], json!([]), "{recent}");

    // resumed once its folder was deleted there, it has it again
    let run = started["run"]["id"].as_str().unwrap();
    let stop = format!("/api/v1/runs/{run}/stop");
    let (status, stopped) = call(&linked.app, "POST", &stop, Some(json!({"force": true}))).await;
    assert!(status.is_success(), "{stopped}");
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let (_, shown) = call(&linked.app, "GET", &format!("/api/v1/runs/{run}"), None).await;
        if shown["run"]["state"] == "ended" || shown["state"] == "ended" {
            break;
        }
        assert!(Instant::now() < deadline, "still running: {shown}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    std::fs::remove_dir_all(&folder).unwrap();
    let size = json!({"cols": 80, "rows": 24});
    let resume = format!("{session}/resume");
    let (status, resumed) = call(&linked.app, "POST", &resume, Some(size)).await;
    assert_eq!(status, 201, "{resumed}");
    assert!(folder.is_dir());

    let (status, _) = call(&linked.app, "DELETE", &session, None).await;
    assert_eq!(status, 204);
    gone_within(&folder).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_folder_of_a_chat_deleted_while_its_server_is_away_goes_when_it_connects_again() {
    let linked = linked().await;
    let (kept, kept_folder) = chat_on(&linked).await;
    let (started, folder) = chat_on(&linked).await;
    assert_ne!(kept["session"]["id"], started["session"]["id"]);
    linked.server.refuse_ssh();
    linked.server.drop_link();
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let (_, listed) = call(&linked.app, "GET", "/api/v1/hosts", None).await;
        let hosts = listed["hosts"].as_array().unwrap();
        let host = hosts
            .iter()
            .find(|h| h["id"] == json!(linked.host))
            .unwrap();
        if host["link"]["connection"]["state"] != "ready" {
            break;
        }
        assert!(Instant::now() < deadline, "the link is still there");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let session = format!(
        "/api/v1/sessions/claude-code/{}",
        started["session"]["id"].as_str().unwrap()
    );
    let (status, _) = call(&linked.app, "DELETE", &session, None).await;
    assert_eq!(status, 204);
    assert!(folder.is_dir());

    std::fs::remove_file(linked.server.state.join("offline")).unwrap();
    gone_within(&folder).await;
    assert!(kept_folder.is_dir());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_on_a_server_moves_to_a_repository_there() {
    let linked = linked().await;
    let (started, own) = chat_on(&linked).await;
    let checkout = linked.server.state.join("home/api");
    let made = std::process::Command::new("git")
        .args(["init", "-q", checkout.to_str().unwrap()])
        .status();
    assert!(made.unwrap().success());
    let id = started["session"]["id"].as_str().unwrap();
    let session = format!("/api/v1/sessions/claude-code/{id}");
    let to = format!("{session}/repository");
    let (status, answer) = call(&linked.app, "PUT", &to, Some(json!({"folder": checkout}))).await;
    assert_eq!(status, 204, "{answer}");
    let (_, shown) = call(&linked.app, "GET", &session, None).await;
    assert_eq!(shown["session"]["chat"], false, "{shown}");
    assert_eq!(shown["session"]["repo"], "api", "{shown}");
    assert_eq!(shown["session"]["folder"], json!(checkout), "{shown}");
    // the folder it had as a chat still goes with it
    let (status, _) = call(&linked.app, "DELETE", &session, None).await;
    assert_eq!(status, 204);
    gone_within(&own).await;
    assert!(checkout.join(".git").exists());
}
