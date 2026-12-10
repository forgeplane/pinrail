//! `/api/v1/sessions/{agent}/{id}/browser/recordings`: what the person
//! recorded in a tab with the side panel's Record button and sent with a
//! message. The extension records each one; the agent reads it, naming its
//! session by its own id.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::Value;

use super::ApiState;
use super::error::ApiError;
use super::guard::{Authorized, SessionsMessage};
use crate::Pinrail;
use crate::error::Error;

pub fn routes() -> Router<ApiState> {
    Router::new().route(
        "/api/v1/sessions/{agent}/{id}/browser/recordings",
        get(read).post(record),
    )
}

/// Records `{"recording": {...}}` with a list of `steps`. Answers 201 with
/// the recording and its number.
async fn record(
    _allowed: Authorized<SessionsMessage>,
    State(state): State<Arc<Pinrail>>,
    Path((agent, id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let id = state.picks().session(&agent, &id)?;
    let recording = body["recording"]
        .as_object()
        .filter(|r| r.get("steps").is_some_and(Value::is_array))
        .cloned()
        .ok_or_else(|| Error::invalid("/recording", "must be a recording with a list of steps"))?;
    let at = crate::reviews::iso(chrono::Utc::now());
    Ok((
        StatusCode::CREATED,
        Json(state.recordings().record(&agent, &id, recording, &at)),
    ))
}

#[derive(Deserialize)]
struct Which {
    number: Option<u64>,
}

/// The recording `number`, or the last one: 404 when the session has none.
async fn read(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id)): Path<(String, String)>,
    Query(which): Query<Which>,
) -> Result<Json<Value>, ApiError> {
    let id = state.picks().session(&agent, &id)?;
    state
        .recordings()
        .get(&agent, &id, which.number)
        .map(Json)
        .ok_or_else(|| {
            let what = match which.number {
                Some(number) => format!("recording {number}"),
                None => "a recording: the person has sent none to this session".to_string(),
            };
            Error::NotFound(what).into()
        })
}
