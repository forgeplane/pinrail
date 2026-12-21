//! A server's direct connection: the addresses and the port its host
//! listens on for this computer, without SSH.

use pinrail_host_client::link::HostLink;
use pinrail_protocol::direct::Settings;
use serde_json::{Value, json};

use crate::Pinrail;
use crate::db::{HostKind, HostRow};
use crate::error::Error;

/// Why a server's host did not do what the direct connection asked:
/// an address it refused, a host older than the app, which a reinstall
/// brings up to date, or a link that is down.
pub(crate) fn failure(name: &str, error: pinrail_host_client::link::HostError) -> Error {
    use pinrail_host_client::link::HostError;
    match error {
        HostError::Refused { code, message } if code == "invalid" => {
            Error::invalid("addresses", message)
        }
        HostError::Refused { code, message }
            if code == "unsupported" && message.starts_with("no method") =>
        {
            Error::Unavailable(format!(
                "Pinrail on {name} is older than this app. Reinstall Pinrail on it to use a \
                 direct connection."
            ))
        }
        error => Error::Unavailable(error.to_string()),
    }
}

/// The addresses the server's host could listen on, each with its network
/// (`tailscale`, `lan` or `other`), and the addresses and port it listens
/// on, or `null` while it is off.
pub(crate) async fn addresses(
    app: &Pinrail,
    host: &HostRow,
    link: &HostLink,
) -> Result<Value, Error> {
    let found = link
        .call("machine.addresses", json!({}))
        .await
        .map_err(|e| failure(&host.name, e))?;
    // the server's own, which another computer may have changed
    let direct = match found.get("direct") {
        Some(direct) => direct.clone(),
        None => app
            .runtime()
            .hosts()
            .host_direct(&host.id)
            .map_err(Error::Database)?
            .map(|settings| settings.to_json())
            .into(),
    };
    Ok(json!({
        "addresses": found["addresses"],
        "direct": direct,
    }))
}

/// Tells the server's host what to listen on, or to stop with none,
/// records it, and connects again so that the link takes the new route.
/// Answers with the addresses as [`addresses`] gives them.
pub(crate) async fn apply(
    app: &Pinrail,
    host: &HostRow,
    link: &HostLink,
    settings: Option<&Settings>,
) -> Result<Value, Error> {
    let asked = settings.map_or_else(|| json!({"addresses": []}), |s| s.to_json());
    if host.kind == HostKind::Direct && settings.is_none() {
        return Err(Error::invalid(
            "addresses",
            "A server paired with a code connects only directly, so its direct connection \
             stays on.",
        ));
    }
    // a server that connects only directly first listens on the new
    // addresses as well, and keeps them only once this computer reaches it
    // there: otherwise nothing would reach it to change them back
    if host.kind == HostKind::Direct
        && let Some(settings) = settings
    {
        let before = link
            .call("machine.addresses", json!({}))
            .await
            .map_err(|e| failure(&host.name, e))?["direct"]
            .clone();
        let mut trial = asked.clone();
        trial["add"] = json!(true);
        link.call("host.direct", trial)
            .await
            .map_err(|e| failure(&host.name, e))?;
        if let Err(why) = reach(app, &host.id, settings).await {
            if before.is_object() {
                let _ = link.call("host.direct", before).await;
            }
            return Err(Error::invalid(
                "addresses",
                format!(
                    "This computer could not reach {} there: {why}. It keeps its current \
                     address.",
                    host.name
                ),
            ));
        }
    }
    link.call("host.direct", asked)
        .await
        .map_err(|e| failure(&host.name, e))?;
    app.runtime()
        .hosts()
        .set_host_direct(&host.id, settings)
        .map_err(Error::Database)?;
    let answer = addresses(app, host, link).await;
    app.runtime().unlink(&host.id);
    answer
}

/// Whether this computer reaches the server `id`, paired with it, at the
/// addresses of `settings`.
async fn reach(app: &Pinrail, id: &str, settings: &Settings) -> Result<(), String> {
    let host = app
        .runtime()
        .hosts()
        .host_key(id)
        .ok()
        .flatten()
        .and_then(|key| pinrail_protocol::pairing::parse_key(&key))
        .ok_or("this computer is not paired with it")?;
    let (device, _) = super::device::device_keys(&app.config().data_dir)
        .map_err(|e| format!("this computer's key could not be read: {e}"))?;
    let addresses: Vec<std::net::SocketAddr> = settings
        .addresses
        .iter()
        .filter(|ip| !app.config().unreachable.contains(ip))
        .map(|ip| std::net::SocketAddr::new(*ip, settings.port))
        .collect();
    if addresses.is_empty() {
        return Err("it did not answer".to_string());
    }
    pinrail_host_client::link::reachable(&addresses, &device, &host)
        .await
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pinrail_host_client::link::HostError;

    #[test]
    fn a_server_without_direct_connections_is_asked_to_reinstall() {
        let older = HostError::Refused {
            code: "unsupported".into(),
            message: "no method \"machine.addresses\"".into(),
        };
        let message = failure("hetzner", older).to_string();
        assert!(
            message.contains("Pinrail on hetzner is older than this app"),
            "{message}"
        );
        let invalid = HostError::Refused {
            code: "invalid".into(),
            message: "0.0.0.0 would listen on every address".into(),
        };
        assert!(matches!(failure("hetzner", invalid), Error::Invalid(_)));
        assert!(matches!(
            failure("hetzner", HostError::Offline),
            Error::Unavailable(_)
        ));
    }
}
