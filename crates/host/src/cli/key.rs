//! `pinrail-host key`.

use std::path::Path;
use std::process::ExitCode;

use pinrail_host::paths::Paths;

/// Prints the host's public key, or nothing while it has none.
pub fn run(data_dir: &Path) -> ExitCode {
    match pinrail_host::pairing::public_key(&Paths::new(data_dir).host_key()) {
        Ok(key) => {
            if let Some(key) = key {
                println!("{key}");
            }
            ExitCode::SUCCESS
        }
        Err(error) => super::fail(&error.to_string()),
    }
}
