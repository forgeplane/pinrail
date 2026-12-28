//! Logging in to the servers the person added: one shared SSH connection
//! per server, which every later `ssh` command goes through with
//! `BatchMode=yes`, so none of them prompts.
//!
//! A server whose key logs in gets its shared connection from the first
//! check. One that needs a password, a two-factor code or a host key
//! decision shows **Log in**, which opens a Pinrail terminal running
//! `ssh -M`, where the person answers. A failed login is tried again after
//! 2 minutes, then 5, then every 10, and never prompts.
//!
//! On Windows, `ssh` cannot share a connection, so each command logs in by
//! itself, with a key or an SSH agent. **Log in** then only settles a host
//! key decision: a password would be asked again for the next command.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::time::Instant;

use crate::Pinrail;
use crate::db::HostKind;
use crate::hosts::ssh::command;

/// The longest Unix socket path the system accepts, without the final NUL.
const MAX_SOCKET_PATH: usize = if cfg!(target_os = "macos") { 103 } else { 107 };
/// What `%C` in a `ControlPath` expands to: a 40-character hash.
const HASH_LEN: usize = 40;
/// What `ssh` adds to the socket's name while it creates it: a dot and 16
/// random characters, before it renames the socket into place.
const TEMP_SUFFIX_LEN: usize = 17;
/// How long a check waits for the server.
const CONNECT_TIMEOUT_SECS: u64 = 15;
/// How long a check may take in all.
const CHECK_FOR: Duration = Duration::from_secs(30);
/// How often a server that is logged in is checked again.
const RECHECK_EVERY: Duration = Duration::from_secs(60);

/// How long to wait before probing again a server whose probe failed
/// `failures` times in a row: 5 seconds, doubling up to [`RECHECK_EVERY`].
fn probe_retry_after(failures: u32) -> Duration {
    let wait = Duration::from_secs(5).saturating_mul(1 << failures.saturating_sub(1).min(6));
    wait.min(RECHECK_EVERY)
}
/// How long an unreachable server waits before the next check.
const UNREACHABLE_WAIT: Duration = Duration::from_secs(60);
/// How often the watcher looks for checks that are due.
const TICK: Duration = Duration::from_secs(5);

/// The wait after the `failures`-th failed login in a row: 2 minutes, then
/// 5, then every 10.
pub fn login_retry_after(failures: u32) -> Duration {
    Duration::from_secs(match failures {
        0 | 1 => 2 * 60,
        2 => 5 * 60,
        _ => 10 * 60,
    })
}

/// Where a server's shared connection has its socket, with `%C` for `ssh`
/// to fill in: under `data_dir` when the path fits a Unix socket, otherwise
/// in `/tmp/pinrail-<uid>`, which has to be a folder of this user that
/// others cannot open.
pub fn control_dir(data_dir: &Path, uid: u32) -> PathBuf {
    let own = data_dir.join("ssh");
    // the socket's name is the hash, with a suffix while it is created
    let fits = own.as_os_str().len() + 1 + HASH_LEN + TEMP_SUFFIX_LEN <= MAX_SOCKET_PATH;
    // a quote or a % would need escaping in the ControlPath option
    let plain = !own.to_string_lossy().contains(['"', '%']);
    if fits && plain {
        own
    } else {
        PathBuf::from(format!("/tmp/pinrail-{uid}/ssh"))
    }
}

/// The remote command of the link: the login shell, which then runs the
/// installed host's `connect`.
const LINK_REMOTE: &str = r#"exec sh -c 'exec "${SHELL:-/bin/sh}" -l -c "exec ~/.local/share/pinrail/bin/pinrail-host connect --start"'"#;

/// What starts the installed host on a server, replacing one of another
/// build, from the person's login shell as [`LINK_REMOTE`] does.
const START_REMOTE: &str = r#"exec sh -c 'exec "${SHELL:-/bin/sh}" -l -c "exec ~/.local/share/pinrail/bin/pinrail-host start"'"#;

/// The remote command that runs the installed `pinrail-host` with `args`
/// on a Windows server, whatever shell its SSH server runs. The host reads
/// the user's environment from the registry itself, for the terminals and
/// agents it starts, since an SSH session has only the machine's.
fn windows_remote(args: &str) -> String {
    crate::hosts::ssh::encoded_powershell(&format!(
        "$ProgressPreference = 'SilentlyContinue'\n\
         & (Join-Path $env:LOCALAPPDATA '{}\\pinrail-host.exe') {args}\n\
         exit $LASTEXITCODE",
        crate::hosts::ssh::WINDOWS_BIN_DIR
    ))
}

/// How long starting the installed host on a server may take.
const START_WITHIN: std::time::Duration = std::time::Duration::from_secs(60);

/// Whether `ssh` can share a connection. OpenSSH for Windows cannot: with
/// the options for it, it fails with "getsockname failed: Not a socket".
const SHARES: bool = cfg!(unix);

/// The options that make `ssh` use the server's shared connection at
/// `dir`, creating it when it is not there; none where `ssh` cannot share
/// one.
fn shared(dir: &Path) -> Vec<String> {
    if !SHARES {
        return Vec::new();
    }
    vec![
        "-o".into(),
        "ControlMaster=auto".into(),
        "-o".into(),
        "ControlPersist=yes".into(),
        "-o".into(),
        // quoted, as the data folder can hold a space
        format!("ControlPath=\"{}/%C\"", dir.display()),
    ]
}

/// The arguments of a check: `true` on the server through its shared
/// connection, with no prompt.
pub fn check_args(dir: &Path, target: &str) -> Vec<String> {
    let mut args = vec![
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        format!("ConnectTimeout={CONNECT_TIMEOUT_SECS}"),
    ];
    args.extend(shared(dir));
    args.extend(["--".into(), target.into(), "true".into()]);
    args
}

/// The arguments of a login in a terminal: the person answers what `ssh`
/// asks, and the shared connection it opens, where there is one, stays
/// after it exits.
pub fn login_args(dir: &Path, target: &str) -> Vec<String> {
    let mut args = Vec::new();
    if SHARES {
        // -M makes this ssh the shared connection; ControlMaster=auto would
        // not change that, as the first value given wins
        args.push("-M".into());
        args.extend(shared(dir).into_iter().skip(2));
    }
    args.extend(["--".into(), target.into(), "true".into()]);
    args
}

/// The arguments that close the server's shared connection.
fn exit_args(dir: &Path, target: &str) -> Vec<String> {
    let mut args = vec!["-O".into(), "exit".into()];
    args.extend(shared(dir));
    args.extend(["--".into(), target.into()]);
    args
}

/// Where a server stands with logging in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoginState {
    /// The first check has not ended yet.
    Checking,
    /// `ssh` reaches the server without prompting.
    LoggedIn,
    /// The server needs a password, a code or a host key decision, as the
    /// message from `ssh` says.
    LoginNeeded(String),
    /// The server could not be reached, as the message from `ssh` says.
    Unreachable(String),
}

/// What a check's exit says: logged in, a login needed, or unreachable.
pub fn classify(code: Option<i32>, stderr: &str) -> LoginState {
    if code == Some(0) {
        return LoginState::LoggedIn;
    }
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("Warning: Permanently added"))
        .collect();
    let said = lines
        .last()
        .map(|l| l.to_string())
        .unwrap_or_else(|| match code {
            Some(code) => format!("ssh exited with code {code}."),
            None => "ssh was stopped.".to_string(),
        });
    let lower = stderr.to_ascii_lowercase();
    let login = [
        "permission denied",
        "host key verification failed",
        "authenticity of host",
        "remote host identification has changed",
        "password",
        "keyboard-interactive",
        "verification code",
        "too many authentication failures",
    ];
    if login.iter().any(|l| lower.contains(l)) {
        LoginState::LoginNeeded(said)
    } else {
        LoginState::Unreachable(said)
    }
}

/// Whether a login in a terminal would settle what `ssh` said in
/// `message` without a shared connection: a host key decision, which `ssh`
/// keeps. It does not keep a password or a code.
fn settled_without_sharing(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    ["host key", "authenticity of host", "host identification"]
        .iter()
        .any(|said| message.contains(said))
}

/// A server's login, as the watcher keeps it.
#[derive(Debug)]
struct Entry {
    state: LoginState,
    /// what the server has, once a probe read it; or why it failed
    probe: Option<Result<crate::hosts::probe::Probe, String>>,
    /// failed logins in a row
    failures: u32,
    next_check: Instant,
    checking: bool,
}

/// The login terminals, by the host's terminal id.
#[derive(Debug, Default)]
struct Terminals {
    /// those open, with their server
    open: HashMap<String, String>,
    /// while a login terminal is opened, the terminals that exited since:
    /// a login can end before the answer that names its terminal arrives
    exited: Option<HashSet<String>>,
}

/// The logins of the servers, kept in memory: each starts as checking.
#[derive(Debug)]
pub struct Logins {
    ssh: PathBuf,
    dir: PathBuf,
    entries: Mutex<HashMap<String, Entry>>,
    terminals: Mutex<Terminals>,
    /// Held while a login terminal is looked up and spawned, so that two
    /// requests at once open one terminal.
    pub opening: tokio::sync::Mutex<()>,
    /// the servers Pinrail is being installed on or uninstalled from, with
    /// where each is
    installing: Arc<Mutex<HashMap<String, crate::hosts::install::Stage>>>,
    /// Held while this computer pairs with a server, so that it makes one
    /// key, and so that uninstalling waits until the pairing is done.
    pairing: tokio::sync::Mutex<()>,
    /// Told when a server is checked, forgotten, or installed on, for the
    /// core to link to the servers again.
    changed: tokio::sync::Notify,
}

impl Logins {
    pub fn new(ssh: PathBuf, data_dir: &Path) -> Self {
        Logins {
            ssh,
            dir: control_dir(data_dir, uid()),
            entries: Mutex::default(),
            terminals: Mutex::default(),
            opening: tokio::sync::Mutex::new(()),
            installing: Arc::default(),
            pairing: tokio::sync::Mutex::new(()),
            changed: tokio::sync::Notify::new(),
        }
    }

    /// Notified when what [`Logins::known`], [`Logins::linkable`] or
    /// [`Logins::installing_on`] say of a server may have changed.
    pub fn changed(&self) -> &tokio::sync::Notify {
        &self.changed
    }

    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        self.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The options that make `ssh` go through a server's shared connection.
    pub fn shared_args(&self) -> Vec<String> {
        shared(&self.dir)
    }

    /// The program and arguments that reach the host on `target` through
    /// its shared connection, starting it when none runs: the login shell
    /// runs `pinrail-host connect --start`, so that the host and the
    /// agents it starts see the `PATH` the person's login sets. A Windows
    /// server runs it through PowerShell: one the login's probe found to
    /// run Windows, or, before a probe, one `recorded` as `windows`.
    pub fn link_command(
        &self,
        host: &str,
        target: &str,
        recorded: Option<&str>,
    ) -> (PathBuf, Vec<String>) {
        let remote = if self.is_windows(host) || recorded == Some("windows") {
            windows_remote("connect --start")
        } else {
            LINK_REMOTE.to_string()
        };
        let mut args = vec![
            "-o".to_string(),
            "BatchMode=yes".to_string(),
            "-T".to_string(),
        ];
        args.extend(shared(&self.dir));
        args.extend(["--".to_string(), target.to_string(), remote]);
        (self.ssh.clone(), args)
    }

    /// Starts the installed host on the server at `target`, which replaces
    /// a running host of another build and takes over its terminals. A
    /// Windows server, when `windows`, runs it through PowerShell.
    pub async fn start_host(&self, target: &str, windows: bool) -> Result<(), String> {
        let remote = if windows {
            windows_remote("start")
        } else {
            START_REMOTE.to_string()
        };
        let mut args = vec![
            "-o".to_string(),
            "BatchMode=yes".to_string(),
            "-T".to_string(),
        ];
        args.extend(shared(&self.dir));
        args.extend(["--".to_string(), target.to_string(), remote]);
        let run = command(&self.ssh)
            .args(&args)
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true)
            .output();
        let out = tokio::time::timeout(START_WITHIN, run)
            .await
            .map_err(|_| "it did not start in time".to_string())?
            .map_err(|e| format!("ssh could not be run: {e}"))?;
        if out.status.success() {
            return Ok(());
        }
        let said = String::from_utf8_lossy(&out.stderr);
        Err(said
            .lines()
            .map(str::trim)
            .rfind(|l| !l.is_empty())
            .unwrap_or("it did not start")
            .to_string())
    }

    /// Whether the server was checked since Pinrail started, and not
    /// forgotten since.
    pub fn known(&self, host: &str) -> bool {
        self.entries().contains_key(host)
    }

    /// Whether the core links to the host on the server now: the server is
    /// logged in, and has a host of Pinrail's that is not being replaced or
    /// uninstalled.
    pub fn linkable(&self, host: &str) -> bool {
        let entries = self.entries();
        entries.get(host).is_some_and(|entry| {
            entry.state == LoginState::LoggedIn
                && matches!(&entry.probe, Some(Ok(probe)) if probe.supported && probe.host_version.is_some())
        }) && !self.installing().contains_key(host)
    }

    /// The program and arguments of a login terminal for `target`.
    pub fn login_argv(&self, target: &str) -> Vec<String> {
        let mut argv = vec![self.ssh.to_string_lossy().into_owned()];
        argv.extend(login_args(&self.dir, target));
        argv
    }

    /// Creates the folder of the shared connections, which only this user
    /// can open, or says why it cannot be used.
    fn create_dir(&self) -> Result<(), String> {
        if !SHARES {
            return Ok(());
        }
        private_folder(&self.dir).map_err(|error| {
            format!(
                "Pinrail cannot keep its SSH connections in {}: {error}",
                self.dir.display()
            )
        })
    }

    /// The server's state, as the hosts list shows it.
    pub fn status(&self, host: &str) -> Value {
        let entries = self.entries();
        let Some(entry) = entries.get(host) else {
            return json!({"enabled": true, "state": "checking"});
        };
        let next_try_in = entry
            .next_check
            .saturating_duration_since(Instant::now())
            .as_secs();
        let mut status = match &entry.state {
            LoginState::Checking => json!({"enabled": true, "state": "checking"}),
            LoginState::LoggedIn => json!({"enabled": true, "state": "logged_in"}),
            LoginState::LoginNeeded(message) => {
                let mut status = json!({
                    "enabled": true,
                    "state": "login_needed",
                    "message": message,
                    "next_try_in": next_try_in,
                });
                // only a key or an SSH agent can log in
                if !SHARES && !settled_without_sharing(message) {
                    status["needs_key"] = json!(true);
                }
                status
            }
            LoginState::Unreachable(message) => json!({
                "enabled": true,
                "state": "unreachable",
                "message": message,
                "next_try_in": next_try_in,
            }),
        };
        // what the server had when it was last probed, and whether Pinrail
        // is to be installed or upgraded there
        match &entry.probe {
            Some(Ok(probe)) => {
                status["probe"] = json!(probe);
                status["install"] = json!(match &probe.host_version {
                    _ if !probe.supported => "unsupported",
                    None => "needed",
                    Some(there) if crate::hosts::install::older(there, crate::VERSION) => "upgrade",
                    Some(_) => "current",
                });
                if let Some(stage) = self.installing().get(host) {
                    status["install"] = json!(match stage {
                        crate::hosts::install::Stage::Uninstalling => "uninstalling",
                        _ => "installing",
                    });
                    status["progress"] = stage.json();
                }
            }
            Some(Err(error)) => status["probe_error"] = json!(error),
            None => {}
        }
        status
    }

    /// Checks once whether `ssh` reaches `target` and logs in without
    /// prompting, as before the person adds it as a server. Nothing is
    /// recorded.
    pub async fn try_target(&self, target: &str) -> LoginState {
        // a folder that another user could reach is not used
        if let Err(why) = self.create_dir() {
            return LoginState::Unreachable(why);
        }
        let run = command(&self.ssh)
            .args(check_args(&self.dir, target))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true)
            .output();
        match tokio::time::timeout(CHECK_FOR, run).await {
            Ok(Ok(out)) => classify(out.status.code(), &String::from_utf8_lossy(&out.stderr)),
            Ok(Err(error)) => LoginState::Unreachable(format!("ssh could not be run: {error}")),
            Err(_) => LoginState::Unreachable("The host did not answer in time.".into()),
        }
    }

    /// Checks the server at `target` now, unless a check of it is under
    /// way, and records what it found.
    pub async fn check(&self, host: &str, target: &str) -> LoginState {
        {
            let mut entries = self.entries();
            let entry = entries.entry(host.to_string()).or_insert(Entry {
                state: LoginState::Checking,
                probe: None,
                failures: 0,
                next_check: Instant::now(),
                checking: false,
            });
            if entry.checking {
                return entry.state.clone();
            }
            entry.checking = true;
        }
        self.changed.notify_one();
        let state = self.try_target(target).await;
        // a server is probed when it is first logged in to, and after each
        // new login, since what it has may have changed meanwhile
        let probed = match state {
            LoginState::LoggedIn if self.needs_probe(host) => {
                Some(crate::hosts::probe::probe(&self.ssh, self.shared_args(), target).await)
            }
            _ => None,
        };
        let mut entries = self.entries();
        // the host may have been removed meanwhile
        let Some(entry) = entries.get_mut(host) else {
            return state;
        };
        entry.checking = false;
        if let Some(probed) = probed {
            entry.probe = Some(probed);
        }
        let wait = match &state {
            // a probe that failed, as when the shell was slow to start, is
            // tried again sooner, with longer waits between failures
            LoginState::LoggedIn if matches!(entry.probe, Some(Err(_))) => {
                entry.failures += 1;
                probe_retry_after(entry.failures)
            }
            LoginState::LoggedIn | LoginState::Checking => {
                entry.failures = 0;
                RECHECK_EVERY
            }
            LoginState::LoginNeeded(_) => {
                entry.failures += 1;
                login_retry_after(entry.failures)
            }
            LoginState::Unreachable(_) => UNREACHABLE_WAIT,
        };
        entry.next_check = Instant::now() + wait;
        entry.state = state.clone();
        drop(entries);
        self.changed.notify_one();
        state
    }

    /// What the server `host` has, as it was last probed.
    fn probed(&self, host: &str) -> Option<crate::hosts::probe::Probe> {
        self.entries().get(host)?.probe.clone()?.ok()
    }

    /// The public key of the host on `host`, as it was last probed.
    pub fn probed_key(&self, host: &str) -> Option<String> {
        match &self.entries().get(host)?.probe {
            Some(Ok(probe)) => probe.host_key.clone(),
            _ => None,
        }
    }

    /// Whether the server `host` was last probed as a Windows one.
    pub fn is_windows(&self, host: &str) -> bool {
        matches!(
            self.entries().get(host),
            Some(Entry { probe: Some(Ok(probe)), .. }) if probe.system == "Windows"
        )
    }

    /// Whether Pinrail is being installed on, or removed from, `host`.
    pub fn installing_on(&self, host: &str) -> bool {
        self.installing().contains_key(host)
    }

    fn installing(
        &self,
    ) -> std::sync::MutexGuard<'_, HashMap<String, crate::hosts::install::Stage>> {
        self.installing.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Installs this version of `pinrail-host` and `pinrail` on the server
    /// at `target`, which has to be logged in to and probed, then probes it
    /// again: on Linux and Windows from the archives in `sources` or the
    /// release, on a Mac this Mac's own.
    pub async fn install(
        &self,
        host: &str,
        target: &str,
        sources: &crate::hosts::install::Sources,
    ) -> Result<crate::hosts::install::Link, crate::error::Error> {
        use crate::error::Error;
        use crate::hosts::install::Stage;
        let probe = match self.entries().get(host) {
            Some(Entry {
                state: LoginState::LoggedIn,
                probe: Some(Ok(probe)),
                ..
            }) => probe.clone(),
            _ => {
                return Err(Error::Conflict(
                    "Pinrail can install only on a remote host it is logged in to.".into(),
                ));
            }
        };
        let windows = probe.system == "Windows";
        let archive_target = match probe.system.as_str() {
            "Linux" => crate::hosts::install::linux_target(&probe.arch),
            "Windows" => crate::hosts::install::windows_target(&probe.arch),
            _ => None,
        };
        let mac = probe.system == "Darwin";
        if !(archive_target.is_some() || mac) {
            return Err(Error::Conflict(format!(
                "Pinrail cannot be installed on {} {}.",
                probe.system, probe.arch
            )));
        }
        self.begin(host, Stage::Preparing)?;
        let report: crate::hosts::install::Report = {
            let installing = self.installing.clone();
            let host = host.to_string();
            Arc::new(move |stage| {
                let mut installing = installing.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(at) = installing.get_mut(&host) {
                    *at = stage;
                }
            })
        };
        let installed = async {
            let archive = match archive_target {
                Some(archive_target) => {
                    crate::hosts::install::archive(
                        sources.archives.as_deref(),
                        &sources.cache,
                        crate::VERSION,
                        archive_target,
                        &report,
                    )
                    .await?
                }
                None => {
                    let cli = sources
                        .cli_binary
                        .clone()
                        .ok_or("This build of Pinrail has no pinrail command to copy.")?;
                    let host_binary = sources.host_binary.clone();
                    let cpu = probe.arch.clone();
                    tokio::task::spawn_blocking(move || {
                        crate::hosts::install::mac_archive(&host_binary, &cli, &cpu)
                    })
                    .await
                    .map_err(|e| e.to_string())??
                }
            };
            crate::hosts::install::install(
                &self.ssh,
                self.shared_args(),
                target,
                &archive,
                crate::VERSION,
                &report,
                windows,
            )
            .await
        }
        .await;
        // what the server has now, installed or not
        report(Stage::Probing);
        self.probe_again(host, target).await;
        self.done_installing(host);
        installed.map_err(Error::Unavailable)
    }

    /// Notes that Pinrail is being installed on the server `host` or
    /// uninstalled from it, which only one request does at a time.
    fn begin(
        &self,
        host: &str,
        stage: crate::hosts::install::Stage,
    ) -> Result<(), crate::error::Error> {
        let mut installing = self.installing();
        match installing.get(host) {
            Some(crate::hosts::install::Stage::Uninstalling) => Err(crate::error::Error::Conflict(
                "Pinrail is already being uninstalled there.".into(),
            )),
            Some(_) => Err(crate::error::Error::Conflict(
                "Pinrail is already being installed there.".into(),
            )),
            None => {
                installing.insert(host.to_string(), stage);
                drop(installing);
                self.changed.notify_one();
                Ok(())
            }
        }
    }

    /// Notes that installing on the server `host`, or uninstalling, ended.
    fn done_installing(&self, host: &str) {
        self.installing().remove(host);
        self.changed.notify_one();
    }

    /// Probes the server and records what it has now.
    async fn probe_again(&self, host: &str, target: &str) {
        let probed = crate::hosts::probe::probe(&self.ssh, self.shared_args(), target).await;
        if let Some(entry) = self.entries().get_mut(host) {
            entry.probe = Some(probed);
        }
        self.changed.notify_one();
    }

    /// Uninstalls Pinrail from the server at `target`: `stop` disconnects
    /// its agents and ends what runs there, while the host still answers,
    /// and then the host is stopped and Pinrail's files are deleted. The
    /// core links to the server again only if its host is still there.
    pub async fn uninstall(
        &self,
        host: &str,
        target: &str,
        stop: impl Future<Output = Result<(), String>>,
    ) -> Result<(), crate::error::Error> {
        use crate::error::Error;
        self.begin(host, crate::hosts::install::Stage::Uninstalling)?;
        let windows = self.is_windows(host);
        let app =
            crate::hosts::uninstall::has_app(&self.ssh, self.shared_args(), target, windows).await;
        if app == Ok(true) {
            self.done_installing(host);
            return Err(Error::Conflict(
                "The Pinrail app keeps its data on this machine and uses the same host and \
                 agents, so Pinrail cannot be uninstalled from here."
                    .into(),
            ));
        }
        let removed = async {
            app?;
            stop.await?;
            let _pairing = self.pairing.lock().await;
            crate::hosts::uninstall::remove(&self.ssh, self.shared_args(), target, windows).await
        }
        .await;
        self.probe_again(host, target).await;
        self.done_installing(host);
        removed.map_err(Error::Unavailable)
    }

    /// Pairs this computer with the server `host` at `target`, unless it
    /// is paired already: gives the server's host this computer's public
    /// key, and records the host's in `db`.
    pub async fn pair(
        &self,
        db: &crate::db::Db,
        data_dir: &Path,
        host: &str,
        target: &str,
    ) -> Result<(), String> {
        let _pairing = self.pairing.lock().await;
        let paired = db.host_key(host).map_err(|e| e.to_string())?.is_some();
        // the connection after the install or the uninstall pairs
        if paired || self.installing().contains_key(host) {
            return Ok(());
        }
        self.pair_now(db, data_dir, host, target).await
    }

    /// Pairs this computer again with the server `host`, reached at
    /// `target`, which another computer removed it from, and clears its
    /// mark as unpaired. The key and the mark stay as they were when the
    /// pairing fails.
    pub async fn pair_again(
        &self,
        db: &crate::db::Db,
        data_dir: &Path,
        host: &str,
        target: &str,
    ) -> Result<(), String> {
        let _pairing = self.pairing.lock().await;
        if self.installing().contains_key(host) {
            return Err("Pinrail is being installed there. Try again once it is done.".to_string());
        }
        self.pair_now(db, data_dir, host, target).await?;
        db.set_host_unpaired(host, false).map_err(|e| e.to_string())
    }

    /// Pairs this computer with the server `host` over SSH and keeps the
    /// server's key, unless the same server is added under another name.
    async fn pair_now(
        &self,
        db: &crate::db::Db,
        data_dir: &Path,
        host: &str,
        target: &str,
    ) -> Result<(), String> {
        let keys = crate::hosts::device::pairing_keys(db, data_dir)?;
        let recorded = db.host(host).map_err(|e| e.to_string())?;
        let windows =
            self.is_windows(host) || recorded.and_then(|h| h.system).as_deref() == Some("windows");
        let key = crate::hosts::pair::pair(
            &self.ssh,
            self.shared_args(),
            target,
            keys.public(),
            windows,
        )
        .await?;
        // the same server, added under another name
        if let Some(other) = db.host_with_key(&key).map_err(|e| e.to_string())?
            && other.id != host
        {
            return Err(format!("This host is already added as {}.", other.name));
        }
        db.set_host_key(host, Some(&key)).map_err(|e| e.to_string())
    }

    /// Whether the server has no probe that worked yet, or was not logged
    /// in when it was last checked.
    fn needs_probe(&self, host: &str) -> bool {
        self.entries()
            .get(host)
            .is_none_or(|e| !matches!(e.probe, Some(Ok(_))) || e.state != LoginState::LoggedIn)
    }

    /// The servers whose next check is due, of `hosts`.
    fn due(&self, hosts: &[(String, String)]) -> Vec<(String, String)> {
        let entries = self.entries();
        let now = Instant::now();
        hosts
            .iter()
            .filter(|(id, _)| {
                entries
                    .get(id)
                    .is_none_or(|e| !e.checking && e.next_check <= now)
            })
            .cloned()
            .collect()
    }

    fn terminals(&self) -> std::sync::MutexGuard<'_, Terminals> {
        self.terminals.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Notes that a login terminal is about to be opened, so that one that
    /// exits before [`Logins::login_started`] is not missed.
    pub fn login_opening(&self) {
        self.terminals().exited = Some(HashSet::new());
    }

    /// Records that the terminal `terminal` logs in to `host`. False when
    /// the terminal has already exited, which leaves nothing recorded.
    pub fn login_started(&self, host: &str, terminal: &str) -> bool {
        let mut terminals = self.terminals();
        let exited = terminals.exited.take().unwrap_or_default();
        if exited.contains(terminal) {
            return false;
        }
        terminals
            .open
            .insert(terminal.to_string(), host.to_string());
        true
    }

    /// The login terminal open for `host`, if one is.
    pub fn login_terminal(&self, host: &str) -> Option<String> {
        self.terminals()
            .open
            .iter()
            .find(|(_, h)| *h == host)
            .map(|(terminal, _)| terminal.clone())
    }

    /// The server whose login terminal `terminal` was, once it exits.
    pub fn login_ended(&self, terminal: &str) -> Option<String> {
        let mut terminals = self.terminals();
        if let Some(exited) = &mut terminals.exited {
            exited.insert(terminal.to_string());
        }
        terminals.open.remove(terminal)
    }

    /// Forgets the server and closes its shared connection.
    pub async fn forget(&self, host: &str, target: &str) {
        self.entries().remove(host);
        self.changed.notify_one();
        if !SHARES {
            return;
        }
        let close = command(&self.ssh)
            .args(exit_args(&self.dir, target))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true)
            .status();
        let _ = tokio::time::timeout(Duration::from_secs(5), close).await;
    }
}

/// Creates the folder `dir` of the shared connections, with mode 0700. In
/// `/tmp`, where others can write, its parent `/tmp/pinrail-<uid>` and the
/// folder itself are made by this user or refused: their sockets let
/// whoever can open them run commands on the servers.
fn private_folder(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // compared as text: as a path, /tmp/pinrail-501 does not start
        // with /tmp/pinrail-
        if let Some(parent) = dir
            .parent()
            .filter(|p| p.to_string_lossy().starts_with("/tmp/pinrail-"))
        {
            pinrail_host_client::paths::owned_dir(parent)?;
            return pinrail_host_client::paths::owned_dir(dir);
        }
        std::fs::create_dir_all(dir)?;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir_all(dir)
    }
}

/// The user Pinrail runs as.
fn uid() -> u32 {
    #[cfg(unix)]
    {
        pinrail_host_client::uid()
    }
    #[cfg(not(unix))]
    {
        0
    }
}

/// Checks the server `host` now, in the background.
pub fn check_later(app: &Arc<Pinrail>, host: &str) {
    let Ok(Some(row)) = app.runtime().hosts().host(host) else {
        return;
    };
    let Some(target) = row.target else {
        return;
    };
    let (app, host) = (app.clone(), host.to_string());
    tokio::spawn(async move {
        check(&app, &host, &target).await;
    });
}

/// Checks each server when it is added and when its next check is due.
pub fn watch(app: Arc<Pinrail>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(TICK);
        loop {
            tick.tick().await;
            let Ok(hosts) = app.runtime().hosts().hosts() else {
                continue;
            };
            let servers: Vec<(String, String)> = hosts
                .into_iter()
                .filter(|h| h.kind == HostKind::Ssh)
                .filter_map(|h| Some((h.id, h.target?)))
                .collect();
            for (id, target) in app.logins().due(&servers) {
                let app = app.clone();
                tokio::spawn(async move {
                    check(&app, &id, &target).await;
                });
            }
        }
    });
}

/// Checks the server `host` at `target`, records the system it runs, and
/// names it after its machine when it was added by its IP address.
pub(crate) async fn check(app: &crate::Pinrail, host: &str, target: &str) -> LoginState {
    let state = app.logins().check(host, target).await;
    if let Some(probe) = app.logins().probed(host) {
        let hosts = app.runtime().hosts();
        let recorded = hosts
            .set_host_system(host, &probe.system)
            .and_then(|()| hosts.name_host_after_machine(host, &probe.hostname));
        if let Err(error) = recorded {
            tracing::warn!("what a remote host is could not be recorded: {error}");
        }
    }
    state
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_login_terminal_that_exits_before_it_is_recorded_is_not_left_open() {
        let dir = tempfile::tempdir().unwrap();
        let logins = Logins::new("ssh".into(), dir.path());
        logins.login_opening();
        assert_eq!(logins.login_ended("t_1"), None);
        assert!(!logins.login_started("h_1", "t_1"));
        assert_eq!(logins.login_terminal("h_1"), None);

        logins.login_opening();
        assert!(logins.login_started("h_1", "t_2"));
        assert_eq!(logins.login_terminal("h_1").as_deref(), Some("t_2"));
        assert_eq!(logins.login_ended("t_2").as_deref(), Some("h_1"));
        assert_eq!(logins.login_terminal("h_1"), None);
    }

    /// A folder `/tmp/pinrail-<name>` of the test's own, removed at the end.
    #[cfg(unix)]
    struct TmpFolder(PathBuf);

    #[cfg(unix)]
    impl TmpFolder {
        fn new() -> Self {
            let name = format!("pinrail-test-{}-{}", std::process::id(), rand_suffix());
            TmpFolder(PathBuf::from("/tmp").join(name))
        }
    }

    #[cfg(unix)]
    impl Drop for TmpFolder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
            let _ = std::fs::remove_file(&self.0);
        }
    }

    #[cfg(unix)]
    fn rand_suffix() -> u64 {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos() as u64
    }

    #[cfg(unix)]
    #[test]
    fn a_tmp_folder_that_others_can_open_is_refused_and_left_alone() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TmpFolder::new();
        std::fs::create_dir(&tmp.0).unwrap();
        std::fs::set_permissions(&tmp.0, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(private_folder(&tmp.0.join("ssh")).is_err());
        let mode = std::fs::metadata(&tmp.0).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o755);
        assert!(!tmp.0.join("ssh").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_tmp_folder_that_is_a_link_is_refused() {
        let tmp = TmpFolder::new();
        let elsewhere = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(elsewhere.path(), &tmp.0).unwrap();
        assert!(private_folder(&tmp.0.join("ssh")).is_err());
        assert!(!elsewhere.path().join("ssh").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_new_tmp_folder_is_made_private() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TmpFolder::new();
        private_folder(&tmp.0.join("ssh")).unwrap();
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&tmp.0), 0o700);
        assert_eq!(mode(&tmp.0.join("ssh")), 0o700);
    }

    #[cfg(unix)]
    #[test]
    fn the_folder_of_the_shared_connections_in_tmp_is_private() {
        use std::os::unix::fs::PermissionsExt;
        // a data folder too long for a socket's path
        let data = std::env::temp_dir().join("x".repeat(100));
        std::fs::create_dir_all(&data).unwrap();
        let logins = Logins::new(PathBuf::from("ssh"), &data);
        let tmp = logins.dir.parent().unwrap().to_path_buf();
        assert!(
            tmp.to_string_lossy().starts_with("/tmp/pinrail-"),
            "{}",
            tmp.display()
        );
        logins.create_dir().unwrap();
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&tmp), 0o700);
        assert_eq!(mode(&logins.dir), 0o700);
    }

    #[test]
    fn the_shared_connection_lives_in_the_data_folder_when_its_path_fits() {
        assert_eq!(
            control_dir(Path::new("/home/p/.local/share/pinrail"), 501),
            PathBuf::from("/home/p/.local/share/pinrail/ssh")
        );
        let long = format!("/Users/p/{}", "x".repeat(80));
        assert_eq!(
            control_dir(Path::new(&long), 501),
            PathBuf::from("/tmp/pinrail-501/ssh")
        );
        // the path fits the hash, but not the suffix ssh adds while it
        // creates the socket
        let near = format!("/{}", "x".repeat(MAX_SOCKET_PATH - 1 - 4 - HASH_LEN - 1));
        assert_eq!(
            control_dir(Path::new(&near), 7),
            PathBuf::from("/tmp/pinrail-7/ssh")
        );
        assert_eq!(
            control_dir(Path::new("/data/100%"), 7),
            PathBuf::from("/tmp/pinrail-7/ssh")
        );
    }

    #[test]
    fn a_check_never_prompts_and_ends_its_options_before_the_target() {
        let args = check_args(Path::new("/d/ssh"), "p@box");
        assert!(args.windows(2).any(|w| w == ["-o", "BatchMode=yes"]));
        let control = "ControlPath=\"/d/ssh/%C\"".to_string();
        assert_eq!(args.contains(&control), SHARES);
        assert_eq!(&args[args.len() - 3..], ["--", "p@box", "true"]);
        let login = login_args(Path::new("/d/ssh"), "p@box");
        assert_eq!(login[0] == "-M", SHARES);
        assert!(!login.contains(&"BatchMode=yes".to_string()));
        assert_eq!(login.contains(&"ControlPersist=yes".to_string()), SHARES);
    }

    #[test]
    fn without_a_shared_connection_a_login_settles_only_a_host_key() {
        assert!(settled_without_sharing("Host key verification failed."));
        assert!(!settled_without_sharing(
            "p@box: Permission denied (publickey,password)."
        ));
        assert!(!settled_without_sharing(
            "p@box: Permission denied (keyboard-interactive)."
        ));
    }

    #[test]
    fn a_failed_check_says_whether_a_login_would_help() {
        assert_eq!(classify(Some(0), ""), LoginState::LoggedIn);
        assert_eq!(
            classify(
                Some(255),
                "p@box: Permission denied (publickey,password).\n"
            ),
            LoginState::LoginNeeded("p@box: Permission denied (publickey,password).".into())
        );
        assert!(matches!(
            classify(Some(255), "Host key verification failed.\n"),
            LoginState::LoginNeeded(_)
        ));
        assert_eq!(
            classify(
                Some(255),
                "ssh: connect to host box port 22: Connection refused\n"
            ),
            LoginState::Unreachable("ssh: connect to host box port 22: Connection refused".into())
        );
        assert_eq!(
            classify(Some(1), ""),
            LoginState::Unreachable("ssh exited with code 1.".into())
        );
    }

    #[test]
    fn a_failed_login_is_tried_again_after_2_then_5_then_every_10_minutes() {
        let minutes: Vec<u64> = (1..=5)
            .map(|n| login_retry_after(n).as_secs() / 60)
            .collect();
        assert_eq!(minutes, [2, 5, 10, 10, 10]);
    }

    /// The command passes the script encoded, as PowerShell takes it, so
    /// that cmd.exe, PowerShell and Git Bash all run it unchanged.
    #[test]
    fn a_windows_server_runs_the_installed_host_through_powershell() {
        use base64::Engine;
        let remote = windows_remote("connect --start");
        let encoded = remote
            .strip_prefix("powershell -NoProfile -NonInteractive -EncodedCommand ")
            .unwrap();
        assert!(!encoded.contains([' ', '"', '\'']));
        let utf16 = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .unwrap();
        let units: Vec<u16> = utf16
            .chunks(2)
            .map(|b| u16::from_le_bytes([b[0], b[1]]))
            .collect();
        let script = String::from_utf16(&units).unwrap();
        assert!(
            script.contains(r"'dev.pinrail.desktop\bin\pinrail-host.exe') connect --start"),
            "{script}"
        );
        assert!(script.ends_with("exit $LASTEXITCODE"));
    }

    /// The stand-in `ssh` answers as a Windows server does, where only
    /// PowerShell finds the installed host.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_windows_server_is_paired_through_powershell() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let ssh = dir.path().join("ssh");
        let key = "ab".repeat(32);
        std::fs::write(
            &ssh,
            format!(
                "#!/bin/sh\ncat >/dev/null\ncase \"$*\" in\n\
                 *powershell*) echo 'paired={{\"key\":\"{key}\"}}' ;;\n\
                 *) echo 'pinrail-host: No such file or directory' >&2; exit 127 ;;\nesac\n"
            ),
        )
        .unwrap();
        std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o755)).unwrap();
        let db = crate::db::Db::in_memory().unwrap();
        let host = db.add_ssh_host("win", "dev@win").unwrap().id;
        db.set_host_system(&host, "Windows").unwrap();
        let logins = Logins::new(ssh, dir.path());
        let paired = logins.pair(&db, dir.path(), &host, "dev@win").await;
        assert_eq!(paired, Ok(()));
        assert_eq!(db.host_key(&host).unwrap(), Some(key));
    }

    /// `link_servers` can read the hosts after the probe is stored and
    /// before the system it found is recorded.
    #[test]
    fn a_server_probed_as_windows_is_linked_through_powershell() {
        let dir = tempfile::tempdir().unwrap();
        let logins = Logins::new(PathBuf::from("ssh"), dir.path());
        logins.entries().insert(
            "win".into(),
            Entry {
                state: LoginState::LoggedIn,
                probe: Some(Ok(crate::hosts::probe::Probe {
                    system: "Windows".into(),
                    ..Default::default()
                })),
                failures: 0,
                next_check: Instant::now(),
                checking: false,
            },
        );
        let remote = |host, recorded| logins.link_command(host, "dev@box", recorded).1.pop();
        let windows = Some(windows_remote("connect --start"));
        assert_eq!(remote("win", None), windows);
        assert_eq!(remote("other", Some("windows")), windows);
        assert_eq!(
            remote("other", Some("linux")),
            Some(LINK_REMOTE.to_string())
        );
    }
}
