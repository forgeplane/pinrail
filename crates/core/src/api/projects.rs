//! `/api/v1/projects`: the person's projects, named sets of repositories
//! the inbox and the sidebar can group by, and the repositories in none.

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use serde_json::Value;

use super::ApiState;
use super::error::ApiError;
use super::parse_body;
use crate::Pinrail;
use crate::error::Error;

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/projects", get(list).post(create))
        .route("/api/v1/projects/{id}", patch(update).delete(delete))
        .route(
            "/api/v1/projects/{id}/image",
            put(set_image).get(image).delete(remove_image),
        )
        .route("/api/v1/repos/{repo}/project", put(set_repo))
        .route(
            "/api/v1/repos/{repo}/merge",
            get(merge_preview).post(merge_repo).delete(release_name),
        )
        .route("/api/v1/repos/{repo}/keep", post(keep_repo))
        .route("/api/v1/workspaces", get(workspaces).post(create_workspace))
        .route("/api/v1/workspaces/order", put(order_workspaces))
        .route(
            "/api/v1/workspaces/{id}",
            patch(update_workspace).delete(delete_workspace),
        )
        .route(
            "/api/v1/projects/{id}/workspace",
            put(set_project_workspace),
        )
        .route("/api/v1/repos/{repo}/workspace", put(set_repo_workspace))
        .route(
            "/api/v1/repos/{repo}",
            axum::routing::delete(delete_repo).patch(set_prefix),
        )
}

/// Every project with its repositories, by name, and the repositories in
/// no project: `projects` and `loose`. Each repository and project carries
/// its `sessions`, what is `waiting` in it and its latest activity,
/// `last_at`, and each repository the names of those `merged` into it.
/// `old_prefixes` has the prefixes of old item keys that still
/// find an item, each with the highest number it has given.
async fn list(State(state): State<Arc<Pinrail>>) -> Result<Json<Value>, ApiError> {
    Ok(Json(state.projects().listing()?))
}

/// Creates a project from `name` and, optionally, a `description`, a
/// `workspace_id` (the default workspace when it is missing) and `repos`,
/// moving any repository that is in another project or workspace: 201 with
/// the project.
async fn create(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let body = parse_body(&body)?;
    let name = text(&body, "name")?;
    let repos = match body.get("repos") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(repos)) => repos
            .iter()
            .enumerate()
            .map(|(i, r)| {
                r.as_str()
                    .map(str::to_string)
                    .ok_or_else(|| Error::invalid(format!("/repos/{i}"), "is not a string"))
            })
            .collect::<Result<_, _>>()?,
        Some(_) => return Err(Error::invalid("/repos", "is not a list").into()),
    };
    let details = crate::db::Details {
        description: optional_text(&body, "description")?,
        color: optional_text(&body, "color")?,
        emoji: optional_text(&body, "emoji")?,
    };
    let workspace = optional_text(&body, "workspace_id")?;
    let project = state
        .projects()
        .create(&name, &details, workspace.as_deref(), &repos)?;
    Ok((StatusCode::CREATED, Json(project)))
}

/// Changes a project's `name`, `description`, `color` or `emoji`, any of
/// them; an empty or `null` description, colour or emoji removes it: the
/// project, or 404.
async fn update(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let body = parse_body(&body)?;
    // given as a string, removed as null, left as it is when missing
    let removable = |key: &str| -> Result<Option<Option<String>>, Error> {
        match body.get(key) {
            None => Ok(None),
            Some(Value::Null) => Ok(Some(None)),
            Some(_) => Ok(Some(optional_text(&body, key)?)),
        }
    };
    let change = crate::db::Change {
        name: match body.get("name") {
            None => None,
            Some(_) => Some(text(&body, "name")?),
        },
        description: removable("description")?,
        color: removable("color")?,
        emoji: removable("emoji")?,
    };
    if change == crate::db::Change::default() {
        return Err(Error::invalid("", "give a name, a description, a color or an emoji").into());
    }
    Ok(Json(state.projects().update(&id, &change)?))
}

/// Deletes a project, leaving its repositories in none: 204, or 404.
async fn delete(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.projects().delete(&id)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Puts the repository, URL-encoded in the path, in the project
/// `project_id`, taking it out of the one it was in; `null` puts it in
/// none: 204, or 404 for an unknown project.
async fn set_repo(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(repo): Path<String>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    let body = parse_body(&body)?;
    let project = match body.get("project_id") {
        None => return Err(Error::invalid("/project_id", "is required").into()),
        Some(Value::Null) => None,
        Some(Value::String(id)) => Some(id.as_str()),
        Some(_) => return Err(Error::invalid("/project_id", "is not a string or null").into()),
    };
    state.projects().set_repo(&repo, project)?;
    Ok(StatusCode::NO_CONTENT)
}

/// An optional string field of the body: `None` when it is missing or `null`.
fn optional_text(body: &Value, key: &str) -> Result<Option<String>, Error> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(Error::invalid(format!("/{key}"), "is not a string")),
    }
}

/// Sets the PNG the project's avatar shows, sent as the body: the project,
/// 404, or 422 for a body that is not a PNG or is over 512 KB.
async fn set_image(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(state.projects().set_image(&id, &body)?))
}

/// Removes the project's PNG: the project, or 404.
async fn remove_image(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(state.projects().remove_image(&id)?))
}

/// The project's PNG, as an image and nothing else; 404 when it has none.
/// The app asks for it with the image's hash in the address, so a new
/// image is a new address and the old one can be kept.
async fn image(
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let Some(path) = state.projects().image_path(&id)? else {
        return Ok(super::guard::refuse(
            StatusCode::NOT_FOUND,
            "not_found",
            format!("project {id} has no image"),
        ));
    };
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|e| Error::Internal(format!("project {id}'s image: {e}")))?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                header::CONTENT_SECURITY_POLICY,
                "sandbox; default-src 'none'",
            ),
            (
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable",
            ),
        ],
        bytes,
    )
        .into_response())
}

/// Deletes a repository from the app, URL-encoded in the path: what waits
/// from it is discarded, and the agents waiting are told to stop; then
/// every round of its reviews and its sessions are deleted, and it leaves
/// its project. Answers how many `reviews` and `sessions` went, and how
/// many were `discarded`.
async fn delete_repo(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(repo): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let source = super::reviews::source(&headers, &Value::Null);
    // the agents Pinrail runs in its sessions stop first, as when a
    // session is deleted, or they would run on with no session to show
    if let Err(error) = state.runtime().stop_repo(repo.trim()).await {
        tracing::warn!("stopping the runs of {repo} failed: {error}");
    }
    Ok(Json(state.reviews().delete_repo(&repo, &source)?))
}

/// A required string field of the body.
fn text(body: &Value, key: &str) -> Result<String, Error> {
    match body.get(key) {
        Some(Value::String(s)) => Ok(s.clone()),
        None | Some(Value::Null) => Err(Error::invalid(format!("/{key}"), "is required")),
        Some(_) => Err(Error::invalid(format!("/{key}"), "is not a string")),
    }
}

#[derive(serde::Deserialize)]
struct MergeInto {
    into: String,
}

/// What merging the repository into the one the query's `into` names moves:
/// its `items`, `reviews` and `sessions`, the `prefix` of its items' keys,
/// and the `new_prefix` they get, `null` when the keys stay the same.
async fn merge_preview(
    State(state): State<Arc<Pinrail>>,
    Path(repo): Path<String>,
    Query(query): Query<MergeInto>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(state.projects().merge_preview(&repo, &query.into)?))
}

/// Moves everything in the repository to the one the body's `into` names,
/// and answers what moved, as the preview does.
async fn merge_repo(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(repo): Path<String>,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let into = text(&parse_body(&body)?, "into")?;
    Ok(Json(state.projects().merge(&repo, &into)?))
}

/// Gives a merged repository's name back to it: what was merged stays, and
/// what names it from now on is its own again. Answers 204, or 404 when the
/// repository was not merged.
async fn release_name(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(repo): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.projects().release_name(&repo)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Keeps a renamed repository apart from its new name: the listing no longer
/// has it in `renamed`. Answers 204.
async fn keep_repo(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(repo): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.projects().keep_separate(&repo)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Sets the repository's work item key `prefix`, two to five capital
/// letters that no other repository has or had: its items' old keys still
/// find them. Answers 204.
async fn set_prefix(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(repo): Path<String>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    let body = parse_body(&body)?;
    let prefix = text(&body, "prefix")?;
    state.items().set_prefix(&repo, &prefix)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Every workspace, in the person's order: `workspaces`, each with its
/// `id`, `name`, `color`, `emoji`, whether it is the `default`, its
/// `notify`, and how many `projects` and `repos` it holds.
async fn workspaces(State(state): State<Arc<Pinrail>>) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        serde_json::json!({ "workspaces": state.projects().workspaces()? }),
    ))
}

/// Creates a workspace from `name` and, optionally, a `color` and an
/// `emoji`, after the others: 201 with the workspace.
async fn create_workspace(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let body = parse_body(&body)?;
    let workspace = state.projects().create_workspace(
        &text(&body, "name")?,
        &optional_text(&body, "color")?,
        &optional_text(&body, "emoji")?,
    )?;
    Ok((StatusCode::CREATED, Json(workspace)))
}

/// Changes a workspace's `name`, `color`, `emoji` or `notify` (`all` or
/// `none`), and makes it the default with `"default": true`: the
/// workspace, or 404. An empty or `null` colour or emoji removes it.
async fn update_workspace(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let body = parse_body(&body)?;
    let removable = |key: &str| -> Result<Option<Option<String>>, Error> {
        match body.get(key) {
            None => Ok(None),
            Some(Value::Null) => Ok(Some(None)),
            Some(_) => Ok(Some(optional_text(&body, key)?)),
        }
    };
    let change = crate::db::WorkspaceChange {
        name: match body.get("name") {
            None => None,
            Some(_) => Some(text(&body, "name")?),
        },
        color: removable("color")?,
        emoji: removable("emoji")?,
        notify: optional_text(&body, "notify")?,
        default: match body.get("default") {
            None | Some(Value::Bool(false)) => false,
            Some(Value::Bool(true)) => true,
            Some(_) => return Err(Error::invalid("/default", "is not true or false").into()),
        },
    };
    if change == crate::db::WorkspaceChange::default() {
        return Err(Error::invalid("", "give a name, a color, an emoji, notify or default").into());
    }
    Ok(Json(state.projects().update_workspace(&id, &change)?))
}

/// Puts the workspaces in the order of `ids`, which names each of them
/// once: 204.
async fn order_workspaces(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    let body = parse_body(&body)?;
    let ids = match body.get("ids") {
        Some(Value::Array(ids)) => ids
            .iter()
            .enumerate()
            .map(|(i, id)| {
                id.as_str()
                    .map(str::to_string)
                    .ok_or_else(|| Error::invalid(format!("/ids/{i}"), "is not a string"))
            })
            .collect::<Result<Vec<_>, _>>()?,
        _ => return Err(Error::invalid("/ids", "is not a list").into()),
    };
    state.projects().order_workspaces(&ids)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Deletes a workspace after moving its projects and repositories to the
/// workspace `move_to`, a query parameter: 204, 404, or 422 for the last
/// workspace or a `move_to` that is missing or the same workspace.
async fn delete_workspace(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<StatusCode, ApiError> {
    let move_to = params
        .get("move_to")
        .map(String::as_str)
        .unwrap_or_default();
    if move_to.is_empty() && state.projects().workspaces()?.len() > 1 {
        return Err(Error::invalid("/move_to", "is required").into());
    }
    state.projects().delete_workspace(&id, move_to)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Moves a project and its repositories to the workspace `workspace_id`:
/// 204, or 404.
async fn set_project_workspace(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    let body = parse_body(&body)?;
    state
        .projects()
        .set_project_workspace(&id, &text(&body, "workspace_id")?)?;
    Ok(StatusCode::NO_CONTENT)
}

/// Moves the repository, URL-encoded in the path, to the workspace
/// `workspace_id`, out of its project if the project is in another
/// workspace: 204, or 404.
async fn set_repo_workspace(
    _person: super::guard::Person,
    State(state): State<Arc<Pinrail>>,
    Path(repo): Path<String>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    let body = parse_body(&body)?;
    state
        .projects()
        .set_repo_workspace(&repo, &text(&body, "workspace_id")?)?;
    Ok(StatusCode::NO_CONTENT)
}
