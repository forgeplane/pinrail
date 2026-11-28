//! `/api/v1/sessions/{agent}/{id}/browser/picks`: the elements the person
//! picked in the browser extension and sent with a message. The extension
//! records each batch, and updates a pick after the person checks it again;
//! the agent reads them, naming its session by its own id.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde_json::{Map, Value};

use super::ApiState;
use super::error::ApiError;
use super::guard::{Authorized, SessionsMessage};
use crate::Pinrail;
use crate::error::Error;

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route(
            "/api/v1/sessions/{agent}/{id}/browser/picks",
            get(list).post(record),
        )
        .route(
            "/api/v1/sessions/{agent}/{id}/browser/picks/{pick}",
            patch(update),
        )
}

/// Records a batch, `{"picks": [...]}`. Answers 201 with the batch.
async fn record(
    _allowed: Authorized<SessionsMessage>,
    State(state): State<Arc<Pinrail>>,
    Path((agent, id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let id = state.picks().session(&agent, &id)?;
    let picks = body["picks"]
        .as_array()
        .filter(|p| !p.is_empty() && p.iter().all(Value::is_object))
        .ok_or_else(|| Error::invalid("/picks", "must be a list of picks"))?;
    let picks = picks
        .iter()
        .filter_map(|p| p.as_object().cloned())
        .collect();
    let at = crate::reviews::iso(chrono::Utc::now());
    Ok((
        StatusCode::CREATED,
        Json(state.picks().record(&agent, &id, picks, &at)),
    ))
}

/// Merges the body's fields into a pick. Answers the pick, or 404.
async fn update(
    _allowed: Authorized<SessionsMessage>,
    State(state): State<Arc<Pinrail>>,
    Path((agent, id, pick)): Path<(String, String, String)>,
    Json(body): Json<Map<String, Value>>,
) -> Result<Json<Value>, ApiError> {
    let id = state.picks().session(&agent, &id)?;
    state
        .picks()
        .update(&agent, &id, &pick, body)
        .map(Json)
        .ok_or_else(|| Error::NotFound(format!("pick {pick}")).into())
}

/// The last batch, or with `all=true` every pick the session keeps.
async fn list(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id)): Path<(String, String)>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let id = state.picks().session(&agent, &id)?;
    let all = query.get("all").is_some_and(|v| v == "true");
    Ok(Json(state.picks().list(&agent, &id, all)))
}
