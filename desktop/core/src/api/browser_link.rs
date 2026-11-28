//! The browser link of a paired extension, and the tabs it shares with
//! sessions.
//!
//! The extension asks for a ticket with `POST
//! /api/v1/browser/link/tickets`, and opens `GET /api/v1/browser/link` with
//! it, since a browser cannot set `Authorization` on a WebSocket.
//!
//! `GET /api/v1/sessions/{agent}/{id}/browser/tabs` lists the tabs shared
//! with a session, which the path names by Pinrail's id or by the agent's
//! own. The person stops sharing one with `DELETE` on the tab.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::ws::{CloseFrame, Message, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};

use super::ApiState;
use super::error::ApiError;
use super::guard::{self, Paired, Person, refuse};
use crate::Pinrail;
use crate::browser_link::{Frame, LinkError, MAX_FROM_EXTENSION, close};

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/browser/link/tickets", post(ticket))
        .route("/api/v1/browser/link", get(link))
        .route("/api/v1/sessions/{agent}/{id}/browser/tabs", get(tabs))
        .route(
            "/api/v1/sessions/{agent}/{id}/browser/tabs/{tab}",
            delete(stop_sharing),
        )
}

impl IntoResponse for LinkError {
    fn into_response(self) -> Response {
        let (status, kind, message) = match self {
            LinkError::Offline => (
                StatusCode::CONFLICT,
                "browser_offline".to_string(),
                "The browser extension that shares the tab is not connected to Pinrail. \
                 Ask the person to open the browser."
                    .to_string(),
            ),
            LinkError::NoSharedTab => (
                StatusCode::CONFLICT,
                "no_shared_tab".to_string(),
                "No tab is shared with this session. Ask the person to share a tab with it \
                 from the Pinrail side panel in their browser."
                    .to_string(),
            ),
            LinkError::UnknownTab(id) => (
                StatusCode::NOT_FOUND,
                "not_found".to_string(),
                format!(
                    "tab {id} is not shared with this session; pinrail browser tabs lists the tabs that are"
                ),
            ),
            LinkError::Paused => (
                StatusCode::CONFLICT,
                "tab_paused".to_string(),
                "The shared tab moved to another site, and capture is paused. Ask the person \
                 to confirm sharing it in the Pinrail side panel."
                    .to_string(),
            ),
            LinkError::ActionsNotAllowed => (
                StatusCode::FORBIDDEN,
                "actions_not_allowed".to_string(),
                "The person has not allowed actions on this tab.".to_string(),
            ),
            LinkError::RunMismatch(message) => {
                (StatusCode::FORBIDDEN, "run_mismatch".to_string(), message)
            }
            LinkError::Timeout => (
                StatusCode::GATEWAY_TIMEOUT,
                "browser_timeout".to_string(),
                "The browser did not answer in time.".to_string(),
            ),
            LinkError::Refused(kind, message) => {
                let status = match kind.as_str() {
                    "browser_timeout" => StatusCode::GATEWAY_TIMEOUT,
                    "not_found" => StatusCode::NOT_FOUND,
                    "invalid" => StatusCode::UNPROCESSABLE_ENTITY,
                    _ => StatusCode::BAD_GATEWAY,
                };
                (status, kind, message)
            }
            LinkError::Failed(error) => return ApiError(error).into_response(),
        };
        refuse(status, &kind, message)
    }
}

/// A ticket that opens the link once, within 30 seconds, for the paired
/// extension whose browser token the request carries, when the person
/// granted it `browser:link`. Answers 201 with `ticket` and `expires_in`.
async fn ticket(
    State(state): State<Arc<Pinrail>>,
    Paired(extension, _): Paired<guard::BrowserLink>,
) -> Response {
    let (ticket, expires_in) = state
        .browser_link()
        .ticket(&extension.id, &extension.origin);
    (
        StatusCode::CREATED,
        Json(json!({ "ticket": ticket, "expires_in": expires_in })),
    )
        .into_response()
}

/// Upgrades to the link with `ticket`. A socket that may not open it is
/// opened and closed at once with the code that says why.
async fn link(
    State(state): State<Arc<Pinrail>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let ticket = query.get("ticket").map(String::as_str).unwrap_or("");
    let origin = headers
        .get(header::ORIGIN)
        .map(|o| o.to_str().unwrap_or(""));
    let admitted = match state.browser_link().take_ticket(ticket) {
        None => Err((close::BAD_TICKET, "bad ticket")),
        // a browser names the extension's origin, and no other may use its ticket
        Some((_, theirs)) if origin.is_some_and(|origin| origin != theirs) => {
            Err((close::FORBIDDEN_ORIGIN, "forbidden origin"))
        }
        Some((extension, _)) => Ok(extension),
    };
    upgrade
        .max_message_size(MAX_FROM_EXTENSION)
        .on_upgrade(move |socket| async move {
            let (mut to, from) = socket.split();
            let extension = match admitted {
                Ok(extension) => extension,
                Err((code, reason)) => {
                    let reason = reason.into();
                    let _ = to
                        .send(Message::Close(Some(CloseFrame { code, reason })))
                        .await;
                    return;
                }
            };
            let from = from.filter_map(|message| async move {
                match message {
                    Ok(Message::Text(text)) => Some(Frame::Text(text.to_string())),
                    Ok(Message::Binary(bytes)) => Some(Frame::Binary(bytes.to_vec())),
                    Ok(Message::Close(_)) | Err(_) => Some(Frame::Close(1000, "")),
                    Ok(_) => None,
                }
            });
            let to = to.with(|frame: Frame| async move {
                Ok::<_, axum::Error>(match frame {
                    Frame::Text(text) => Message::Text(text.into()),
                    Frame::Binary(bytes) => Message::Binary(bytes.into()),
                    Frame::Close(code, reason) => Message::Close(Some(CloseFrame {
                        code,
                        reason: reason.into(),
                    })),
                })
            });
            state
                .browser_link()
                .serve(&extension, Box::pin(from), Box::pin(to))
                .await;
        })
}

/// The tabs shared with the session, as `tabs`, in the order they were
/// shared: each with its `id`, `url`, `title`, `state` (`shared` or
/// `paused`), whether `actions` are allowed, and whether its extension is
/// `connected`.
async fn tabs(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id)): Path<(String, String)>,
) -> Result<Json<Value>, LinkError> {
    let tabs = match state.browser_link().session(&agent, &id)? {
        Some(session) => state.browser_link().tabs(&agent, &session),
        None => Vec::new(),
    };
    Ok(Json(json!({ "tabs": tabs })))
}

/// Stops sharing a tab with the session, as the person does in the app.
/// Answers 204.
async fn stop_sharing(
    _person: Person,
    State(state): State<Arc<Pinrail>>,
    Path((agent, id, tab)): Path<(String, String, String)>,
) -> Result<StatusCode, LinkError> {
    let session = state
        .browser_link()
        .session(&agent, &id)?
        .ok_or(LinkError::NoSharedTab)?;
    state.browser_link().stop_sharing(&agent, &session, &tab)?;
    Ok(StatusCode::NO_CONTENT)
}
