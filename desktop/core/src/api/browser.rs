//! `/api/v1/browser`: pairing a browser extension with Pinrail, and the
//! paired extensions.
//!
//! The extension starts a pairing with `POST /pairings`, which needs no
//! token, and shows the code it is answered with. It then long-polls
//! `GET /pairings/{id}/wait` with the secret whose digest it gave, as
//! `Authorization: Bearer <secret>`. The person approves or denies the
//! pairing in the app. An approved extension receives its token once, and
//! checks it with `GET /extension`, which answers what it was granted.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde_json::{Value, json};

use super::ApiState;
use super::error::ApiError;
use super::guard::{Person, refuse};
use super::parse_body;
use crate::Pinrail;
use crate::browser::{PAIRING_SECONDS, Paired, PairingError, is_extension_origin};

/// The route that starts a pairing.
const PAIRINGS: &str = "/api/v1/browser/pairings";

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/browser/pairings", post(request))
        .route("/api/v1/browser/pairings/{id}/wait", get(wait))
        .route("/api/v1/browser/pairings/{id}/approve", post(approve))
        .route("/api/v1/browser/pairings/{id}/deny", post(deny))
        .route("/api/v1/browser/extension", get(current))
        .route("/api/v1/browser/extensions", get(extensions))
        .route("/api/v1/browser/extensions/{id}", delete(remove))
}

/// Whether a request is one an extension makes to be paired: starting a
/// pairing, or waiting for one.
pub(super) fn is_pairing_route(path: &str) -> bool {
    path == PAIRINGS
        || path
            .strip_prefix(PAIRINGS)
            .and_then(|rest| rest.strip_prefix('/'))
            .and_then(|rest| rest.strip_suffix("/wait"))
            .is_some_and(|id| !id.is_empty() && !id.contains('/'))
}

impl IntoResponse for PairingError {
    fn into_response(self) -> Response {
        match self {
            PairingError::TooMany => refuse(
                StatusCode::TOO_MANY_REQUESTS,
                "too_many_pairings",
                "Other pairings are waiting for an answer in Pinrail. Try again in two minutes."
                    .into(),
            ),
            PairingError::WrongSecret => refuse(
                StatusCode::UNAUTHORIZED,
                "pairing_secret",
                "only the extension that started this pairing can wait for it".into(),
            ),
            PairingError::Failed(error) => ApiError(error).into_response(),
        }
    }
}

/// Starts a pairing for the extension the request comes from, by its
/// `Origin`. The body gives `name`, `browser`, `scopes` and
/// `secret_digest`. Answers 201 with the pairing: its `id`, the `code` to
/// show and `expires_at`. Answers 429 while three pairings wait.
async fn request(
    State(state): State<Arc<Pinrail>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, PairingError> {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .filter(|origin| is_extension_origin(origin));
    let Some(origin) = origin else {
        return Ok(refuse(
            StatusCode::FORBIDDEN,
            "extension_origin",
            "only a browser extension can be paired".into(),
        ));
    };
    let body = parse_body(&body)?;
    let pairing = state.browser().request(&body, origin, Utc::now())?;
    Ok((StatusCode::CREATED, Json(pairing)).into_response())
}

/// Waits for the person's answer, for `timeout` seconds at most. Answers
/// 200 with `state`, which is `approved` or `denied`, and for an approved
/// pairing the `token` and the `extension`. A second request finds
/// nothing. Answers 204 while the person has not answered, and 404 once
/// the pairing has expired.
async fn wait(
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
    Query(params): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, PairingError> {
    let secret = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .ok_or(PairingError::WrongSecret)?;
    let longest = PAIRING_SECONDS as u64;
    let timeout = params
        .get("timeout")
        .and_then(|t| t.parse::<u64>().ok())
        .unwrap_or(longest)
        .min(longest);
    let paired = state
        .browser()
        .wait(&id, secret, Duration::from_secs(timeout))
        .await?;
    Ok(match paired {
        Some(Paired::Approved { token, extension }) => {
            Json(json!({ "state": "approved", "token": token, "extension": extension }))
                .into_response()
        }
        Some(Paired::Denied) => Json(json!({ "state": "denied" })).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    })
}

/// Approves a pairing with the `scopes` the person grants, which are among
/// those the extension asked for. Answers 201 with the paired extension.
async fn approve(
    _person: Person,
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let body = parse_body(&body)?;
    let extension = state.browser().approve(&id, &body, Utc::now())?;
    Ok((StatusCode::CREATED, Json(extension)))
}

/// Denies a pairing. Answers 204.
async fn deny(
    _person: Person,
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.browser().deny(&id, Utc::now())?;
    Ok(StatusCode::NO_CONTENT)
}

/// The paired extension whose browser token the request carries, with the
/// scopes the person granted it: how an extension learns that it is still
/// paired, since its reads need no token. Answers 401 for a token that is
/// unknown, revoked, or sent from another extension's origin.
async fn current(State(state): State<Arc<Pinrail>>, headers: HeaderMap) -> Response {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim);
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    let extension = token.and_then(|token| {
        state
            .browser()
            .authorize(token, origin, Utc::now())
            .unwrap_or_else(|error| {
                tracing::warn!("a browser token could not be checked: {error:?}");
                None
            })
    });
    match extension {
        Some(extension) => Json(extension.to_json()).into_response(),
        None => refuse(
            StatusCode::UNAUTHORIZED,
            "browser_token",
            "this browser extension is not paired with Pinrail".into(),
        ),
    }
}

/// The paired extensions, newest first, as `extensions`.
async fn extensions(
    _person: Person,
    State(state): State<Arc<Pinrail>>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({ "extensions": state.browser().extensions()? })))
}

/// Removes a paired extension, which revokes its token, closes its link
/// and ends the sharing of its tabs. Answers 204.
async fn remove(
    _person: Person,
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.browser().remove(&id, Utc::now())?;
    state.browser_link().forget_extension(&id);
    Ok(StatusCode::NO_CONTENT)
}
