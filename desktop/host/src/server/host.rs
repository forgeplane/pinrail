//! `host.*`: what the host says of itself, stopping it, its direct
//! connections and pairing by code.

use super::*;

/// Answers a `host.*` call.
pub(super) async fn answer(
    method: &str,
    id: Value,
    message: &Value,
    shared: &Arc<Shared>,
    caller: &Caller,
) -> (Option<Value>, bool) {
    match method {
        // listens for direct connections on other addresses, or on none; with
        // `add`, on these as well, until the next change
        "host.direct" => {
            let settings = crate::direct::Settings::from_json(params(message));
            let adding = params(message)["add"] == true;
            let listened = match settings {
                Ok(settings) if adding => shared.direct.add(&settings, accepted(shared)).await,
                Ok(settings) => {
                    let (done, answer) = oneshot::channel();
                    let _ = shared.listen_as.send((settings, done));
                    answer.await.unwrap_or_else(|e| Err(e.to_string()))
                }
                Err(e) => Err(e),
            };
            (
                Some(match listened {
                    Ok(addresses) => result(
                        id,
                        json!({ "listening": addresses, "firewall": shared.direct.firewall() }),
                    ),
                    Err(e) => error(id, -32602, "invalid", &e),
                }),
                false,
            )
        }
        // a pairing code: listens on the address it names, as well as on
        // those listened on, and gives the link for the device
        "host.pair_code" => (
            Some(match pair_code(shared, params(message), caller.id).await {
                Ok(value) => result(id, value),
                Err(e) => error(id, -32602, "invalid", &e),
            }),
            false,
        ),
        // the device that presented the code, once one has; waits up to
        // 10 seconds, so that the call does not time out
        "host.pair_wait" => {
            let pairing = params(message)["pairing"].as_u64().unwrap_or_default();
            let waited = shared.pairing.wait(pairing, Duration::from_secs(10)).await;
            (
                Some(match waited {
                    Ok(Some(request)) => result(
                        id,
                        json!({
                            "device": crate::pairing::key_text(&request.device),
                            "name": request.name,
                            "code": request.code,
                        }),
                    ),
                    Ok(None) => result(id, json!({ "device": null })),
                    Err(ended) => error(id, -32602, ended.code(), &ended.to_string()),
                }),
                false,
            )
        }
        // pairs the device that presented the code, or refuses it
        "host.pair_answer" => {
            let params = params(message);
            let pairing = params["pairing"].as_u64().unwrap_or_default();
            let device = params["device"]
                .as_str()
                .and_then(crate::pairing::parse_key);
            let yes = params["paired"].as_bool() == Some(true);
            let done = match device {
                Some(device) => shared.pairing.answer(pairing, &device, yes).await,
                None => Err("device is not a public key".to_string()),
            };
            (
                Some(match done {
                    Ok(paired) => result(id, json!({ "paired": paired })),
                    Err(e) => error(id, -32602, "invalid", &e),
                }),
                false,
            )
        }
        "host.info" => (
            Some(result(
                id,
                json!({
                    "version": env!("CARGO_PKG_VERSION"),
                    "generation": crate::GENERATION,
                    "features": [],
                    "boot_id": shared.boot_id,
                    "started_at": shared.started_at,
                    "terminals": shared.live_terminals(),
                    // a computer's link, not a maintenance connection
                    "controlled": shared.controlled_by_a_link(),
                    "os": std::env::consts::OS,
                    "arch": std::env::consts::ARCH,
                }),
            )),
            false,
        ),
        "host.stop" => {
            let params = params(message);
            if params.get("stop_terminals").and_then(Value::as_bool) == Some(false) {
                let formats: Vec<String> = params
                    .get("formats")
                    .and_then(Value::as_array)
                    .map(|f| {
                        f.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_else(|| vec!["vt".to_string()]);
                shared.hand_over(&formats).await;
            } else {
                shared.stop_all().await;
            }
            (Some(result(id, json!({}))), true)
        }
        _ => unsupported(id, method),
    }
}

/// Makes a pairing code for `host.pair_code`: listens on `params.address`,
/// or on the first address listened on, or on this machine's Tailscale
/// address, else its address on the local network, as well as on those
/// listened on. It never chooses a public address on its own.
pub(super) async fn pair_code(
    shared: &Arc<Shared>,
    params: &Value,
    owner: u64,
) -> Result<Value, String> {
    let kept = shared.direct.kept();
    let ip: std::net::IpAddr = match params["address"].as_str() {
        Some(address) => address
            .parse()
            .map_err(|_| format!("{address} is not an IP address"))?,
        // never a public address on its own
        None => kept
            .as_ref()
            .and_then(|k| k.addresses.first().copied())
            .or_else(|| {
                crate::interfaces::addresses()
                    .into_iter()
                    .find(|ip| crate::interfaces::network(ip) != "other")
            })
            .ok_or(
                "this machine has no Tailscale or local network address; to pair at a public \
                 address, choose it with --address, once a firewall limits who can reach the port",
            )?,
    };
    let mut addresses = kept
        .as_ref()
        .map(|k| k.addresses.clone())
        .unwrap_or_default();
    if !addresses.contains(&ip) {
        addresses.push(ip);
    }
    let port = match (&params["port"], &kept) {
        (Value::Null, _) => json!(
            kept.as_ref()
                .map_or(crate::direct::DEFAULT_PORT, |k| k.port)
        ),
        (port, Some(k)) if port.as_u64() != Some(u64::from(k.port)) => {
            // the devices paired already connect on the kept port
            let paths = shared.paths.clone();
            let paired = tokio::task::spawn_blocking(move || crate::pairing::devices(&paths))
                .await
                .map_err(|e| e.to_string())?
                .unwrap_or_default();
            if !paired.is_empty() {
                return Err(format!(
                    "the devices paired with this machine connect on port {}; pair without --port",
                    k.port
                ));
            }
            port.clone()
        }
        (port, _) => port.clone(),
    };
    let settings =
        crate::direct::Settings::from_json(&json!({ "addresses": addresses, "port": port }))?;
    // the addresses to listen on again if no device pairs: those from
    // before this pairing, or before the one it replaces
    let before = {
        let mut restore = shared.restore.lock().unwrap_or_else(|e| e.into_inner());
        restore.take().map_or(kept.clone(), |(_, before)| before)
    };
    // listened on now, and kept only once a device pairs
    let adding = crate::direct::Settings {
        addresses: vec![ip],
        port: settings.port,
    };
    shared.direct.add(&adding, accepted(shared)).await?;
    let address = std::net::SocketAddr::new(ip, settings.port);
    let paths = shared.paths.clone();
    let (keys, _) = tokio::task::spawn_blocking(move || crate::pairing::keys(&paths.host_key()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let pairing = shared.pairing.start(owner).map_err(|e| e.to_string())?;
    *shared.restore.lock().unwrap_or_else(|e| e.into_inner()) = Some((pairing.id, before.clone()));
    tokio::spawn(restore_unless_paired(
        shared.clone(),
        pairing.id,
        settings.clone(),
    ));
    let link = crate::pairing::Link {
        address,
        host: *keys.public(),
        secret: pairing.secret,
    };
    Ok(json!({
        "link": link.to_string(),
        "address": link.address,
        "network": crate::interfaces::network(&ip),
        "pairing": pairing.id,
        "expires_in": crate::code_pairing::PAIRING_FOR.as_secs(),
        "firewall": shared.direct.firewall(),
    }))
}

/// Once the pairing `id` ends, keeps the addresses it listened on when it
/// paired its device, or listens on those from before it otherwise, unless
/// a newer pairing replaced it or the addresses changed meanwhile.
pub(super) async fn restore_unless_paired(
    shared: Arc<Shared>,
    id: u64,
    set: crate::direct::Settings,
) {
    let paired = shared.pairing.finished(id).await;
    let before = {
        let mut restore = shared.restore.lock().unwrap_or_else(|e| e.into_inner());
        match restore.as_ref() {
            Some((running, _)) if *running == id => restore.take().map(|(_, before)| before),
            _ => None,
        }
    };
    let Some(before) = before else { return };
    if shared.direct.kept() != before {
        return;
    }
    let next = if paired {
        set
    } else {
        before.unwrap_or_else(|| crate::direct::Settings {
            addresses: Vec::new(),
            port: set.port,
        })
    };
    let (done, answer) = oneshot::channel();
    let _ = shared.listen_as.send((next, done));
    let _ = answer.await;
}
