//! `/api/v1/sessions/{agent}/{id}/files/{name}`: a file the person attaches to a
//! session's prompt, such as a pasted screenshot, saved where the agent can
//! open it by its path. The person saves one, or a paired browser extension
//! that was granted `sessions:files`.
//!
//! `/api/v1/staged-files/{draft}/{name}`: a file the person attaches in the
//! new session box, before the session exists. The start takes it.

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::put;
use futures_util::StreamExt;
use serde_json::json;
use tokio_util::io::ReaderStream;

use super::ApiState;
use super::error::ApiError;
use super::guard::{Authorized, Person, SessionsFiles, megabytes, refuse};
use crate::Pinrail;
use crate::error::Error;
use crate::session_files::{MAX_BYTES, Saving};

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route(
            "/api/v1/sessions/{agent}/{id}/files/{name}",
            put(save).get(read),
        )
        .route("/api/v1/staged-files/{draft}/{name}", put(stage))
}

/// Saves the body, sent as `application/octet-stream`, under `name`, or
/// that name with a number when it is taken. 201 with
/// `{path, name}`: the file's absolute path and the name it was saved
/// under; 404 when the session is unknown, 413 past the cap. For a session
/// on a server the file is uploaded to the session's folder there too, and
/// `path` is its path on the server; 502 when the server is not connected.
async fn save(
    _allowed: Authorized<SessionsFiles>,
    State(state): State<Arc<Pinrail>>,
    Path((agent, id, name)): Path<(String, String, String)>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiError> {
    let path = match receive(&headers, body, || {
        state.session_files().begin(&agent, &id, &name)
    })
    .await?
    {
        Ok(path) => path,
        Err(refused) => return Ok(refused),
    };
    let saved = saved_name(&path);
    let host = state
        .runtime()
        .session_host(&agent, &id)
        .map_err(|e| Error::Unavailable(e.to_string()))?;
    let path = if host == crate::runtime::LOCAL {
        path.to_string_lossy().into_owned()
    } else {
        let link = state
            .runtime()
            .link(&host)
            .ok_or_else(|| Error::Unavailable("The server is not connected.".into()))?;
        crate::uploads::upload(&link, &agent, &id, &saved, &path)
            .await
            .map_err(Error::Unavailable)?
    };
    Ok(created(&path, &saved))
}

/// The name a saved file took.
fn saved_name(path: &std::path::Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// 201 with the file's `path` and the `name` it was saved under.
fn created(path: &str, name: &str) -> Response {
    (
        StatusCode::CREATED,
        axum::Json(json!({ "path": path, "name": name })),
    )
        .into_response()
}

/// Saves the body as [`save`] does, among the files of `draft`, a new
/// session not started yet. 201 with `{path, name}`; a start names the
/// file by that name.
async fn stage(
    _person: Person,
    State(state): State<Arc<Pinrail>>,
    Path((draft, name)): Path<(String, String)>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiError> {
    match receive(&headers, body, || {
        state.session_files().stage(&draft, &name)
    })
    .await?
    {
        Ok(path) => Ok(created(&path.to_string_lossy(), &saved_name(&path))),
        Err(refused) => Ok(refused),
    }
}

/// Writes the body to the file `begin` creates and answers its path, or the
/// refusal of a body that is not `application/octet-stream` or is past the
/// cap.
async fn receive(
    headers: &HeaderMap,
    body: Body,
    begin: impl FnOnce() -> Result<Saving, Error>,
) -> Result<Result<std::path::PathBuf, Response>, ApiError> {
    let octets = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/octet-stream"));
    if !octets {
        return Ok(Err(refuse(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            "a file must be sent as Content-Type: application/octet-stream".into(),
        )));
    }
    let too_large = || {
        refuse(
            StatusCode::PAYLOAD_TOO_LARGE,
            "too_large",
            format!("a file may be {} at most", megabytes(MAX_BYTES as usize)),
        )
    };
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|n| n > MAX_BYTES) {
        return Ok(Err(too_large()));
    }
    let mut saving = begin()?;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| Error::invalid("", format!("the upload broke off: {e}")))?;
        if !saving.write(&chunk)? {
            return Ok(Err(too_large()));
        }
    }
    Ok(Ok(saving.finish()?))
}

/// A saved file, for the thread to show: never rendered in this origin,
/// as a note's files are not. 404 for any name but a saved file's.
async fn read(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id, name)): Path<(String, String, String)>,
) -> Result<Response, ApiError> {
    let Some(path) = state.session_files().file(&agent, &id, &name)? else {
        return Ok(refuse(
            StatusCode::NOT_FOUND,
            "not_found",
            format!("session {id} of {agent} has no file \"{name}\""),
        ));
    };
    let file = tokio::fs::File::open(&path).await.map_err(Error::from)?;
    let size = file.metadata().await.map_err(Error::from)?.len();
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (header::CONTENT_LENGTH, size.to_string()),
            (
                header::CONTENT_SECURITY_POLICY,
                "sandbox; default-src 'none'".to_string(),
            ),
            (
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable".to_string(),
            ),
        ],
        Body::from_stream(ReaderStream::new(file)),
    )
        .into_response())
}
