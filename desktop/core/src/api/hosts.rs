//! The hosts agents run on, for Settings › Hosts: listing them, adding a
//! server reached with SSH, renaming and removing one, and the hosts of
//! the person's SSH config to pick from.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

use super::ApiState;
use super::error::ApiError;
use super::guard::Person;
use crate::Pinrail;
use crate::db::{HostError, HostRow};
use crate::error::Error;
use crate::runtime::LOCAL;
use crate::ssh_config;

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/hosts", get(list).post(add))
        .route("/api/v1/hosts/ssh-config", get(ssh_hosts))
        .route(
            "/api/v1/hosts/{host}",
            get(show).patch(rename).delete(remove),
        )
}

/// A host as Settings shows it, with its state: this computer's from its
/// link, and `not_connected` for a server until Pinrail connects to one.
fn host_json(state: &Pinrail, host: &HostRow) -> Value {
    let link = if host.id == LOCAL {
        state.runtime().status()
    } else {
        json!({"enabled": false, "state": "not_connected"})
    };
    json!({
        "id": host.id,
        "name": host.name,
        "kind": host.kind,
        "target": host.target,
        "created_at": host.created_at,
        "last_seen_at": host.last_seen_at,
        "link": link,
    })
}

fn host_error(error: HostError) -> ApiError {
    match error {
        HostError::NotFound => Error::NotFound("host".into()),
        HostError::NameTaken(message) => Error::invalid("name", message),
        HostError::BadName(message) => Error::invalid("name", message),
        HostError::TargetTaken(message) => Error::invalid("target", message),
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
        ssh_config::destination(typed).map_err(|message| Error::invalid("target", message))?;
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
/// it stay. Answers 409 while agents still run on it.
async fn remove(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state
        .runtime()
        .hosts()
        .remove_host(&id)
        .map_err(host_error)?;
    Ok(StatusCode::NO_CONTENT)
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
    let hosts = tokio::task::spawn_blocking(move || {
        home.as_deref().map(ssh_config::hosts).unwrap_or_default()
    })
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
