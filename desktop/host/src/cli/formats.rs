//! `pinrail-host formats`.

use std::process::ExitCode;

use serde_json::json;

/// Prints the snapshot formats this host reads, best first.
pub fn run() -> ExitCode {
    println!("{}", json!(pinrail_host::server::snapshot_formats()));
    ExitCode::SUCCESS
}
