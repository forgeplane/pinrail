//! `pinrail-host stop`.

use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

use pinrail_host::paths::Paths;
use serde_json::json;

/// Stops the running host and its terminals.
pub fn run(data_dir: &Path) -> ExitCode {
    let Some((_, mut client)) = super::running(data_dir, false) else {
        eprintln!("pinrail-host: no host is running");
        return ExitCode::SUCCESS;
    };
    if let Err(error) = client.call("host.stop", json!({"stop_terminals": true})) {
        return super::fail(&error.to_string());
    }
    client.wait_closed();
    // the host removes its registration as it exits
    let registration = Paths::new(data_dir).registration();
    for _ in 0..150 {
        if !registration.exists() {
            return ExitCode::SUCCESS;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    super::fail("the host did not exit within 15 seconds")
}
