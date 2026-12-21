//! `pinrail-host serve`.

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;

use pinrail_host::server::{self, Config};

#[derive(clap::Args)]
pub struct Args {
    /// Exit after this long with no terminals and no controller
    #[arg(long, value_name = "SECONDS", default_value_t = server::IDLE_EXIT.as_secs())]
    idle_exit: u64,
    /// How often a controller hears from an idle host
    #[arg(
        long,
        value_name = "SECONDS",
        default_value_t = server::PING_EVERY.as_secs(),
        value_parser = clap::value_parser!(u64).range(1..)
    )]
    ping_every: u64,
    /// The --idle-exit of the holders it starts
    #[arg(long, value_name = "SECONDS", default_value_t = pinrail_host::holder::ALONE_EXIT.as_secs())]
    holder_idle_exit: u64,
    /// Leave the process tree of the program that started it
    #[arg(long, hide = true)]
    daemonize: bool,
    /// Take the environment from the launcher on this socket
    #[arg(long, hide = true, value_name = "SOCKET")]
    handshake: Option<PathBuf>,
}

/// Runs the host until it is stopped, or until it has been idle for
/// `--idle-exit` while it listens for no direct connections.
pub fn run(data_dir: &Path, args: Args) -> ExitCode {
    if let Err(error) = detach(&args) {
        return super::fail(&error.to_string());
    }
    match server::serve(Config {
        data_dir: data_dir.to_path_buf(),
        idle_exit: Duration::from_secs(args.idle_exit),
        ping_every: Duration::from_secs(args.ping_every),
        holder: pinrail_host::holders::Start::Process {
            binary: std::env::current_exe().unwrap_or_else(|_| "pinrail-host".into()),
            idle_exit: Duration::from_secs(args.holder_idle_exit),
        },
    }) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => super::fail(&error.to_string()),
    }
}

/// Takes the environment the core sends, then leaves the core's
/// process tree, as `--handshake` and `--daemonize` ask, while the
/// process still has one thread.
#[cfg(windows)]
fn detach(args: &Args) -> std::io::Result<()> {
    // the launcher starts the host detached, with its environment
    if args.daemonize || args.handshake.is_some() {
        return Err(std::io::Error::other(
            "--daemonize and --handshake are for macOS and Linux",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn detach(args: &Args) -> std::io::Result<()> {
    use pinrail_host::launch;
    let stream = match &args.handshake {
        Some(socket) => Some(launch::receive_env(socket)?),
        None => None,
    };
    if args.daemonize {
        launch::daemonize()?;
    }
    if let Some(stream) = stream {
        launch::report_detached(stream)?;
    }
    Ok(())
}
