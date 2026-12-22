//! The `pinrail-host` command line: a module per command, and what
//! several commands share.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use pinrail_host::client::Client;
use pinrail_host::paths::{self, Paths};
use pinrail_host::registration::Registration;

mod connect;
mod formats;
mod hold;
mod key;
mod pair;
mod pair_code;
mod serve;
mod service;
mod start;
mod status;
mod stop;
mod unpair;

/// Runs the terminals of the agents Pinrail starts, in a process that
/// outlives the app.
#[derive(Parser)]
#[command(
    name = "pinrail-host",
    disable_version_flag = true,
    arg_required_else_help = true
)]
struct Cli {
    /// Pinrail's data folder (default: $PINRAIL_DATA_DIR, else
    /// %LOCALAPPDATA%\dev.pinrail.desktop on Windows, else
    /// ~/.local/share/pinrail)
    #[arg(long, global = true, value_name = "DIR")]
    data_dir: Option<PathBuf>,
    /// Print the version
    #[arg(short = 'V', long, exclusive = true)]
    version: bool,
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Run the host until it is stopped, or until it has been idle for
    /// --idle-exit while it listens for no direct connections
    Serve(serve::Args),
    /// Start a host from this binary when none of its build runs
    Start,
    /// Print the running host's registration and terminal count as JSON
    Status,
    /// Stop the running host and its terminals
    Stop,
    /// Install or remove the user service that starts the host when you
    /// log in
    #[command(subcommand)]
    Service(service::Action),
    /// Print a link that pairs a computer with this host, without SSH,
    /// then ask you to confirm the code the computer shows
    ///
    /// The host listens for direct connections on --address, else on the
    /// address it listens on already, else on this machine's Tailscale
    /// address, else on its local network address. It chooses a public
    /// address only with --address, and asks first. The link works once,
    /// for 5 minutes.
    PairCode(pair_code::Args),
    /// Bridge standard input and output to the running host's socket,
    /// presenting its secret in the first message, for SSH
    ///
    /// It first prints the line PINRAIL-LINK/1, after which the frames
    /// follow.
    Connect(connect::Args),
    /// Let a device connect to this host without SSH, and print a JSON
    /// object whose key is the host's public key, in hex
    Pair(pair::Args),
    /// Refuse direct connections from a device, and print the paired
    /// devices left, as JSON
    Unpair(unpair::Args),
    /// Print the host's public key, in hex, or nothing while it has none
    Key,
    /// Print the snapshot formats this host reads, best first, as JSON
    ///
    /// An older host hands its screens over in the first one it can write.
    Formats,
    /// Keep the PTYs of the host's terminals open, as the parent of their
    /// programs, so that they outlive the host; the host starts it
    Hold(hold::Args),
}

pub fn main() -> ExitCode {
    pinrail_host::stop_passing_on_inherited_handles();
    pinrail_host::keep_own_output_from_children();
    let cli = Cli::parse();
    if cli.version {
        println!("{}", pinrail_host::name());
        return ExitCode::SUCCESS;
    }
    let data_dir = cli.data_dir.unwrap_or_else(paths::default_data_dir);
    let Some(command) = cli.command else {
        // as with no arguments at all, such as `--data-dir <dir>` alone
        let _ = <Cli as clap::CommandFactory>::command().print_help();
        return ExitCode::from(2);
    };
    match command {
        Command::Serve(args) => serve::run(&data_dir, args),
        Command::Start => start::run(&data_dir),
        Command::Status => status::run(&data_dir),
        Command::Stop => stop::run(&data_dir),
        Command::Service(action) => service::run(&data_dir, action),
        Command::PairCode(args) => pair_code::run(&data_dir, args),
        Command::Connect(args) => connect::run(&data_dir, args),
        Command::Pair(args) => pair::run(&data_dir, args),
        Command::Unpair(args) => unpair::run(&data_dir, args),
        Command::Key => key::run(&data_dir),
        Command::Formats => formats::run(),
        Command::Hold(args) => hold::run(&data_dir, args),
    }
}

pub(crate) fn fail(message: &str) -> ExitCode {
    eprintln!("pinrail-host: {message}");
    ExitCode::FAILURE
}

/// The running host's registration and a connection to it, as an
/// observer or its controller, or `None` when no host of this boot
/// answers.
pub(crate) fn running(data_dir: &Path, observe: bool) -> Option<(Registration, Client)> {
    let registration = Registration::read(&Paths::new(data_dir).registration())?;
    if !registration.may_be_live() {
        return None;
    }
    let client = if observe {
        Client::observe(&registration)
    } else {
        Client::connect(&registration)
    }
    .ok()?;
    Some((registration, client))
}

/// Starts a host from this binary when none of its build runs, as the
/// app does on its own computer: a host of another build hands its
/// terminals over. The host's agents start from this process's
/// environment, the login shell's, without what the SSH session set.
/// With `replace_used`, a host of another build that a computer's link
/// controls is replaced too, as `pinrail-host start` does for an install.
pub(crate) fn start_host(data_dir: &Path, replace_used: bool) -> Result<(), String> {
    let bundled = std::env::current_exe()
        .and_then(|exe| exe.canonicalize())
        .map_err(|e| format!("this program cannot be found: {e}"))?;
    let launcher = pinrail_host::launch::Launcher {
        bundled,
        data_dir: data_dir.to_path_buf(),
        env: std::env::vars()
            .filter(|(key, _)| !key.starts_with("SSH_"))
            .collect(),
        // tests start the host detached, apart from the system's
        // service manager
        methods: if std::env::var("PINRAIL_HOST_START").as_deref() == Ok("detached") {
            vec![pinrail_host::launch::Method::Detached]
        } else {
            pinrail_host::launch::Launcher::methods()
        },
    };
    let log = |line: &str| eprintln!("pinrail-host: {line}");
    if replace_used {
        launcher.ensure_replacing(&log)
    } else {
        launcher.ensure(&log)
    }
    .map(|_| ())
    .map_err(|e| e.to_string())
}
