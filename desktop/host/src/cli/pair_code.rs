//! `pinrail-host pair-code`.

use std::path::Path;
use std::process::ExitCode;

use serde_json::json;

#[derive(clap::Args)]
pub struct Args {
    /// The address to listen on
    #[arg(long, value_name = "IP")]
    address: Option<String>,
    /// The port to listen on (default: the port listened on, else 47620)
    #[arg(long)]
    port: Option<u16>,
}

/// Prints a pairing link, waits for a computer to use it, and pairs
/// that computer once the person confirms its code.
pub fn run(data_dir: &Path, args: Args) -> ExitCode {
    use pinrail_host::client::CallError;
    let message = |error: CallError| match error {
        CallError::Rpc(e) => e["message"]
            .as_str()
            .unwrap_or("the host refused")
            .to_string(),
        other => other.to_string(),
    };
    let public = args
        .address
        .as_deref()
        .and_then(|a| a.parse::<std::net::IpAddr>().ok())
        .filter(|ip| !ip.is_loopback() && pinrail_host::interfaces::network(ip) == "other");
    if let Some(ip) = public {
        println!(
            "{ip} is a public address: anyone on the internet may reach the port there. \
             Only paired devices are let in, but use it only if a firewall limits who can \
             reach the port.\n"
        );
        if !confirm(&format!("Listen on {ip}? [y/N] ")) {
            return ExitCode::FAILURE;
        }
    }
    if let Err(error) = super::start_host(data_dir, false) {
        return super::fail(&error);
    }
    let Some((_, mut client)) = super::running(data_dir, true) else {
        return super::fail("no host is running");
    };
    let made = match client.call(
        "host.pair_code",
        json!({"address": args.address, "port": args.port}),
    ) {
        Ok(made) => made,
        Err(error) => return super::fail(&message(error)),
    };
    println!(
        "In Pinrail on your computer, open Settings › Hosts, choose Add a server › Pair \
         with a code, and paste this link:\n\n  {}\n\nThe link works once, for 5 \
         minutes. Pinrail connects to this machine at {}.\n",
        made["link"].as_str().unwrap_or_default(),
        made["address"].as_str().unwrap_or_default(),
    );
    if let Some(firewall) = made["firewall"].as_str() {
        println!("{firewall}\n");
    }
    let request = loop {
        match client.call("host.pair_wait", json!({"pairing": made["pairing"]})) {
            Ok(found) if found["device"].is_string() => break found,
            Ok(_) => continue,
            Err(CallError::Rpc(e)) if e["data"]["code"] == "expired" => {
                return super::fail("the link expired; run pair-code again for a new one");
            }
            Err(error) => return super::fail(&message(error)),
        }
    };
    let name = request["name"].as_str().unwrap_or_default();
    println!(
        "{name} asks to pair with this machine. Check that Pinrail on it shows the \
         code {}.\n",
        request["code"].as_str().unwrap_or_default()
    );
    let yes = confirm(&format!("Pair {name}? [y/N] "));
    match client.call(
        "host.pair_answer",
        json!({"pairing": made["pairing"], "device": request["device"], "paired": yes}),
    ) {
        Ok(answer) if answer["paired"] == true => {
            println!("Paired {name}.");
            ExitCode::SUCCESS
        }
        Ok(_) => {
            println!("Did not pair {name}.");
            ExitCode::FAILURE
        }
        Err(error) => super::fail(&format!(
            "{}; run pair-code again for a new link",
            message(error)
        )),
    }
}

/// Asks `question` and reads a yes, `y` or `yes`, from standard input.
fn confirm(question: &str) -> bool {
    use std::io::Write;
    print!("{question}");
    let _ = std::io::stdout().flush();
    let mut line = String::new();
    if std::io::stdin().read_line(&mut line).is_err() {
        return false;
    }
    matches!(line.trim().to_lowercase().as_str(), "y" | "yes")
}
