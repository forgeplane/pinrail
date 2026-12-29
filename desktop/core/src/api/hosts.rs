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
use super::guard::{Authorized, Person, RunsControl};
use crate::Pinrail;
use crate::db::HostKind;
use crate::db::{HostError, HostRow};
use crate::error::Error;
use crate::hosts::{code_pair, config, direct};
use crate::runtime::LOCAL;

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/hosts", get(list).post(add))
        .route("/api/v1/hosts/startable", get(startable))
        .route("/api/v1/hosts/ssh-config", get(ssh_hosts))
        .route("/api/v1/hosts/try", post(try_target))
        .route("/api/v1/hosts/pairings", post(start_pairing))
        .route(
            "/api/v1/hosts/pairings/{pairing}",
            get(pairing).delete(cancel_pairing),
        )
        .route("/api/v1/hosts/skill", put(set_skill))
        .route(
            "/api/v1/hosts/{host}",
            get(show).patch(change).delete(remove),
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
/// `login_needed`, with `needs_key` when only a key can log in, or
/// `unreachable`, with what `ssh` said and when it is tried again, and its
/// `connection`, the state of the link to its host, once the core links to
/// it.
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
        "icon": host.icon,
        "system": host.system,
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
            status["upgrade_command"] = json!(upgrade_command(host.system.as_deref()));
        }
    }
    status
}

/// What upgrades Pinrail on a server paired with a code, run there: in
/// PowerShell on Windows, as `system` names it, else in the shell.
fn upgrade_command(system: Option<&str>) -> &'static str {
    match system {
        Some("windows") => {
            "& ([scriptblock]::Create((irm https://pinrail.dev/install.ps1))) -Server"
        }
        _ => "curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server",
    }
}

fn host_error(error: HostError) -> ApiError {
    match error {
        HostError::NotFound => Error::NotFound("host".into()),
        HostError::NameTaken(message) => Error::invalid("name", message),
        HostError::BadName(message) => Error::invalid("name", message),
        HostError::BadIcon(message) => Error::invalid("icon", message),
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

/// The hosts an agent can start on, this computer first, for the browser
/// extension's New session page: each with its name and icon, whether it is
/// `ready`, and the ids of the `agents` its last probe found. How a host is
/// reached is the person's alone, and is left out.
async fn startable(
    State(state): State<Arc<Pinrail>>,
    _allowed: Authorized<RunsControl>,
) -> Result<Json<Value>, ApiError> {
    let hosts: Vec<Value> = state
        .runtime()
        .hosts()
        .hosts()
        .map_err(Error::Database)?
        .iter()
        .map(|host| {
            let shown = host_json(&state, host);
            let link = &shown["link"];
            let agents: Vec<&Value> = link["probe"]["agents"]
                .as_array()
                .map(|found| found.iter().map(|agent| &agent["id"]).collect())
                .unwrap_or_default();
            json!({
                "id": shown["id"],
                "name": shown["name"],
                "kind": shown["kind"],
                "icon": shown["icon"],
                "system": shown["system"],
                "ready": host.id == LOCAL || link["connection"]["state"] == "ready",
                "agents": agents,
            })
        })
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
    state.runtime().set_up_later(&host.id);
    Ok((StatusCode::CREATED, Json(host_json(&state, &host))).into_response())
}

/// Checks an SSH destination, `{target}`, before it is added: answers with
/// `state` `logged_in`, `login_needed` when the server asks for a password,
/// a code or a host key decision, or `unreachable`, with what `ssh` said in
/// `message`. Nothing is added.
async fn try_target(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let typed = body["target"].as_str().unwrap_or_default();
    let destination =
        config::destination(typed).map_err(|message| Error::invalid("target", message))?;
    let trying = state.clone();
    let found = tokio::spawn(async move { trying.logins().try_target(&destination.target).await })
        .await
        .map_err(|e| Error::Internal(e.to_string()))?;
    use crate::hosts::login::LoginState;
    Ok(Json(match found {
        LoginState::LoggedIn | LoginState::Checking => json!({ "state": "logged_in" }),
        LoginState::LoginNeeded(message) => json!({ "state": "login_needed", "message": message }),
        LoginState::Unreachable(message) => json!({ "state": "unreachable", "message": message }),
    }))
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

/// Renames a server from `{name}`, or changes a host's icon from `{icon}`,
/// where null is the icon of its system.
async fn change(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let hosts = state.runtime().hosts();
    let host = match body.get("icon") {
        Some(icon) => hosts.set_host_icon(&id, icon.as_str()),
        None => hosts.rename_host(&id, body["name"].as_str().unwrap_or_default()),
    }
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
    let row = state.runtime().hosts().host(&id).map_err(Error::Database)?;
    let kind = row.as_ref().map(|h| h.kind);
    let target = row.and_then(|h| h.target);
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
    // the installer of a server paired with a code puts pinrail-host on
    // the PATH, as it says, wherever the program is
    let program = match kind {
        Some(HostKind::Direct) => "pinrail-host",
        _ => HOST_PROGRAM,
    };
    match device {
        Some(device) if paired && !unpaired => Ok(Json(json!({
            "unpair_command": format!("{program} unpair --device {device}"),
        }))
        .into_response()),
        _ => Ok(StatusCode::NO_CONTENT.into_response()),
    }
}

/// Where Pinrail installs `pinrail-host` on a server it reaches with SSH.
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
            "This host is paired with a code, and Pinrail does not reach it with SSH.",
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
    tokio::spawn(async move { crate::hosts::login::check(&checking, &id, &target).await })
        .await
        .map_err(|e| Error::Internal(e.to_string()))?;
    // the check may have named it after its machine
    let host = state
        .runtime()
        .hosts()
        .host(&host.id)
        .map_err(Error::Database)?
        .unwrap_or(host);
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
    let windows = state.logins().is_windows(&id);
    state
        .logins()
        .start_host(&target, windows)
        .await
        .map_err(|why| {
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
    crate::hosts::uninstall::uninstall(&state, &id, &target, link).await?;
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
    state.logins().login_opening();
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
    if !state.logins().login_started(&id, terminal) {
        crate::hosts::login::check_later(&state, &id);
    }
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
) -> Result<pinrail_host_client::link::HostLink, ApiError> {
    remote(state, id)?;
    state
        .runtime()
        .link(id)
        .ok_or_else(|| Error::Unavailable("The host is not connected.".into()).into())
}

/// Takes a host from another computer that uses it, which that computer
/// then waits for, and answers with the host: a server, or this
/// computer's own host when another computer uses it as a server. A host
/// that no other computer uses is left as it is.
async fn take_over(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    // this computer's own host, too, when another computer uses it
    let host = state
        .runtime()
        .hosts()
        .host(&id)
        .map_err(Error::Database)?
        .ok_or_else(|| Error::NotFound(format!("host {id}")))?;
    let link = state
        .runtime()
        .link(&id)
        .ok_or_else(|| Error::Unavailable("The host is not connected.".into()))?;
    if matches!(
        link.state(),
        pinrail_host_client::link::HostState::TakenOver { .. }
    ) {
        link.take_over();
    }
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
    state
        .logins()
        .pair_again(hosts, &state.config().data_dir, &id, &target)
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
        pinrail_host_client::link::HostState::Incompatible { .. }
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
            "This computer is unpaired by removing the host from Pinrail.",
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
    let host = remote(&state, &id)?;
    let link = server_link(&state, &id)?;
    Ok(Json(direct::addresses(&state, &host, &link).await?))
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
    let settings = pinrail_protocol::direct::Settings::from_json(&body)
        .map_err(|e| Error::invalid("addresses", e))?;
    if settings.addresses.is_empty() {
        return Err(Error::invalid("addresses", "Choose at least one address.").into());
    }
    let host = remote(&state, &id)?;
    Ok(Json(
        direct::apply(&state, &host, &link, Some(&settings)).await?,
    ))
}

/// Turns off the direct connection of a connected server.
async fn stop_direct(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let host = remote(&state, &id)?;
    let link = server_link(&state, &id)?;
    Ok(Json(direct::apply(&state, &host, &link, None).await?))
}

/// The skill the app sent, for a call that writes it.
fn skill(state: &Pinrail) -> Result<Value, ApiError> {
    state
        .runtime()
        .skill()
        .ok_or_else(|| Error::Unavailable("The app has not sent the skill yet.".into()).into())
}

/// Asks the server's host to run `method`, and answers with what it says.
async fn call_machine(
    link: &pinrail_host_client::link::HostLink,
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
    _allowed: Authorized<RunsControl>,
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
    _allowed: Authorized<RunsControl>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let link = server_link(&state, &id)?;
    call_machine(
        &link,
        "machine.agents",
        json!({ "sha": state.runtime().skill_sha() }),
    )
    .await
}

/// Connects an agent on a server: writes the app's skill and the hooks
/// that report its status. Answers with the server's agents.
async fn connect_agent(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path((id, agent)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let _turn = state.runtime().skill_turn(&id).await;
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
    let params = json!({ "agent": agent, "sha": state.runtime().skill_sha() });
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
    let link: pinrail_protocol::pairing::Link =
        body["link"]
            .as_str()
            .unwrap_or_default()
            .parse()
            .map_err(|message: String| Error::invalid("link", message))?;
    let name = body["name"].as_str().map(str::to_string);
    let started = code_pair::start(&state, &link, name)
        .await
        .map_err(|error| match error {
            code_pair::StartError::Host(error) => host_error(error),
            code_pair::StartError::Unavailable(message) => Error::Unavailable(message).into(),
        })?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": started.id, "code": started.code, "address": started.address})),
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
    use code_pair::PairingState;
    let mut watching = state
        .runtime()
        .pairings()
        .state(&id)
        .ok_or_else(|| Error::NotFound(format!("pairing {id}")))?;
    let waiting = |s: &PairingState| matches!(s, PairingState::Waiting { .. });
    if query.get("wait").map(String::as_str) == Some("true") {
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(25),
            watching.wait_for(|s| !waiting(s)),
        )
        .await;
    }
    let now = watching.borrow().clone();
    if !waiting(&now) {
        state.runtime().pairings().forget(&id);
    }
    Ok(Json(match now {
        PairingState::Waiting { code } => json!({"state": "waiting", "code": code}),
        PairingState::Paired(host) => json!({"state": "paired", "host": host_json(&state, &host)}),
        PairingState::Refused => json!({"state": "refused"}),
        PairingState::Failed(message) => json!({"state": "failed", "message": message}),
    }))
}

/// Stops a pairing by code that waits, as when the person closes the
/// dialog: the server is not added, whatever the person there answers.
/// Answers 409 when the pairing has ended, as when the server was added.
async fn cancel_pairing(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    match state.runtime().pairings().cancel(&id) {
        Some(true) => Ok(StatusCode::NO_CONTENT),
        Some(false) => Err(Error::Conflict("The pairing has ended already.".into()).into()),
        None => Err(Error::NotFound(format!("pairing {id}")).into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_windows_server_is_upgraded_with_the_powershell_script() {
        assert!(upgrade_command(Some("windows")).contains("install.ps1"));
        assert!(upgrade_command(Some("linux")).contains("install.sh"));
        // a server that connected before its system was recorded
        assert!(upgrade_command(None).contains("install.sh"));
    }
}
