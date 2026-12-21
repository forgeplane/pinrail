//! `pinrail-host pair`.

use std::path::Path;
use std::process::ExitCode;

use pinrail_host::paths::Paths;
use serde_json::json;

#[derive(clap::Args)]
pub struct Args {
    /// The device's public key, in hex
    #[arg(long, value_name = "KEY")]
    device: String,
    /// The device's name, such as MacBook
    #[arg(long)]
    name: String,
}

/// Adds a device to those paired with the host of this data folder,
/// whether or not the host runs.
pub fn run(data_dir: &Path, args: Args) -> ExitCode {
    use pinrail_host::pairing;
    let Some(device) = pairing::parse_key(&args.device) else {
        return super::fail("--device needs a public key: 64 hexadecimal digits");
    };
    match pairing::pair(&Paths::new(data_dir), &device, &args.name) {
        Ok(host) => {
            println!("{}", json!({"key": pairing::key_text(&host)}));
            ExitCode::SUCCESS
        }
        Err(error) => super::fail(&error.to_string()),
    }
}
