//! `pinrail-host service`.

use std::path::Path;
use std::process::ExitCode;

#[derive(clap::Subcommand)]
pub enum Action {
    /// Install a user service that starts the host when you log in
    /// (systemd on Linux, launchd on macOS), or on Windows a scheduled task
    /// that starts it when Windows starts, and start the host now. On
    /// Linux, it also turns on lingering, so that the host keeps running
    /// after you log out
    Install,
    /// Remove that service; the running host keeps running
    Remove,
}

/// Installs or removes the user service that starts the host.
pub fn run(data_dir: &Path, action: Action) -> ExitCode {
    use pinrail_host::service::{self, Lingering};
    match action {
        Action::Install => {
            let exe = match std::env::current_exe().and_then(|e| e.canonicalize()) {
                Ok(exe) => exe,
                Err(error) => {
                    return super::fail(&format!("this program cannot be found: {error}"));
                }
            };
            match service::install(&exe, data_dir) {
                Ok(lingering) => {
                    if cfg!(windows) {
                        println!(
                            "Installed the scheduled task that starts the Pinrail host when \
                             Windows starts."
                        );
                    } else {
                        println!(
                            "Installed the service that starts the Pinrail host when you log in."
                        );
                    }
                    match lingering {
                        Lingering::NotNeeded => {}
                        Lingering::TurnedOn => println!(
                            "Turned on lingering, so the host keeps running after you log out."
                        ),
                        Lingering::Refused(command) => println!(
                            "The host stops when you log out until lingering is on. To turn \
                             it on, run:\n\n  {command}"
                        ),
                    }
                    ExitCode::SUCCESS
                }
                Err(error) => super::fail(&error.to_string()),
            }
        }
        Action::Remove => match service::remove() {
            Ok(()) => {
                println!("Removed the service. The host that runs keeps running.");
                ExitCode::SUCCESS
            }
            Err(error) => super::fail(&error.to_string()),
        },
    }
}
