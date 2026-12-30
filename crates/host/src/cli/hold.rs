//! `pinrail-host hold`.

use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

#[derive(clap::Args)]
pub struct Args {
    /// Exit after this long with no terminals and no host
    #[arg(long, value_name = "SECONDS", default_value_t = pinrail_host::holder::ALONE_EXIT.as_secs())]
    idle_exit: u64,
}

/// Keeps the PTYs of the host's terminals open, as the parent of their
/// programs.
pub fn run(data_dir: &Path, args: Args) -> ExitCode {
    match pinrail_host::holder::hold(data_dir, Duration::from_secs(args.idle_exit)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => super::fail(&error.to_string()),
    }
}
