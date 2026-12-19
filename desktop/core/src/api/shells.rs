//! The person's own terminals, for the app's window alone: listing them,
//! opening one and closing one. A window attaches to one as to any other
//! terminal, with a ticket.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde_json::{Value, json};

use super::ApiState;
use super::guard::Person;
use super::runs::{run_error, size};
use crate::Pinrail;
use crate::runtime::{LOCAL, OpenShell, RunError};

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/shells", get(list).post(open))
        .route("/api/v1/shells/{terminal}", delete(close))
}

/// The shells that run on every connected host, oldest first.
async fn list(State(state): State<Arc<Pinrail>>, _person: Person) -> Json<Value> {
    Json(json!({ "shells": state.runtime().shells().await }))
}

/// Opens a shell: `{host, folder, repo, cols, rows}`, on this computer and
/// in the home folder unless the body says otherwise. Answers 201 with the
/// shell.
async fn open(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Json(body): Json<Value>,
) -> Response {
    let opened = match parse(&body) {
        Ok(open) => state.runtime().open_shell(&open).await,
        Err(error) => Err(error),
    };
    match opened {
        Ok(shell) => (StatusCode::CREATED, Json(shell)).into_response(),
        Err(error) => run_error(error),
    }
}

/// Closes a shell, with the programs in it. Answers 204.
async fn close(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Path(terminal): Path<String>,
) -> Response {
    match state.runtime().close_shell(&terminal).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => run_error(error),
    }
}

fn parse(body: &Value) -> Result<OpenShell, RunError> {
    let text = |key: &str| match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) if !text.is_empty() => Ok(Some(text.clone())),
        Some(_) => Err(RunError::Invalid {
            field: key.to_string(),
            message: "must be text".to_string(),
        }),
    };
    Ok(OpenShell {
        host: text("host")?.unwrap_or_else(|| LOCAL.to_string()),
        folder: text("folder")?,
        repo: text("repo")?,
        cols: size(body, "cols", 120)?,
        rows: size(body, "rows", 12)?,
    })
}
