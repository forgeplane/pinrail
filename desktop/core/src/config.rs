//! Where the server keeps its data, who the editor is, and which port it
//! listens on.

use std::env;
use std::ffi::OsString;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;

/// The port the server listens on unless told otherwise; the CLI falls back to it.
pub const DEFAULT_PORT: u16 = 4747;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub data_dir: PathBuf,
    pub port: u16,
    /// Recorded as `decided_by` on every decision made through this server.
    pub user: String,
    /// The directory served at `/sdk/v1/`; none means the SDK is not served.
    pub sdk_dir: Option<PathBuf>,
    /// A folder of plugin folders offered as official plugins beside the
    /// ones the app carries, each in the version its manifest says. For
    /// tests, which need a catalog with versions the app does not carry.
    pub catalog_dir: Option<PathBuf>,
    /// The most one uploaded attachment may be, in bytes.
    pub max_attachment_bytes: u64,
    /// How long the core waits for the browser extension's answer to a
    /// command. Tests shorten it.
    pub browser_answer_within: std::time::Duration,
    /// Whether `DO_NOT_TRACK` and `PINRAIL_TELEMETRY` in the environment
    /// turn telemetry off. Tests turn this off, so that they do not depend
    /// on the environment of whoever runs them.
    pub telemetry_env: bool,
    /// Where usage data is sent: `PINRAIL_TELEMETRY_URL`, else Pinrail's
    /// endpoint in a release build. `None` sends nothing, as a development
    /// build and the tests do, so they never reach the real endpoint.
    pub telemetry_url: Option<String>,
    /// Where agents' feedback reports are sent: `PINRAIL_FEEDBACK_URL`,
    /// else the Pinrail team's feedback service. `None` sends nothing, as
    /// the tests do unless they stand in a service of their own.
    pub feedback_url: Option<String>,
    /// What the app's window proves it acts for the person with: 32 random
    /// bytes in hex, new on every start, and never written to disk by the
    /// core. Person actions need it as `Authorization: Bearer <token>`.
    pub person_token: String,
    /// The `pinrail-host` binary to start the terminal host from:
    /// `PINRAIL_HOST_BIN`, else the one beside the app's own binary.
    pub host_binary: Option<PathBuf>,
    /// A host someone else started, such as a test: its socket and
    /// secret, from `PINRAIL_HOST_SOCKET` and `PINRAIL_HOST_SECRET` or
    /// `--host-socket`. The core then connects to it instead of starting
    /// one.
    pub host_socket: Option<(PathBuf, String)>,
    /// Variables added to the environment of every run Pinrail starts,
    /// over the person's own. Empty but in tests, which put a stand-in
    /// agent on `PATH` with it.
    pub run_env: std::collections::BTreeMap<String, String>,
    /// The desktop session's variables, such as `SSH_AUTH_SOCK`, which
    /// every terminal on this computer gets: the app's own.
    pub session_env: std::collections::BTreeMap<String, String>,
    /// The home folder whose agents' own history suggests folders to start
    /// a session in: the person's. `None` reads none, as the tests do, so
    /// that they do not depend on the computer they run on.
    pub agent_history: Option<PathBuf>,
    /// The home folder whose `.ssh/config` lists the hosts Settings ›
    /// Hosts offers to add: the person's. `None` lists none, as in the
    /// tests.
    pub ssh_home: Option<PathBuf>,
    /// The `ssh` program that logs in to the servers: the one on `PATH`.
    pub ssh_program: PathBuf,
    /// A folder of the archives Pinrail installs on a server, used instead
    /// of the release's: `PINRAIL_HOST_ARCHIVES`, else, in a development
    /// build, the folder `mise run host:archive` builds them in.
    pub host_archives: Option<PathBuf>,
    /// The `pinrail` command copied to a Mac server: `PINRAIL_CLI_BIN`,
    /// else `pinrail-cli` beside the app's binary, as the macOS bundle has
    /// it, else, in a development build, the CLI's own debug build.
    pub cli_binary: Option<PathBuf>,
    /// Server addresses this computer treats as unreachable. Empty but in
    /// tests, where every address of a server is on this computer.
    pub unreachable: Vec<std::net::IpAddr>,
    /// How often the links to servers are brought in line with the
    /// servers when nothing says they changed: every 10 seconds, or more
    /// often in tests.
    pub link_servers_every: std::time::Duration,
}

/// 100 MB: a model, a recording, a document with its images.
pub use pinrail_format::attachments::MAX_ATTACHMENT_BYTES;

/// The `ssh` program on `PATH`, by its full path, since a login terminal
/// runs it in the host, whose `PATH` can differ; `ssh` when none is found.
fn find_ssh() -> PathBuf {
    env::var_os("PATH")
        .iter()
        .flat_map(env::split_paths)
        .map(|dir| dir.join(if cfg!(windows) { "ssh.exe" } else { "ssh" }))
        .find(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from("ssh"))
}

/// The user's home folder: `HOME`, or `USERPROFILE` where Windows sets only that.
pub fn home_dir() -> Option<PathBuf> {
    home_from(env::var_os("HOME"), env::var_os("USERPROFILE"))
}

/// [`home_dir`] from the values of `HOME` and `USERPROFILE`.
fn home_from(home: Option<OsString>, profile: Option<OsString>) -> Option<PathBuf> {
    let set = |v: Option<OsString>| v.filter(|v| !v.is_empty());
    set(home).or_else(|| set(profile)).map(PathBuf::from)
}

impl Config {
    /// Reads `PINRAIL_DATA_DIR`, `PINRAIL_PORT`, `PINRAIL_USER` and
    /// `PINRAIL_SDK_DIR` from the environment. The data dir falls back to
    /// `%LOCALAPPDATA%\dev.pinrail.desktop` on Windows, the app's own
    /// local data folder, apart from the one the installer puts the
    /// program in, and elsewhere to
    /// `$XDG_DATA_HOME/pinrail`, then `~/.local/share/pinrail`, where the
    /// CLI looks for it too.
    pub fn from_env() -> Self {
        let mut config = Self::from_vars(
            env::var_os("PINRAIL_DATA_DIR").map(PathBuf::from),
            if cfg!(windows) {
                env::var_os("LOCALAPPDATA").map(PathBuf::from)
            } else {
                None
            },
            env::var_os("XDG_DATA_HOME").map(PathBuf::from),
            home_dir(),
            env::var("PINRAIL_PORT").ok(),
        );
        config.port = resolve_port(
            env::var("PINRAIL_PORT").ok().as_deref(),
            crate::settings::port_in(&config.data_dir),
        );
        // Windows names the person in USERNAME
        config.user = env::var("PINRAIL_USER")
            .or_else(|_| env::var("USER"))
            .or_else(|_| env::var("USERNAME"))
            .ok()
            .filter(|u| !u.trim().is_empty())
            .unwrap_or_else(|| "pinrail".to_string());
        config.sdk_dir = env::var_os("PINRAIL_SDK_DIR").map(PathBuf::from);
        config.agent_history = home_dir();
        config.ssh_home = home_dir();
        config.ssh_program = find_ssh();
        config.cli_binary = env::var_os("PINRAIL_CLI_BIN")
            .map(PathBuf::from)
            .or_else(|| {
                let beside = env::current_exe().ok()?.parent()?.join("pinrail-cli");
                beside.is_file().then_some(beside)
            })
            .or_else(|| {
                cfg!(debug_assertions).then(|| {
                    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../cli/target/debug/pinrail")
                })
            });
        config.host_archives = env::var_os("PINRAIL_HOST_ARCHIVES")
            .map(PathBuf::from)
            .or_else(|| {
                cfg!(debug_assertions).then(|| {
                    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                        .with_file_name("target")
                        .join("host-archives")
                })
            });
        config.host_binary = env::var_os("PINRAIL_HOST_BIN").map(PathBuf::from);
        config.host_socket = env::var_os("PINRAIL_HOST_SOCKET")
            .map(PathBuf::from)
            .zip(env::var("PINRAIL_HOST_SECRET").ok());
        config.telemetry_url = env::var("PINRAIL_TELEMETRY_URL")
            .ok()
            .filter(|url| !url.trim().is_empty())
            .or_else(|| (!cfg!(debug_assertions)).then(|| crate::telemetry::ENDPOINT.to_string()));
        config.feedback_url = Some(crate::feedback::endpoint());
        config
    }

    pub fn new(data_dir: impl Into<PathBuf>, port: u16) -> Self {
        Self {
            data_dir: data_dir.into(),
            port,
            user: "pinrail".to_string(),
            sdk_dir: None,
            catalog_dir: None,
            max_attachment_bytes: MAX_ATTACHMENT_BYTES,
            browser_answer_within: std::time::Duration::from_secs(10),
            telemetry_env: true,
            telemetry_url: None,
            feedback_url: None,
            person_token: new_token(),
            host_binary: None,
            host_socket: None,
            run_env: Default::default(),
            session_env: pinrail_host_client::environment::session_variables(
                // one that is not text has no place in a message to the host
                std::env::vars_os()
                    .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))),
            ),
            agent_history: None,
            ssh_home: None,
            ssh_program: PathBuf::from("ssh"),
            host_archives: None,
            cli_binary: None,
            unreachable: Vec::new(),
            link_servers_every: std::time::Duration::from_secs(10),
        }
    }

    fn from_vars(
        data_dir: Option<PathBuf>,
        local_app_data: Option<PathBuf>,
        xdg_data_home: Option<PathBuf>,
        home: Option<PathBuf>,
        port: Option<String>,
    ) -> Self {
        let set = |v: Option<PathBuf>| v.filter(|v| !v.as_os_str().is_empty());
        let data_dir = set(data_dir)
            .or_else(|| set(local_app_data).map(|d| d.join("dev.pinrail.desktop")))
            .or_else(|| set(xdg_data_home).map(|d| d.join("pinrail")))
            .or_else(|| set(home).map(|h| h.join(".local/share/pinrail")))
            .unwrap_or_else(|| PathBuf::from("pinrail-data"));
        let port = port.and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_PORT);
        Self::new(data_dir, port)
    }

    /// The server only ever listens on the loopback address.
    pub fn bind_addr(&self) -> SocketAddr {
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), self.port)
    }

    pub fn url(&self) -> String {
        format!("http://{}", self.bind_addr())
    }

    /// The core's log, `core.log`.
    pub fn log_path(&self) -> PathBuf {
        self.data_dir.join("core.log")
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("pinrail.db")
    }

    /// Attachments: `sha256/<first two>/<hash>`, and `tmp/` for uploads in flight.
    pub fn attachments_dir(&self) -> PathBuf {
        self.data_dir.join("attachments")
    }

    /// The person's themes: one JSON file per theme.
    pub fn themes_dir(&self) -> PathBuf {
        self.data_dir.join("themes")
    }

    /// Plugin bundles: one folder per bundle, named by its hash.
    pub fn plugin_bundles_dir(&self) -> PathBuf {
        self.plugins_dir().join("bundles")
    }

    /// Plugins: `bundles/`, and `work/` and `logs/` for fetches and builds.
    pub fn plugins_dir(&self) -> PathBuf {
        self.data_dir.join("plugins")
    }
}

/// 32 random bytes, in hex.
pub(crate) fn new_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("the operating system's random numbers");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The port to serve on: `PINRAIL_PORT` when it is a port, else the one
/// settings.json names, else the default.
fn resolve_port(env: Option<&str>, file: Option<u16>) -> u16 {
    env.and_then(|p| p.trim().parse().ok())
        .filter(|p| *p != 0)
        .or(file)
        .unwrap_or(DEFAULT_PORT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_environment_port_wins_over_the_file_and_the_file_over_the_default() {
        assert_eq!(resolve_port(Some("4800"), Some(4900)), 4800);
        assert_eq!(resolve_port(None, Some(4900)), 4900);
        assert_eq!(resolve_port(None, None), DEFAULT_PORT);
        // a value that is not a port counts as not set
        assert_eq!(resolve_port(Some("nope"), Some(4900)), 4900);
        assert_eq!(resolve_port(Some("0"), None), DEFAULT_PORT);
    }

    #[test]
    fn explicit_data_dir_wins() {
        let c = Config::from_vars(
            Some("/tmp/w".into()),
            Some(r"C:\Users\u\AppData\Local".into()),
            Some("/xdg".into()),
            Some("/home/u".into()),
            None,
        );
        assert_eq!(c.data_dir, PathBuf::from("/tmp/w"));
        assert_eq!(c.port, DEFAULT_PORT);
    }

    #[test]
    fn an_empty_variable_counts_as_unset_as_for_the_cli_and_the_host() {
        let c = Config::from_vars(None, None, Some("".into()), Some("/home/u".into()), None);
        assert_eq!(c.data_dir, PathBuf::from("/home/u/.local/share/pinrail"));
        let c = Config::from_vars(None, None, None, Some("".into()), None);
        assert_eq!(c.data_dir, PathBuf::from("pinrail-data"));
    }

    #[test]
    fn the_data_folder_is_under_xdg_data_home_or_else_the_home_folder() {
        let c = Config::from_vars(
            None,
            None,
            Some("/xdg".into()),
            Some("/home/u".into()),
            None,
        );
        assert_eq!(c.data_dir, PathBuf::from("/xdg/pinrail"));
        let c = Config::from_vars(None, None, None, Some("/home/u".into()), None);
        assert_eq!(c.data_dir, PathBuf::from("/home/u/.local/share/pinrail"));
    }

    #[test]
    fn on_windows_the_data_folder_is_in_local_app_data() {
        let local = PathBuf::from(r"C:\Users\u\AppData\Local");
        let c = Config::from_vars(
            None,
            Some(local.clone()),
            Some("/xdg".into()),
            Some(r"C:\Users\u".into()),
            None,
        );
        assert_eq!(c.data_dir, local.join("dev.pinrail.desktop"));
    }

    #[test]
    fn home_is_home_then_userprofile_and_an_empty_one_counts_as_not_set() {
        let home =
            |h: Option<&str>, p: Option<&str>| home_from(h.map(Into::into), p.map(Into::into));
        assert_eq!(
            home(Some("/home/u"), Some(r"C:\Users\u")),
            Some("/home/u".into())
        );
        assert_eq!(home(None, Some(r"C:\Users\u")), Some(r"C:\Users\u".into()));
        assert_eq!(
            home(Some(""), Some(r"C:\Users\u")),
            Some(r"C:\Users\u".into())
        );
        assert_eq!(home(Some(""), Some("")), None);
        assert_eq!(home(None, None), None);
    }

    #[test]
    fn port_parses_or_defaults() {
        let c = Config::from_vars(Some("/d".into()), None, None, None, Some("5000".into()));
        assert_eq!(c.port, 5000);
        let c = Config::from_vars(Some("/d".into()), None, None, None, Some("nope".into()));
        assert_eq!(c.port, DEFAULT_PORT);
        assert_eq!(c.bind_addr().to_string(), "127.0.0.1:4747");
        assert_eq!(c.url(), "http://127.0.0.1:4747");
    }
}
