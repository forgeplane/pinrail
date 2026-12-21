//! `pinrail-host start`.

use std::path::Path;
use std::process::ExitCode;

/// Starts a host from this binary when none of its build runs, also in
/// place of one of another build that a computer's link uses.
pub fn run(data_dir: &Path) -> ExitCode {
    match super::start_host(data_dir, true) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => super::fail(&error),
    }
}
