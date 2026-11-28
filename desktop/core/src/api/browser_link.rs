//! The browser link of a paired extension.
//!
//! The extension asks for a ticket with `POST
//! /api/v1/browser/link/tickets`, and opens `GET /api/v1/browser/link` with
//! it, since a browser cannot set `Authorization` on a WebSocket.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::ws::{CloseFrame, Message, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde_json::json;

use super::ApiState;
use super::guard::{self, Paired};
use crate::Pinrail;
use crate::browser_link::{Frame, MAX_FROM_EXTENSION, close};

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/browser/link/tickets", post(ticket))
        .route("/api/v1/browser/link", get(link))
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
