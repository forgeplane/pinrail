//! The agents Pinrail starts: start one in a folder, list them, read one
//! with the sessions it has been in, and stop one. Starting and stopping
//! are the person's. A host can be read too, for diagnosis.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};

use super::ApiState;
use super::error::ApiError;
use super::guard::{Authorized, Person, SessionsRead, refuse};
use crate::Pinrail;
use crate::browser_link::{ToldTab, browser_name};
use crate::db::{Claim, ItemChange, RunFilters, RunRow};
use crate::error::Error;
use crate::items::{Actor, ItemRef};
use crate::runtime::{LOCAL, Resume, RunError, StagedFiles, Start};

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/runs", post(start).get(list))
        .route("/api/v1/sessions/{agent}/{id}/delegated", get(delegated))
        .route("/api/v1/agents/startable", get(startable))
        .route("/api/v1/agents/usage", get(usage))
        .route("/api/v1/folders/recent", get(recent_folders))
        .route("/api/v1/runs/{run}", get(show))
        .route("/api/v1/runs/{run}/output", get(output))
        .route("/api/v1/runs/{run}/screen", get(screen))
        .route("/api/v1/runs/{run}/stop", post(stop))
        .route(
            "/api/v1/sessions/{agent}/{id}/handles/{handle}",
            get(by_handle),
        )
        .route("/api/v1/sessions/{agent}/{id}/resume", post(resume))
        .route(
            "/api/v1/runtime/restarted",
            get(restarted).delete(dismiss_restart),
        )
}

/// Starts `agent` in `folder`, with an optional first `task`, extra `args`
/// and the terminal's `cols` and `rows`. `host` is `local` for this
/// computer, or a server's id. A `local_id` makes the call idempotent for 10 minutes. Answers
/// 201 with the run and its session, by Pinrail's id, whose
/// `agent_session` is null until an agent that names its session itself
/// reports it. A work `item`, by its key, is claimed for the new session,
/// which takes the claim over from another; an unknown item answers 404
/// and starts nothing.
async fn start(
    State(state): State<Arc<Pinrail>>,
    _allowed: super::guard::Authorized<super::guard::RunsControl>,
    headers: axum::http::HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut request = match parse_start(&body) {
        Ok(request) => request,
        Err(error) => return run_error(error),
    };
    request.agent_args = state.settings().agent_args(&request.agent);
    // the CLI names itself, with the person token of /runtime/cli_control
    if headers
        .get(super::reviews::CLIENT_HEADER)
        .is_some_and(|v| v == "cli")
    {
        request.created_by = "cli".to_string();
    }
    let item = match body.get("item") {
        None | Some(Value::Null) => None,
        Some(Value::String(key)) => match ItemRef::parse(key) {
            Ok(item) => Some(item),
            Err(e) => return ApiError::from(Error::invalid("/item", e)).into_response(),
        },
        Some(_) => {
            return ApiError::from(Error::invalid("/item", "is not an item's key")).into_response();
        }
    };
    // an item that is not there starts nothing
    if let Some(item) = &item {
        match state.items().get(item, None) {
            Ok(found) => request.item = Some(found.key.to_string()),
            Err(error) => return ApiError::from(error).into_response(),
        }
    }
    match state.reviews().acting_session(&body, "parent") {
        Ok(parent) => request.parent = parent,
        Err(error) => return ApiError::from(error).into_response(),
    }
    let handle = match body.get("handle") {
        None | Some(Value::Null) => None,
        Some(Value::String(handle)) => match check_handle(handle) {
            Ok(()) => Some(handle.clone()),
            Err(why) => return ApiError::from(Error::invalid("/handle", why)).into_response(),
        },
        Some(_) => {
            return ApiError::from(Error::invalid("/handle", "must be a string")).into_response();
        }
    };
    let private = match body.get("handle_private") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(private)) => *private,
        Some(_) => {
            return ApiError::from(Error::invalid("/handle_private", "must be true or false"))
                .into_response();
        }
    };
    if let Some(handle) = &handle {
        let Some(parent) = &request.parent else {
            return ApiError::from(Error::invalid(
                "/handle",
                "needs the session that starts the agent, as parent",
            ))
            .into_response();
        };
        match state.runtime().running_child_with_handle(parent, handle) {
            Ok(None) => {}
            Ok(Some(_)) => {
                return ApiError::from(Error::Conflict(format!(
                    "a running session of this session already has the handle {handle}"
                )))
                .into_response();
            }
            Err(error) => return ApiError::from(error).into_response(),
        }
    }
    let local_id = body.get("local_id").and_then(Value::as_str);
    match state.runtime().start_once(local_id, &request).await {
        Ok(run) => {
            let typed = type_first_task(&state, &request, &run);
            if let (Some(tab), Some((agent, session))) = (&request.browser_tab, &run.session) {
                match typed {
                    // delivery names the tab before the typed task, as
                    // type_first_task arranged
                    Some(_) => {}
                    // the task in the agent's command named it
                    None if matches!(state.runtime().noted_task(&request), Ok(Some(_))) => state
                        .browser_link()
                        .commit_told(agent, session, crate::browser_link::introduce(tab).1),
                    None => {}
                }
            }
            let mut answer = started(&run);
            if let (Some(handle), Some(parent), Some(session)) =
                (&handle, &request.parent, &run.session)
            {
                if let Err(error) = state.runtime().set_handle(session, parent, handle, private) {
                    return ApiError::from(error).into_response();
                }
                answer["handle"] = Value::from(handle.as_str());
            }
            if let (Some(item), Some((agent, session))) = (&item, &run.session)
                && let Err(refused) = claim_for(&state, item, agent, session)
            {
                answer["claim_refused"] = Value::from(refused);
            }
            (StatusCode::CREATED, Json(answer)).into_response()
        }
        Err(error) => run_error(error),
    }
}

/// Why `handle` cannot be a handle: lowercase letters, digits, `-` and
/// `_`, starting with a letter or a digit, at most 64 characters, not
/// `parent`, and not starting as a run's or a session's id does.
fn check_handle(handle: &str) -> Result<(), &'static str> {
    let allowed = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_';
    if handle.is_empty() || handle.len() > 64 {
        return Err("must have 1 to 64 characters");
    }
    if !handle.chars().all(allowed) || !handle.starts_with(|c: char| c.is_ascii_alphanumeric()) {
        return Err(
            "must be lowercase letters, digits, - and _, starting with a letter or a digit",
        );
    }
    if handle == crate::db::PARENT {
        return Err("cannot be parent, which names the session that started this one");
    }
    if handle.starts_with("run_") || handle.starts_with("ses_") {
        return Err("cannot start with run_ or ses_, which start ids");
    }
    Ok(())
}

/// The session that `handle` names for the session `agent`/`id`, with its
/// latest run and its `relation`: `child`, one it started; `parent`, the
/// one that started it, by the handle `parent`; or `sibling`, one that the
/// same session started. 404 when the handle names none.
async fn by_handle(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id, handle)): Path<(String, String, String)>,
) -> Result<Json<Value>, ApiError> {
    let Some(by) = state.reviews().known_session(&format!("{agent}/{id}"))? else {
        return Err(Error::NotFound(format!("session {id} of {agent}")).into());
    };
    match state.runtime().session_by_handle(&by, &handle)? {
        Some(found) => Ok(Json(found)),
        None => Err(Error::NotFound(format!("a session with the handle {handle}")).into()),
    }
}

/// Sends the first task as the person's first message to the run's
/// session, for an agent that takes no task in its command. It is typed
/// once the agent is idle. A start repeated with its `local_id` sends it
/// once. Answers the message it sent.
fn type_first_task(
    state: &Arc<Pinrail>,
    request: &crate::runtime::Start,
    run: &RunRow,
) -> Option<i64> {
    let agent = pinrail_runtime::adapter(&request.agent)?;
    // the task the run was started with, which carries the paths of the
    // files attached to it
    let launched = match state.runtime().run_launch(&run.id) {
        Ok(Some((task, _))) => task,
        _ => request.task.clone(),
    };
    let request = &crate::runtime::Start {
        task: launched,
        ..request.clone()
    };
    // decided on the task with Pinrail's note, as the start was; what is
    // typed is the person's task, which delivery puts the note before
    let noted = state.runtime().noted_task(request).ok()?;
    let typed = pinrail_runtime::start_plan(
        agent,
        &pinrail_runtime::StartRequest {
            task: noted.as_deref(),
            extra_args: &request.args,
            session_id: "",
        },
    )
    .is_some_and(|plan| plan.type_task.is_some());
    let task = request.task.as_deref().filter(|t| !t.trim().is_empty());
    let (true, Some(task), Some((agent, session))) = (typed, task, &run.session) else {
        return None;
    };
    let local_id = format!("{}{}", crate::db::FIRST_TASK, run.id);
    match state.reviews().send_message(
        agent,
        session,
        task,
        request.parent.as_ref(),
        Some(&local_id),
        "type",
        None,
    ) {
        Ok(message) => {
            // delivery names the tab before the typed task, so it must know
            // the tab before it can start
            if let Some(tab) = &request.browser_tab {
                state
                    .browser_link()
                    .remember_first_task_tab(message.id, tab.clone());
            }
            super::reviews::deliver_later(state, agent, session);
            Some(message.id)
        }
        Err(error) => {
            tracing::warn!("sending the first task failed: {error:?}");
            None
        }
    }
}

/// Claims `item` for a session a start made, taking the claim over from
/// another. The run has started by then, so a claim the item's rules
/// refuse, such as on an item on hold, is answered beside the run, as
/// `claim_refused` with the reason.
fn claim_for(state: &Pinrail, item: &ItemRef, agent: &str, session: &str) -> Result<(), String> {
    let change = ItemChange {
        claim: Some(Claim::Take { take: true }),
        ..ItemChange::default()
    };
    let actor = Actor::Agent {
        name: agent.to_string(),
        session: Some(session.to_string()),
    };
    state
        .items()
        .edit(item, None, &change, &actor)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// Resumes a stopped session in a new terminal of `cols` by `rows`, in
/// the folder it worked in, or in `folder`, which the person chose when
/// that one is gone and which becomes the session's. Answers 201 with the
/// run; 409
/// `already_running`, with the run when it runs in Pinrail, or the
/// `process` that runs it in another terminal and whether it can be
/// resumed `anyway`, which `anyway: true` then does; 422 `folder_missing`
/// or `not_resumable`.
async fn resume(
    State(state): State<Arc<Pinrail>>,
    _allowed: super::guard::Authorized<super::guard::RunsControl>,
    headers: axum::http::HeaderMap,
    Path((agent, id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Response {
    if let Some(host) = body.get("host")
        && !host.is_null()
        && host != LOCAL
    {
        return run_error(RunError::Invalid {
            field: "host".to_string(),
            message: "must be local".to_string(),
        });
    }
    let (cols, rows) = match (size(&body, "cols", 120), size(&body, "rows", 40)) {
        (Ok(cols), Ok(rows)) => (cols, rows),
        (Err(error), _) | (_, Err(error)) => return run_error(error),
    };
    let created_by = if headers
        .get(super::reviews::CLIENT_HEADER)
        .is_some_and(|v| v == "cli")
    {
        "cli"
    } else {
        "app"
    };
    let agent_args = state.settings().agent_args(&agent);
    let request = Resume {
        agent,
        session: id,
        cols,
        rows,
        created_by: created_by.to_string(),
        anyway: body.get("anyway").and_then(Value::as_bool) == Some(true),
        folder: body
            .get("folder")
            .and_then(Value::as_str)
            .map(str::to_string),
        agent_args,
    };
    match state.runtime().resume(&request).await {
        Ok(run) => (StatusCode::CREATED, Json(started(&run))).into_response(),
        Err(error) => run_error(error),
    }
}

/// The runs a restart of the computer ended, latest first, with the title
/// of each one's session, unless the person resumed or dismissed them or
/// turned `/runtime/after_restart` off.
async fn restarted(State(state): State<Arc<Pinrail>>) -> Response {
    if state.settings().value("/runtime/after_restart") == "off" {
        return Json(json!({"runs": []})).into_response();
    }
    let runs = match state.runtime().restarted() {
        Ok(runs) => runs,
        Err(error) => return run_error(error),
    };
    let runs: Vec<Value> = runs
        .into_iter()
        .map(|(run, title)| {
            let mut value = run.to_json();
            value["title"] = json!(title);
            value
        })
        .collect();
    Json(json!({ "runs": runs })).into_response()
}

/// Hides the runs a restart ended until the next restart. The person's.
async fn dismiss_restart(State(state): State<Arc<Pinrail>>, _person: Person) -> Response {
    match state.runtime().dismiss_restart() {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => run_error(error),
    }
}

/// A terminal's size in `body[key]`: 2 to 1000, or `default` when absent.
pub(super) fn size(body: &Value, key: &str, default: u16) -> Result<u16, RunError> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(value) => value
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .filter(|n| (2..=1000).contains(n))
            .ok_or_else(|| RunError::Invalid {
                field: key.to_string(),
                message: "must be a number from 2 to 1000".to_string(),
            }),
    }
}

fn parse_start(body: &Value) -> Result<Start, RunError> {
    let invalid = |field: &str, message: &str| RunError::Invalid {
        field: field.to_string(),
        message: message.to_string(),
    };
    let text = |key: &str| body.get(key).and_then(Value::as_str);
    let host = match body.get("host") {
        None | Some(Value::Null) => LOCAL.to_string(),
        Some(Value::String(host)) => host.clone(),
        Some(_) => return Err(invalid("host", "must be a host's id")),
    };
    if body.get("worktree").is_some_and(|w| !w.is_null()) {
        return Err(invalid("worktree", "is not supported yet"));
    }
    let args = match body.get("args") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|a| a.as_str().map(str::to_string))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| invalid("args", "must be a list of strings"))?,
        Some(_) => return Err(invalid("args", "must be a list of strings")),
    };
    let chat = match body.get("chat") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(chat)) => *chat,
        Some(_) => return Err(invalid("chat", "must be true or false")),
    };
    Ok(Start {
        host,
        agent: text("agent")
            .ok_or_else(|| invalid("agent", "is required"))?
            .to_string(),
        folder: match text("folder") {
            Some(folder) => folder.to_string(),
            None if chat => String::new(),
            None => return Err(invalid("folder", "is required")),
        },
        chat,
        task: text("task").map(str::to_string),
        item: None,
        args,
        agent_args: Vec::new(),
        cols: size(body, "cols", 120)?,
        rows: size(body, "rows", 40)?,
        created_by: "app".to_string(),
        parent: None,
        files: staged_files(body.get("files"))?,
        browser_tab: browser_tab(body.get("browser_tab"))?,
    })
}

/// The tab shared with the session as it starts, as
/// `{"tab": <id>, "url": <url>, "title": <title>, "browser": <name>}`, read
/// only and with the light capture, as a new share is.
fn browser_tab(tab: Option<&Value>) -> Result<Option<ToldTab>, RunError> {
    let Some(tab) = tab.filter(|t| !t.is_null()) else {
        return Ok(None);
    };
    let invalid = || RunError::Invalid {
        field: "browser_tab".to_string(),
        message: "must be {\"tab\": <id>, \"url\": <url>, \"title\": <title>}".to_string(),
    };
    Ok(Some(ToldTab {
        tab: tab["tab"].as_i64().ok_or_else(invalid)?,
        url: tab["url"].as_str().ok_or_else(invalid)?.to_string(),
        title: tab["title"].as_str().unwrap_or_default().to_string(),
        paused: false,
        actions: false,
        full: false,
        recording: false,
        browser: browser_name(&tab["browser"]),
    }))
}

/// The files attached to the first task before the start:
/// `{"draft": <id>, "names": [<name>…]}`, as the staged files' route
/// saved them.
fn staged_files(files: Option<&Value>) -> Result<Option<StagedFiles>, RunError> {
    let files = match files {
        None | Some(Value::Null) => return Ok(None),
        Some(files) => files,
    };
    let invalid = || RunError::Invalid {
        field: "files".to_string(),
        message: "must be {draft, names}, the draft's id and its files' names".to_string(),
    };
    let draft = files
        .get("draft")
        .and_then(Value::as_str)
        .ok_or_else(invalid)?;
    let names = files
        .get("names")
        .and_then(Value::as_array)
        .ok_or_else(invalid)?
        .iter()
        .map(|n| n.as_str().map(str::to_string))
        .collect::<Option<Vec<_>>>()
        .ok_or_else(invalid)?;
    Ok(Some(StagedFiles {
        draft: draft.to_string(),
        names,
    }))
}

fn started(run: &RunRow) -> Value {
    json!({
        "run": run.to_json(),
        "session": run.session_json(),
    })
}

/// The runs, latest first: `state` is `live` or `ended`, `session` is
/// Pinrail's id of a session, or `<agent>/<id>`, and names the runs that
/// have been in it, `parent` names the session that started them, by
/// Pinrail's id or as `<agent>/<id>` with the agent's own id, and `host`
/// names a host.
///
/// `children_of`, named as `parent` is, lists the sessions that session
/// started instead, each with its latest run, or with `all=true` every one.
/// Each run then has its whole `session` and the `handle` its parent gave
/// it.
async fn list(
    State(state): State<Arc<Pinrail>>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let live = match query.get("state").map(String::as_str) {
        None | Some("") => None,
        Some("live") => Some(true),
        Some("ended") => Some(false),
        Some(_) => return Err(Error::invalid("state", "must be live or ended").into()),
    };
    let session = query
        .get("session")
        .filter(|s| !s.is_empty())
        .map(|session| {
            session
                .split_once('/')
                .map(|(agent, id)| (agent.to_string(), id.to_string()))
                // Pinrail's id names one session whatever its agent
                .unwrap_or_else(|| (String::new(), session.clone()))
        });
    let parent = match query.get("parent").filter(|p| !p.is_empty()) {
        None => None,
        // a session Pinrail does not know started no run
        Some(parent) => match state.reviews().known_session(parent)? {
            Some(found) => Some(found),
            None => return Ok(Json(json!({"runs": []}))),
        },
    };
    let filters = RunFilters {
        live,
        session,
        parent,
        host: query.get("host").filter(|h| !h.is_empty()).cloned(),
    };
    // the session whose children's runs are listed
    let of = match query.get("children_of").filter(|p| !p.is_empty()) {
        None => None,
        Some(of) => match state.reviews().known_session(of)? {
            Some(found) => Some(found),
            None => return Ok(Json(json!({"runs": []}))),
        },
    };
    let all = query.get("all").is_some_and(|all| all == "true");
    let runs = match &of {
        None => state.runtime().runs(&filters)?,
        Some(of) => state.runtime().children_runs(of, &filters, all)?,
    };
    let hosts = state
        .runtime()
        .hosts()
        .host_names()
        .map_err(Error::Database)?;
    let mut listed = Vec::with_capacity(runs.len());
    for run in &runs {
        let mut json = run.to_json();
        json["host_name"] = json!(hosts.get(&run.host));
        // the sessions that started and stopped the run, with the names
        // they are shown by
        if let Some((agent, id)) = &run.parent {
            json["parent"]["name"] = json!(state.reviews().session_label(agent, id)?);
        }
        if let Some((agent, id)) = &run.stopped_by {
            json["stopped_by"]["name"] = json!(state.reviews().session_label(agent, id)?);
        }
        // where the session stands, and what its parent calls it
        if let (Some(of), Some((agent, id))) = (&of, &run.session) {
            let session = state.reviews().session_row(agent, id)?;
            json["session"] = super::reviews::session_json(&session);
            json["handle"] = json!(state.reviews().handle_of(of, id)?);
        }
        listed.push(json);
    }
    Ok(Json(json!({ "runs": listed })))
}

/// What the session's agent did with other sessions: `runs`, those it
/// started, latest first, each with its session's name and first `task`,
/// and `sent`, the
/// messages it sent, oldest first, each with the session it went to.
async fn delegated(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let reviews = state.reviews();
    let Some((agent, id)) = reviews.known_session(&format!("{agent}/{id}"))? else {
        return Err(Error::NotFound(format!("session {id} of {agent}")).into());
    };
    let filters = RunFilters {
        parent: Some((agent.clone(), id.clone())),
        ..RunFilters::default()
    };
    let mut runs = Vec::new();
    for run in state.runtime().runs(&filters)? {
        let mut json = run.to_json();
        if let Some((agent, id)) = &run.session {
            json["session"]["name"] = json!(reviews.session_label(agent, id)?);
        }
        // the first task it was given
        json["task"] = json!(
            state
                .runtime()
                .run_launch(&run.id)?
                .and_then(|(task, _)| task)
        );
        runs.push(json);
    }
    let mut sent = Vec::new();
    for ((to_agent, to_id), message) in reviews.sent_messages(&agent, &id)? {
        sent.push(json!({
            "to": {"agent": to_agent, "id": to_id, "name": reviews.session_label(&to_agent, &to_id)?},
            "message": message.to_json(),
        }));
    }
    Ok(Json(json!({ "runs": runs, "sent": sent })))
}

/// The agents Pinrail can start, with whether each is installed and its
/// version, for the Start an agent dialog.
/// The answer is the last the host gave, which it is asked again in the
/// background when that is due, or on `refresh=true`.
async fn startable(
    State(state): State<Arc<Pinrail>>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let refresh = query.get("refresh").is_some_and(|v| v == "true");
    // fresh: answer with a check begun now, for a screen that showed the
    // kept list and wants an agent installed since; a failed check leaves
    // the kept list, as for any request
    if query.get("fresh").is_some_and(|v| v == "true") {
        let _ = state
            .runtime()
            .check_startable(Some(chrono::Utc::now()))
            .await;
    }
    match state.runtime().startable(refresh).await {
        Ok((body, due)) => {
            if due {
                crate::runtime::check_startable_later(state.clone(), chrono::Utc::now());
            }
            Json(body).into_response()
        }
        Err(error) => run_error(error),
    }
}

/// How much of their subscriptions' limits the agents on this computer
/// have used: one record for each installed agent that can tell. They are
/// read again when they are 15 minutes old, or with `fresh=true`.
async fn usage(
    State(state): State<Arc<Pinrail>>,
    _person: Person,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let fresh = query.get("fresh").is_some_and(|v| v == "true");
    match state.runtime().usage(fresh).await {
        Ok(body) => Json(body).into_response(),
        Err(error) => run_error(error),
    }
}

/// The folders agents worked in lately, for the New session page: on this
/// computer, or on the server `host`, whose host reads their state. A
/// browser extension needs `runs:control`, as it does to start an agent.
async fn recent_folders(
    State(state): State<Arc<Pinrail>>,
    _allowed: Authorized<super::guard::RunsControl>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let host = query.get("host").map_or(LOCAL, String::as_str);
    if host == LOCAL {
        let folders = state
            .runtime()
            .recent_folders(state.config().agent_history.as_deref())?;
        return Ok(Json(json!({ "folders": folders })));
    }
    let link = super::hosts::server_link(&state, host)?;
    let used = state.runtime().used_folders(host)?;
    let paths: Vec<&str> = used.iter().map(|(folder, _, _)| folder.as_str()).collect();
    let states = link
        .call("machine.folder_states", json!({ "folders": paths }))
        .await
        .map_err(|e| Error::Unavailable(e.to_string()))?;
    // and the folders the server's agents worked in without Pinrail
    let suggested = link
        .call(
            "machine.history",
            json!({ "limit": crate::folders::SUGGESTED }),
        )
        .await
        .ok()
        .and_then(|found| serde_json::from_value(found).ok())
        .unwrap_or_default();
    let folders =
        crate::folders::with_suggested(crate::folders::on_server(used, &states), suggested);
    Ok(Json(json!({ "folders": folders })))
}

/// A run, with every session it has been in, in order.
async fn show(
    State(state): State<Arc<Pinrail>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let (run, sessions) = state
        .runtime()
        .run(&id)?
        .ok_or_else(|| Error::NotFound(format!("run {id}")))?;
    let mut value = run.to_json();
    let hosts = state
        .runtime()
        .hosts()
        .host_names()
        .map_err(Error::Database)?;
    value["host_name"] = json!(hosts.get(&run.host));
    value["sessions"] = sessions.iter().map(|s| s.to_json()).collect();
    // what the person started it with, to start it again
    let (task, args) = state.runtime().run_launch(&id)?.unwrap_or_default();
    value["task"] = json!(task);
    value["args"] = json!(args);
    Ok(Json(value))
}

/// The last `lines` lines (20 by default, at most 500) a run's terminal
/// showed, such as those of an agent that exited as it started. The person
/// reads a terminal, or a paired browser extension that was granted
/// `sessions:read`.
async fn output(
    State(state): State<Arc<Pinrail>>,
    _allowed: Authorized<SessionsRead>,
    Path(id): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let lines = query
        .get("lines")
        .and_then(|n| n.parse::<usize>().ok())
        .unwrap_or(20)
        .min(500);
    match state.runtime().output(&id, lines).await {
        Ok(text) => Json(json!({ "text": text })).into_response(),
        Err(error) => run_error(error),
    }
}

/// A run's screen as a paint any emulator reads, with its columns and
/// rows: for an ended run, the screen it ended with. The person reads a
/// terminal, or a paired browser extension that was granted `sessions:read`.
async fn screen(
    State(state): State<Arc<Pinrail>>,
    _allowed: Authorized<SessionsRead>,
    Path(id): Path<String>,
) -> Response {
    match state.runtime().screen(&id).await {
        Ok(screen) => Json(screen).into_response(),
        Err(error) => run_error(error),
    }
}

/// Stops a run's agent, which has 2 seconds to exit, or none with
/// `force`. `by` names the session whose agent stops it. Answers 202: the run ends when the agent has exited.
async fn stop(
    State(state): State<Arc<Pinrail>>,
    _allowed: super::guard::Authorized<super::guard::RunsControl>,
    Path(id): Path<String>,
    body: axum::body::Bytes,
) -> Response {
    let body = match super::parse_body(&body) {
        Ok(body) => body,
        Err(error) => return ApiError(error).into_response(),
    };
    let force = body.get("force").and_then(Value::as_bool).unwrap_or(false);
    // the session whose agent stops it, as `pinrail stop` names it
    let by = match state.reviews().acting_session(&body, "by") {
        Ok(by) => by,
        Err(error) => return ApiError(error).into_response(),
    };
    match state.runtime().stop_by(&id, force, by.as_ref()).await {
        Ok(()) => StatusCode::ACCEPTED.into_response(),
        Err(error) => run_error(error),
    }
}

/// A run error in the shape every API error has.
pub(super) fn run_error(error: RunError) -> Response {
    let error = match error {
        RunError::Core(error) => return ApiError(error).into_response(),
        error => error,
    };
    let status = match &error {
        RunError::Invalid { field, message } => {
            let mut body = Error::invalid(field.as_str(), message.as_str()).to_json();
            body["message"] = json!(error.to_string());
            return (StatusCode::BAD_REQUEST, Json(body)).into_response();
        }
        RunError::AgentNotFound(_) | RunError::NotFound(_) => StatusCode::NOT_FOUND,
        RunError::AlreadyRunning {
            run,
            process,
            anyway,
        } => {
            let mut body =
                json!({"error": error.code(), "message": error.to_string(), "violations": []});
            body["run"] = run.as_ref().map_or(Value::Null, |r| r.to_json());
            body["process"] = process.map_or(Value::Null, |pid| json!({ "pid": pid }));
            // whether the person can resume it anyway
            body["anyway"] = json!(anyway);
            return (StatusCode::CONFLICT, Json(body)).into_response();
        }
        RunError::Limit(_) | RunError::NotTyped(_) => StatusCode::CONFLICT,
        RunError::FolderMissing(_) | RunError::NotResumable(_) => StatusCode::UNPROCESSABLE_ENTITY,
        RunError::HostOffline => StatusCode::SERVICE_UNAVAILABLE,
        RunError::StartFailed(_) => StatusCode::BAD_GATEWAY,
        RunError::Core(_) => StatusCode::INTERNAL_SERVER_ERROR,
    };
    refuse(status, error.code(), error.to_string())
}
