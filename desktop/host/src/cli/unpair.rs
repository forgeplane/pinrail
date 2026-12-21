//! `pinrail-host unpair`.

use std::path::Path;
use std::process::ExitCode;

use pinrail_host::paths::Paths;

#[derive(clap::Args)]
pub struct Args {
    /// The device's public key, in hex
    #[arg(long, value_name = "KEY")]
    device: String,
}

/// Removes a device from those paired with the host of this data
/// folder.
pub fn run(data_dir: &Path, args: Args) -> ExitCode {
    use pinrail_host::pairing;
    let Some(device) = pairing::parse_key(&args.device) else {
        return super::fail("--device needs a public key: 64 hexadecimal digits");
    };
    match pairing::unpair(&Paths::new(data_dir), &device) {
        Ok(left) => {
            println!("{}", pairing::to_json(&left));
            ExitCode::SUCCESS
        }
        Err(error) => super::fail(&error.to_string()),
    }
}
