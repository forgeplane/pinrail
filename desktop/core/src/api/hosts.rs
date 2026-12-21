//! The hosts agents run on, for Settings › Hosts: listing them, adding a
//! server reached with SSH or paired with a code, renaming and removing
//! one, and the hosts of the person's SSH config to pick from.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde_json::{Value, json};

use super::ApiState;
use super::error::ApiError;
use super::guard::Person;
use crate::Pinrail;
use crate::db::HostKind;
use crate::db::{HostError, HostRow};
use crate::error::Error;
use crate::hosts::config;
use crate::runtime::LOCAL;

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/hosts", get(list).post(add))
        .route("/api/v1/hosts/ssh-config", get(ssh_hosts))
        .route("/api/v1/hosts/pairings", post(start_pairing))
        .route(
            "/api/v1/hosts/pairings/{pairing}",
            get(pairing).delete(cancel_pairing),
        )
        .route("/api/v1/hosts/skill", put(set_skill))
        .route(
            "/api/v1/hosts/{host}",
            get(show).patch(rename).delete(remove),
        )
        .route("/api/v1/hosts/{host}/check", post(check))
        .route("/api/v1/hosts/{host}/take-over", post(take_over))
        .route("/api/v1/hosts/{host}/reconnect", post(reconnect))
        .route("/api/v1/hosts/{host}/pair-again", post(pair_again))
        .route("/api/v1/hosts/{host}/login", post(login).delete(stop_login))
        .route(
            "/api/v1/hosts/{host}/install",
            post(install).delete(uninstall),
        )
        .route("/api/v1/hosts/{host}/agents", get(agents))
        .route("/api/v1/hosts/{host}/folders", get(folders))
        .route(
            "/api/v1/hosts/{host}/agents/{agent}",
            put(connect_agent).delete(disconnect_agent),
        )
        .route("/api/v1/hosts/{host}/devices", get(devices))
        .route(
            "/api/v1/hosts/{host}/direct",
            get(direct).put(set_direct).delete(stop_direct),
        )
        .route(
            "/api/v1/hosts/{host}/devices/{device}",
            axum::routing::delete(remove_device),
        )
}

/// A host as Settings shows it, with its state: this computer's from its
/// link, and a server's from its login: `checking`, `logged_in`,
/// `login_needed` or `unreachable`, with what `ssh` said and when it is
/// tried again, and its `connection`, the state of the link to its host,
/// once the core links to it.
fn host_json(state: &Pinrail, host: &HostRow) -> Value {
    let link = if host.id == LOCAL {
        state.runtime().status()
    } else if host.kind == HostKind::Direct {
        direct_status(state, host)
    } else {
        let mut link = state.logins().status(&host.id);
        if let Some(connection) = state.runtime().server_status(&host.id) {
            link["connection"] = connection;
        }
        // the same server, added before under another name, is linked alone
        if let Ok(hosts) = state.runtime().hosts().hosts()
            && let Some(other) = crate::runtime::duplicate_of(state, &hosts, &host.id)
        {
            link["duplicate_of"] = json!(other.name);
        }
        link
    };
    // also while the link has ended so, before the flag is recorded
    let unpaired = host.unpaired || link["connection"]["state"] == "unpaired";
    json!({
        "id": host.id,
        "name": host.name,
        "kind": host.kind,
        "target": host.target,
        "created_at": host.created_at,
        "last_seen_at": host.last_seen_at,
        "unpaired": unpaired,
        "link": link,
    })
}

/// The state of a server paired with a code: `paired`, with its
/// `connection` once the core links to it, and `install` as `upgrade`, with
/// the command to run there, while its Pinrail is older than this app's.
fn direct_status(state: &Pinrail, host: &HostRow) -> Value {
    let id = &host.id;
    let mut status = json!({"enabled": true, "state": "paired"});
    if host.unpaired {
        status["connection"] = json!({"enabled": true, "state": "unpaired"});
        return status;
    }
    if let Some(connection) = state.runtime().server_status(id) {
        // a host that speaks an older generation, or did not say which
        let incompatible = connection["state"] == "incompatible" && connection["newer"] != true;
        status["connection"] = connection;
        let older = state
            .runtime()
            .server_version(id)
            .is_some_and(|there| crate::hosts::install::older(&there, crate::VERSION));
        if older || incompatible {
            status["install"] = json!("upgrade");
            status["upgrade_command"] = json!(UPGRADE_COMMAND);
        }
    }
    status
}

/// What upgrades Pinrail on a server paired with a code, run there.
pub const UPGRADE_COMMAND: &str = "curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server";

fn host_error(error: HostError) -> ApiError {
    match error {
        HostError::NotFound => Error::NotFound("host".into()),
        HostError::NameTaken(message) => Error::invalid("name", message),
        HostError::BadName(message) => Error::invalid("name", message),
        HostError::TargetTaken(message) => Error::invalid("target", message),
        HostError::KeyTaken(message) => Error::invalid("link", message),
        HostError::Local => Error::invalid("host", "This computer cannot be renamed or removed."),
        HostError::Running(n) => Error::Conflict(if n == 1 {
            "An agent still runs on this host. Stop it before removing the host.".into()
        } else {
            format!("{n} agents still run on this host. Stop them before removing the host.")
        }),
        HostError::Database(error) => Error::Database(error),
    }
    .into()
}

/// Every host not removed, this computer first.
async fn list(State(state): State<Arc<Pinrail>>, _person: Person) -> Result<Json<Value>, ApiError> {
    let hosts: Vec<Value> = state
        .runtime()
        .hosts()
        .hosts()
        .map_err(Error::Database)?
        .iter()
        .map(|host| host_json(&state, host))
        .collect();
    Ok(Json(json!({ "hosts": hosts })))
}

/// Adds a server from `{target, name?}`: `target` is a destination as
/// `ssh` takes it, or a `Host` alias of the SSH config; `name` defaults to
/// the alias, or to the host's first label. Answers 201 with the host.
async fn add(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let typed = body["target"].as_str().unwrap_or_default();
    let destination =
        config::destination(typed).map_err(|message| Error::invalid("target", message))?;
    let name = body["name"]
        .as_str()
        .map(str::to_string)
        .unwrap_or(destination.name);
    let host = state
        .runtime()
        .hosts()
        .add_ssh_host(&name, &destination.target)
        .map_err(host_error)?;
    Ok((StatusCode::CREATED, Json(host_json(&state, &host))).into_response())
}

/// One host. This computer's also carries what its host process says of
/// itself and its terminals.
async fn show(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let host = state
        .runtime()
        .hosts()
        .host(&id)
        .map_err(Error::Database)?
        .ok_or_else(|| Error::NotFound(format!("host {id}")))?;
    let mut value = host_json(&state, &host);
    if id == LOCAL
        && let Some(link) = state.runtime().host()
    {
        if let Ok(info) = link.call("host.info", json!({})).await {
            value["info"] = info;
        }
        if let Ok(terminals) = link.call("terminal.list", json!({})).await {
            value["terminals"] = terminals;
        }
    }
    Ok(Json(value))
}

/// Renames a server from `{name}`.
async fn rename(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let name = body["name"].as_str().unwrap_or_default();
    let host = state
        .runtime()
        .hosts()
        .rename_host(&id, name)
        .map_err(host_error)?;
    Ok(Json(host_json(&state, &host)))
}

/// Removes a server from the hosts Pinrail lists; the sessions that ran on
/// it stay. Answers 409 while agents still run on it. A server that could
/// not be told to forget this computer, as one that is offline, answers 200
/// with the `unpair_command` that removes it there.
async fn remove(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let target = state
        .runtime()
        .hosts()
        .host(&id)
        .map_err(Error::Database)?
        .and_then(|h| h.target);
    let paired = state
        .runtime()
        .hosts()
        .host_key(&id)
        .map_err(Error::Database)?
        .is_some();
    // unpaired while the link runs, which stops once the host is removed
    state
        .runtime()
        .hosts()
        .may_remove_host(&id)
        .map_err(host_error)?;
    let unpaired = match state.runtime().link(&id) {
        Some(link) => crate::runtime::unpair_this(&state, &link).await,
        None => false,
    };
    state
        .runtime()
        .hosts()
        .remove_host(&id)
        .map_err(host_error)?;
    // the link goes first, or it would open the shared connection again
    state.runtime().unlink(&id);
    if let Some(target) = target {
        state.logins().forget(&id, &target).await;
    }
    let device = crate::hosts::device::device_key(&state.config().data_dir);
    match device {
        Some(device) if paired && !unpaired => Ok(Json(json!({
            "unpair_command": format!("{HOST_PROGRAM} unpair --device {device}"),
        }))
        .into_response()),
        _ => Ok(StatusCode::NO_CONTENT.into_response()),
    }
}

/// Where Pinrail installs `pinrail-host` on a server.
const HOST_PROGRAM: &str = "~/.local/share/pinrail/bin/pinrail-host";

/// A server, reached with SSH or paired with a code.
fn remote(state: &Pinrail, id: &str) -> Result<HostRow, ApiError> {
    let host = state
        .runtime()
        .hosts()
        .host(id)
        .map_err(Error::Database)?
        .ok_or_else(|| Error::NotFound(format!("host {id}")))?;
    if host.kind == HostKind::Local {
        return Err(Error::invalid("host", "This is this computer.").into());
    }
    Ok(host)
}

/// A server reached with SSH, and its target: this computer has none, nor
/// does a server paired with a code.
fn server(state: &Pinrail, id: &str) -> Result<(HostRow, String), ApiError> {
    let host = state
        .runtime()
        .hosts()
        .host(id)
        .map_err(Error::Database)?
        .ok_or_else(|| Error::NotFound(format!("host {id}")))?;
    match host.target.clone() {
        Some(target) if host.kind == HostKind::Ssh => Ok((host, target)),
        _ if host.kind == HostKind::Direct => Err(Error::invalid(
            "host",
            "This server is paired with a code, and Pinrail does not reach it with SSH.",
        )
        .into()),
        _ => Err(Error::invalid("host", "This computer needs no login.").into()),
    }
}

/// Checks a server's login now, without prompting, and answers with the
/// host as it then stands. The check runs in a task of its own, so that it
/// ends when the window that asked closes.
async fn check(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (host, target) = server(&state, &id)?;
    let checking = state.clone();
    tokio::spawn(async move { checking.logins().check(&id, &target).await })
        .await
        .map_err(|e| Error::Internal(e.to_string()))?;
    Ok(Json(host_json(&state, &host)))
}

/// Installs this version of `pinrail-host` and `pinrail` on a server that
/// is logged in to, or upgrades them, and answers with the host as it is
/// probed afterwards, with `linked` saying whether `~/.local/bin/pinrail`
/// is Pinrail's. The install runs in a task of its own, so that it ends
/// when the window that asked closes.
async fn install(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (host, target) = server(&state, &id)?;
    tokio::spawn(install_on(state, host, id, target))
        .await
        .map_err(|e| Error::Internal(e.to_string()))?
}

async fn install_on(
    state: Arc<Pinrail>,
    host: HostRow,
    id: String,
    target: String,
) -> Result<Json<Value>, ApiError> {
    let config = state.config();
    let sources = crate::hosts::install::Sources {
        archives: config.host_archives.clone(),
        cache: crate::hosts::install::cache_dir(&config.data_dir),
        host_binary: config
            .host_binary
            .clone()
            .unwrap_or_else(crate::runtime::bundled_host),
        cli_binary: config.cli_binary.clone(),
    };
    let link = state.logins().install(&id, &target, &sources).await?;
    // pairs again at the next connection, in case the server lost its key
    state
        .runtime()
        .hosts()
        .set_host_key(&id, None)
        .map_err(Error::Database)?;
    // the new host replaces the running one and takes over its terminals;
    // the link starts again from what is stored, without the old key
    state.logins().start_host(&target).await.map_err(|why| {
        Error::Unavailable(format!(
            "Pinrail was installed on {}, but its new version did not start: {why}.",
            host.name
        ))
    })?;
    state.runtime().unlink(&id);
    let mut answer = host_json(&state, &host);
    answer["linked"] = json!(link != crate::hosts::install::Link::Other);
    Ok(Json(answer))
}

/// Uninstalls Pinrail from a server: disconnects its agents, stops what
/// runs there and the host, and deletes Pinrail's programs and files. The
/// server and the sessions that ran on it stay. Answers with the host as it
/// is probed afterwards, or 409 on a server where the app keeps its data.
async fn uninstall(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (host, target) = server(&state, &id)?;
    let link = server_link(&state, &id)?;
    let app = state.clone();
    // a task of its own, so that it goes on when the window is closed
    tokio::spawn(async move {
        let stop = async {
            let sha = skill_sha(&app);
            let agents = link
                .call("machine.agents", json!({ "sha": sha }))
                .await
                .map_err(|e| e.to_string())?;
            for agent in agents.as_array().into_iter().flatten() {
                if agent["found"] == true {
                    let params = json!({ "agent": agent["id"], "sha": sha });
                    link.call("machine.disconnect", params)
                        .await
                        .map_err(|e| format!("{}: {e}", agent["name"].as_str().unwrap_or("")))?;
                }
            }
            app.runtime().stop_host(&id).await?;
            // or it would start the host again
            app.runtime().unlink(&id);
            Ok(())
        };
        app.logins().uninstall(&id, &target, stop).await?;
        // the server's key went with its files
        app.runtime()
            .hosts()
            .set_host_key(&id, None)
            .map_err(Error::Database)?;
        app.runtime()
            .hosts()
            .set_host_direct(&id, None)
            .map_err(Error::Database)?;
        app.runtime()
            .hosts()
            .set_host_devices(&id, &[])
            .map_err(Error::Database)
    })
    .await
    .map_err(|e| Error::Internal(e.to_string()))??;
    Ok(Json(host_json(&state, &host)))
}

/// Opens a terminal on this computer that logs in to the server with
/// `ssh -M`, where the person answers what it asks, or answers with the
/// one already open. Answers 201 with the terminal. Once it exits, the
/// server is checked at once, and the host forgets the terminal.
async fn login(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let (_, target) = server(&state, &id)?;
    let link = state
        .runtime()
        .host()
        .ok_or_else(|| Error::Unavailable("The terminal host is not running.".into()))?;
    let _opening = state.logins().opening.lock().await;
    if let Some(terminal) = state.logins().login_terminal(&id) {
        return Ok((
            StatusCode::CREATED,
            Json(json!({ "terminal": format!("{LOCAL}:{terminal}") })),
        )
            .into_response());
    }
    let reply = link
        .call(
            "terminal.spawn",
            json!({
                "argv": state.logins().login_argv(&target),
                "cwd": crate::config::home_dir()
                    .unwrap_or_else(|| std::path::PathBuf::from("/"))
                    .to_string_lossy(),
                "cols": 100,
                "rows": 24,
                "session_env": state.runtime().session_env(LOCAL),
                "labels": {"login": id},
                // nothing of a login is worth keeping once it ends
                "ephemeral": true,
            }),
        )
        .await
        .map_err(|e| Error::Unavailable(format!("The login terminal could not be opened: {e}")))?;
    let terminal = reply["terminal"]
        .as_str()
        .ok_or_else(|| Error::Internal("the host named no terminal".into()))?;
    state.logins().login_started(&id, terminal);
    Ok((
        StatusCode::CREATED,
        Json(json!({ "terminal": format!("{LOCAL}:{terminal}") })),
    )
        .into_response())
}

/// The named hosts of the person's SSH config, each with `added` when a
/// host Pinrail lists already has its alias as its destination.
async fn ssh_hosts(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
) -> Result<Json<Value>, ApiError> {
    let home = state.config().ssh_home.clone();
    let listed: Vec<String> = state
        .runtime()
        .hosts()
        .hosts()
        .map_err(Error::Database)?
        .into_iter()
        .filter_map(|h| h.target)
        .collect();
    let hosts =
        tokio::task::spawn_blocking(move || home.as_deref().map(config::hosts).unwrap_or_default())
            .await
            .map_err(|e| Error::Internal(e.to_string()))?;
    let hosts: Vec<Value> = hosts
        .into_iter()
        .map(|h| {
            json!({
                "alias": h.alias,
                "hostname": h.hostname,
                "user": h.user,
                "port": h.port,
                "added": listed.contains(&h.alias),
            })
        })
        .collect();
    Ok(Json(json!({ "hosts": hosts })))
}

/// Stops the server's login terminal, when the person closes it before
/// logging in, so that no prompt is left waiting.
async fn stop_login(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    server(&state, &id)?;
    if let Some(terminal) = state.logins().login_terminal(&id)
        && let Some(link) = state.runtime().host()
    {
        let _ = link
            .call(
                "terminal.stop",
                json!({"terminal": terminal, "grace_ms": 2_000}),
            )
            .await;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Takes the `pinrail` skill the app built, `{files, sha, base}` with each
/// file `{path, data}` and its data in base64, for the agents on servers,
/// and brings the skills of the agents connected on each linked server up
/// to date with it. The app sends it when it starts and whenever the skill
/// changes, as when a plugin is installed.
async fn set_skill(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Json(body): Json<Value>,
) -> Result<StatusCode, ApiError> {
    let files = body["files"].as_array().filter(|files| !files.is_empty());
    if files.is_none() || body["sha"].as_str().is_none_or(str::is_empty) {
        return Err(Error::invalid("files", "The skill needs files and a sha.").into());
    }
    crate::runtime::share_skill(&state, body);
    Ok(StatusCode::NO_CONTENT)
}

/// The link to the server `id` while the core is connected to it.
pub(super) fn server_link(
    state: &Pinrail,
    id: &str,
) -> Result<pinrail_host::link::HostLink, ApiError> {
    remote(state, id)?;
    state
        .runtime()
        .link(id)
        .ok_or_else(|| Error::Unavailable("The server is not connected.".into()).into())
}

/// Connects to a server that another computer took over, which that
/// computer then gives up, and answers with the host. A server that was
/// not taken over is left as it is.
async fn take_over(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let link = server_link(&state, &id)?;
    if link.state() == pinrail_host::link::HostState::TakenOver {
        link.reconnect();
    }
    let host = remote(&state, &id)?;
    Ok(Json(host_json(&state, &host)))
}

/// Pairs this computer again with a server reached with SSH that another
/// computer removed it from, and answers with the host. The link starts
/// again with the direct route, if the person turned it on.
async fn pair_again(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (host, target) = server(&state, &id)?;
    let hosts = state.runtime().hosts();
    hosts.set_host_key(&id, None).map_err(Error::Database)?;
    hosts
        .set_host_unpaired(&id, false)
        .map_err(Error::Database)?;
    state
        .logins()
        .pair(hosts, &state.config().data_dir, &id, &target)
        .await
        .map_err(|why| {
            Error::Unavailable(format!(
                "Pinrail could not pair this computer with {} again: {why}",
                host.name
            ))
        })?;
    state.runtime().unlink(&id);
    let host = remote(&state, &id)?;
    Ok(Json(host_json(&state, &host)))
}

/// Tries a server whose host speaks another generation of the protocol
/// again now, as once one side was upgraded, and answers with the host. A
/// server in another state is left as it is.
async fn reconnect(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let link = server_link(&state, &id)?;
    if matches!(
        link.state(),
        pinrail_host::link::HostState::Incompatible { .. }
    ) {
        link.reconnect();
    }
    let host = remote(&state, &id)?;
    Ok(Json(host_json(&state, &host)))
}

/// The devices paired with a server, each with `this` for this computer
/// and `removing` for one the person removed that the server still has.
fn devices_json(state: &Pinrail, id: &str) -> Result<Json<Value>, ApiError> {
    let this = crate::hosts::device::device_key(&state.config().data_dir);
    let devices: Vec<Value> = state
        .runtime()
        .hosts()
        .host_devices(id)
        .map_err(Error::Database)?
        .into_iter()
        .map(|d| {
            json!({
                "this": this.as_ref() == Some(&d.key),
                "key": d.key,
                "name": d.name,
                "paired_at": d.paired_at,
                "removing": d.removing,
            })
        })
        .collect();
    Ok(Json(json!({ "devices": devices })))
}

/// The devices paired with a server: as it lists them now while it is
/// connected, and as it last did otherwise.
async fn devices(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    remote(&state, &id)?;
    if let Some(link) = state.runtime().link(&id) {
        crate::runtime::sync_devices(&state, &id, &link).await;
    }
    devices_json(&state, &id)
}

/// Removes a paired device from a server: now while the server is
/// connected, and otherwise once it is. Answers with the devices.
async fn remove_device(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path((id, device)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    remote(&state, &id)?;
    if crate::hosts::device::device_key(&state.config().data_dir).as_ref() == Some(&device) {
        return Err(Error::invalid(
            "device",
            "This computer is unpaired by removing the server from Pinrail.",
        )
        .into());
    }
    let found = state
        .runtime()
        .hosts()
        .remove_host_device(&id, &device)
        .map_err(Error::Database)?;
    if !found {
        return Err(Error::NotFound("device".into()).into());
    }
    if let Some(link) = state.runtime().link(&id) {
        crate::runtime::sync_devices(&state, &id, &link).await;
    }
    devices_json(&state, &id)
}

/// The direct connection of a server: the addresses its host could listen
/// on, each with its network (`tailscale`, `lan` or `other`), and the
/// addresses and port it listens on, or `null` while it is off.
async fn direct(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let link = server_link(&state, &id)?;
    direct_json(&state, &id, &link).await
}

/// Why a server's host did not do what the direct connection asked:
/// an address it refused, a host older than the app, which a reinstall
/// brings up to date, or a link that is down.
fn direct_failure(name: &str, error: pinrail_host::link::HostError) -> Error {
    use pinrail_host::link::HostError;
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

async fn direct_json(
    state: &Pinrail,
    id: &str,
    link: &pinrail_host::link::HostLink,
) -> Result<Json<Value>, ApiError> {
    let host = remote(state, id)?;
    let found = link
        .call("machine.addresses", json!({}))
        .await
        .map_err(|e| direct_failure(&host.name, e))?;
    // the server's own, which another computer may have changed
    let direct = match found.get("direct") {
        Some(direct) => direct.clone(),
        None => state
            .runtime()
            .hosts()
            .host_direct(id)
            .map_err(Error::Database)?
            .map(|settings| settings.to_json())
            .into(),
    };
    Ok(Json(json!({
        "addresses": found["addresses"],
        "direct": direct,
    })))
}

/// Turns on the direct connection of a connected server, on the addresses
/// and the port given, or changes them. The link then connects again,
/// directly when it can.
async fn set_direct(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let link = server_link(&state, &id)?;
    let settings = pinrail_host::direct::Settings::from_json(&body)
        .map_err(|e| Error::invalid("addresses", e))?;
    if settings.addresses.is_empty() {
        return Err(Error::invalid("addresses", "Choose at least one address.").into());
    }
    apply_direct(&state, &id, &link, Some(&settings)).await
}

/// Turns off the direct connection of a connected server.
async fn stop_direct(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let link = server_link(&state, &id)?;
    apply_direct(&state, &id, &link, None).await
}

/// Tells the server's host what to listen on, records it, and connects
/// again so that the link takes the new route.
async fn apply_direct(
    state: &Arc<Pinrail>,
    id: &str,
    link: &pinrail_host::link::HostLink,
    settings: Option<&pinrail_host::direct::Settings>,
) -> Result<Json<Value>, ApiError> {
    let asked = settings.map_or_else(|| json!({"addresses": []}), |s| s.to_json());
    let host = remote(state, id)?;
    if host.kind == HostKind::Direct && settings.is_none() {
        return Err(Error::invalid(
            "addresses",
            "A server paired with a code connects only directly, so its direct connection \
             stays on.",
        )
        .into());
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
            .map_err(|e| direct_failure(&host.name, e))?["direct"]
            .clone();
        let mut trial = asked.clone();
        trial["add"] = json!(true);
        link.call("host.direct", trial)
            .await
            .map_err(|e| direct_failure(&host.name, e))?;
        if let Err(why) = reach(state, id, settings).await {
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
            )
            .into());
        }
    }
    link.call("host.direct", asked)
        .await
        .map_err(|e| direct_failure(&host.name, e))?;
    state
        .runtime()
        .hosts()
        .set_host_direct(id, settings)
        .map_err(Error::Database)?;
    let answer = direct_json(state, id, link).await;
    state.runtime().unlink(id);
    answer
}

/// Whether this computer reaches the server `id`, paired with it, at the
/// addresses of `settings`.
async fn reach(
    state: &Pinrail,
    id: &str,
    settings: &pinrail_host::direct::Settings,
) -> Result<(), String> {
    let host = state
        .runtime()
        .hosts()
        .host_key(id)
        .ok()
        .flatten()
        .and_then(|key| pinrail_host::pairing::parse_key(&key))
        .ok_or("this computer is not paired with it")?;
    let (device, _) = crate::hosts::device::device_keys(&state.config().data_dir)
        .map_err(|e| format!("this computer's key could not be read: {e}"))?;
    let addresses: Vec<std::net::SocketAddr> = settings
        .addresses
        .iter()
        .filter(|ip| !state.config().unreachable.contains(ip))
        .map(|ip| std::net::SocketAddr::new(*ip, settings.port))
        .collect();
    if addresses.is_empty() {
        return Err("it did not answer".to_string());
    }
    pinrail_host::link::reachable(&addresses, &device, &host)
        .await
        .map(|_| ())
}

/// The skill the app sent, for a call that writes it.
fn skill(state: &Pinrail) -> Result<Value, ApiError> {
    state
        .runtime()
        .skill()
        .ok_or_else(|| Error::Unavailable("The app has not sent the skill yet.".into()).into())
}

/// The sha of the skill the app sent, or none.
fn skill_sha(state: &Pinrail) -> String {
    state
        .runtime()
        .skill()
        .and_then(|skill| skill["sha"].as_str().map(str::to_string))
        .unwrap_or_default()
}

/// Asks the server's host to run `method`, and answers with what it says.
async fn call_machine(
    link: &pinrail_host::link::HostLink,
    method: &str,
    params: Value,
) -> Result<Json<Value>, ApiError> {
    link.call(method, params)
        .await
        .map(|agents| Json(json!({ "agents": agents })))
        .map_err(|e| Error::Unavailable(e.to_string()).into())
}

/// A folder on a server, the home folder unless `path` names one, with its
/// parent and its subfolders, for the New session page to browse.
async fn folders(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let link = server_link(&state, &id)?;
    let path = query.get("path").cloned().unwrap_or_default();
    link.call("machine.folders", json!({ "path": path }))
        .await
        .map(Json)
        .map_err(|e| Error::Unavailable(e.to_string()).into())
}

/// The agents on a server, found or not, each with the state of its
/// connection to Pinrail against the app's skill, as Settings › Agents
/// lists those of this computer.
async fn agents(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let link = server_link(&state, &id)?;
    call_machine(&link, "machine.agents", json!({ "sha": skill_sha(&state) })).await
}

/// Connects an agent on a server: writes the app's skill and the hooks
/// that report its status. Answers with the server's agents.
async fn connect_agent(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path((id, agent)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let link = server_link(&state, &id)?;
    let mut params = skill(&state)?;
    params["agent"] = json!(agent);
    call_machine(&link, "machine.connect", params).await
}

/// Removes what connecting an agent on a server wrote. Answers with the
/// server's agents.
async fn disconnect_agent(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path((id, agent)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let link = server_link(&state, &id)?;
    let params = json!({ "agent": agent, "sha": skill_sha(&state) });
    call_machine(&link, "machine.disconnect", params).await
}

/// Pairs this computer with a server by code, from `{link, name?}`: `link`
/// is what `pinrail-host pair-code` printed there, and `name` the host's
/// name here, the server's address by default. Answers 201 with the
/// pairing's `id` and the `code` to compare with the one the server shows.
/// The server is added once the person there confirms the code; follow
/// the pairing with `GET /api/v1/hosts/pairings/{id}`.
async fn start_pairing(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let link: pinrail_host::pairing::Link = body["link"]
        .as_str()
        .unwrap_or_default()
        .parse()
        .map_err(|message: String| Error::invalid("link", message))?;
    let key = pinrail_host::pairing::key_text(&link.host);
    let name = body["name"]
        .as_str()
        .map_or_else(|| link.address.ip().to_string(), str::to_string);
    // a server already added pairs again in place, with its id and history
    let again = state
        .runtime()
        .hosts()
        .direct_host_with_key(&key)
        .map_err(Error::Database)?;
    let name = match &again {
        Some(host) => host.name.clone(),
        None => state
            .runtime()
            .hosts()
            .may_add_direct_host(&name, &key)
            .map_err(host_error)?,
    };
    let device =
        crate::hosts::device::pairing_keys(state.runtime().hosts(), &state.config().data_dir)
            .map_err(Error::Unavailable)?;
    let asking = crate::hosts::code_pair::ask(&link, &device, &crate::hosts::device::device_name())
        .await
        .map_err(Error::Unavailable)?;
    let code = asking.code.clone();
    let id = crate::id::next_host_pairing();
    let (done, state_rx) = tokio::sync::watch::channel(json!({"state": "waiting", "code": code}));
    let settings = pinrail_host::direct::Settings {
        addresses: vec![link.address.ip()],
        port: link.address.port(),
    };
    let app = state.clone();
    let deciding = Arc::new(std::sync::Mutex::new(false));
    let decided = deciding.clone();
    let ended_id = id.clone();
    let task = tokio::spawn(async move {
        let answer = asking.answer().await;
        {
            // a cancel waits until the server is added, or not
            let cancelled = decided.lock().unwrap_or_else(|e| e.into_inner());
            if *cancelled {
                return;
            }
            let add = || {
                match &again {
                    Some(host) => {
                        let paired = app.runtime().hosts().pair_direct_again(&host.id, &settings);
                        // the link starts again at the new address
                        app.runtime().unlink(&host.id);
                        paired.map_err(HostError::Database)
                    }
                    None => app
                        .runtime()
                        .hosts()
                        .add_direct_host(&name, &key, &settings),
                }
            };
            let finished = match answer {
                Ok(true) => match add() {
                    Ok(host) => json!({"state": "paired", "host": host_json(&app, &host)}),
                    Err(error) => {
                        let message = match error {
                            HostError::NameTaken(m) | HostError::KeyTaken(m) => m,
                            other => format!("{other:?}"),
                        };
                        json!({"state": "failed", "message": message})
                    }
                },
                Ok(false) => json!({"state": "refused"}),
                Err(message) => json!({"state": "failed", "message": message}),
            };
            let _ = done.send(finished);
        }
        // an ended pairing that is never read is forgotten after a while
        tokio::time::sleep(PAIRING_KEPT).await;
        app.runtime().forget_pairing(&ended_id);
    });
    state
        .runtime()
        .add_pairing(&id, state_rx, task.abort_handle(), deciding);
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": id, "code": code, "address": link.address})),
    )
        .into_response())
}

/// A pairing by code: `waiting` for the person at the server, `paired`
/// with the `host` added, `refused` when they did not confirm the code, or
/// `failed` with a `message`. With `wait=true`, waits up to 25 seconds for
/// it to leave `waiting`. A pairing that ended is forgotten once read.
async fn pairing(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let mut watching = state
        .runtime()
        .pairing(&id)
        .ok_or_else(|| Error::NotFound(format!("pairing {id}")))?;
    if query.get("wait").map(String::as_str) == Some("true") {
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(25),
            watching.wait_for(|s| s["state"] != "waiting"),
        )
        .await;
    }
    let now = watching.borrow().clone();
    if now["state"] != "waiting" {
        state.runtime().forget_pairing(&id);
    }
    Ok(Json(now))
}

/// How long an ended pairing by code is kept for the person to read.
const PAIRING_KEPT: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// Stops a pairing by code that waits, as when the person closes the
/// dialog: the server is not added, whatever the person there answers.
/// Answers 409 when the pairing has ended, as when the server was added.
async fn cancel_pairing(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    match state.runtime().cancel_pairing(&id) {
        Some(true) => Ok(StatusCode::NO_CONTENT),
        Some(false) => Err(Error::Conflict("The pairing has ended already.".into()).into()),
        None => Err(Error::NotFound(format!("pairing {id}")).into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pinrail_host::link::HostError;

    #[test]
    fn a_server_without_direct_connections_is_asked_to_reinstall() {
        let older = HostError::Refused {
            code: "unsupported".into(),
            message: "no method \"machine.addresses\"".into(),
        };
        let message = direct_failure("hetzner", older).to_string();
        assert!(
            message.contains("Pinrail on hetzner is older than this app"),
            "{message}"
        );
        let invalid = HostError::Refused {
            code: "invalid".into(),
            message: "0.0.0.0 would listen on every address".into(),
        };
        assert!(matches!(
            direct_failure("hetzner", invalid),
            Error::Invalid(_)
        ));
        assert!(matches!(
            direct_failure("hetzner", HostError::Offline),
            Error::Unavailable(_)
        ));
    }
}
