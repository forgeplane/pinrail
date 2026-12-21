//! `pinrail-host status`.

use std::path::Path;
use std::process::ExitCode;

use serde_json::json;

/// Prints the running host's registration and terminal count as JSON.
pub fn run(data_dir: &Path) -> ExitCode {
    let Some((registration, mut client)) = super::running(data_dir, true) else {
        println!("{}", json!({"running": false}));
        return ExitCode::from(1);
    };
    let info = match client.call("host.info", json!({})) {
        Ok(info) => info,
        Err(error) => return super::fail(&error.to_string()),
    };
    let mut out = registration.to_json();
    let map = out.as_object_mut().expect("an object");
    map.remove("secret");
    map.insert("running".to_string(), json!(true));
    map.insert("terminals".to_string(), info["terminals"].clone());
    println!("{out}");
    ExitCode::SUCCESS
}
