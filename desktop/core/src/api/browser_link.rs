//! The browser link, and what an agent reads of the tabs shared with its
//! session.
//!
//! A paired extension asks for a ticket with `POST
//! /api/v1/browser/link/tickets`, and opens `GET /api/v1/browser/link` with
//! it, since a browser cannot set `Authorization` on a WebSocket.
//!
//! The routes under `/api/v1/sessions/{agent}/{id}/browser` are the
//! agent's. They take no token, as the other routes an agent uses, and
//! name the session by the agent's own id. A request with `Authorization:
//! Run <token>`, which the CLI sends from a run that Pinrail hosts, is
//! refused with 403 `run_mismatch` for another session than the run's.
//! They answer 409 `no_shared_tab` when no tab is shared with the session,
//! 409 `browser_offline` when the extension that shares the tab is not
//! connected, 409 `tab_paused` when the tab moved to another site, 403
//! `actions_not_allowed` for a command that changes the page, and 504
//! `browser_timeout` when the extension does not answer in time.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::ws::{CloseFrame, Message, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};

use super::ApiState;
use super::error::ApiError;
use super::guard::{self, Paired, Person, refuse};
use super::parse_body;
use crate::Pinrail;
use crate::browser_link::{
    AGENT_TABS, ConsoleQuery, Frame, LinkError, MAX_FROM_EXTENSION, MAX_LIMIT, NetworkQuery, close,
};
use crate::error::Error;
use pinrail_format::attachments::MAX_PAGE_FILES_BYTES;

/// How long the core waits for a reload that waits for the page. A command's
/// answer waits as long as the configuration says.
const RELOAD_WITHIN: Duration = Duration::from_secs(30);
/// The longest a read waits for a console message, in seconds.
const LONGEST_WAIT: u64 = 15;
/// The commands an extension runs on a tab.
/// The most of a command's title kept for the person's list.
const TITLE_CHARS: usize = 120;

const COMMANDS: [&str; 25] = [
    "open",
    "close",
    "capture",
    "dom",
    "styles",
    "a11y",
    "source",
    "storage",
    "replay",
    "screenshot",
    "body",
    "reload",
    "wait",
    "scroll",
    "navigate",
    "click",
    "hover",
    "type",
    "press",
    "select",
    "upload",
    "drag",
    "dialog",
    "eval",
    "throttle",
];
/// The header that carries a screenshot's result beside its bytes.
const RESULT_HEADER: &str = "x-pinrail-result";

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/browser/link/tickets", post(ticket))
        .route("/api/v1/browser/link", get(link))
        .route("/api/v1/browser/link/wanted", get(wanted))
        .route("/api/v1/sessions/{agent}/{id}/browser/tabs", get(tabs))
        .route(
            "/api/v1/sessions/{agent}/{id}/browser/tabs/{tab}",
            delete(stop_sharing),
        )
        .route(
            "/api/v1/sessions/{agent}/{id}/browser/console",
            get(console),
        )
        .route(
            "/api/v1/sessions/{agent}/{id}/browser/network",
            get(network),
        )
        .route(
            "/api/v1/sessions/{agent}/{id}/browser/network/{request}",
            get(request),
        )
        .route(
            "/api/v1/sessions/{agent}/{id}/browser/network/{request}/frames",
            get(frames),
        )
        .route(
            "/api/v1/sessions/{agent}/{id}/browser/commands",
            post(command),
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
            LinkError::NoBrowser => (
                StatusCode::CONFLICT,
                "browser_offline".to_string(),
                "No browser with the Pinrail extension is connected to Pinrail. Ask the person \
                 to open their browser."
                    .to_string(),
            ),
            LinkError::AgentTabsOff => (
                StatusCode::FORBIDDEN,
                "agent_tabs_off".to_string(),
                "The person has not let agents open tabs of their own. Ask them to turn on \
                 \"Let agents open tabs\" on the Browser page of Pinrail's settings, or to share \
                 a tab with this session from the Pinrail side panel."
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
                    "actions_not_allowed" => StatusCode::FORBIDDEN,
                    "files_needed" => StatusCode::CONFLICT,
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

/// Whether the paired extension keeps its link open while it shares no
/// tab: `agent_tabs` is true when the person lets agents open tabs of
/// their own, which they ask for over the link.
async fn wanted(
    State(state): State<Arc<Pinrail>>,
    Paired(_, _): Paired<guard::BrowserLink>,
) -> Json<Value> {
    let on = state.settings().value(AGENT_TABS) == true;
    Json(json!({ "agent_tabs": on }))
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

/// The run token of `Authorization: Run <token>`.
fn run_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Run ")
        .map(str::trim)
        .filter(|t| !t.is_empty())
}

/// Pinrail's id of the session the path names, by the agent's own id or by
/// Pinrail's. A request with the token of a run in another session is
/// refused. A session Pinrail does not know shares no tab.
fn session(
    state: &Pinrail,
    headers: &HeaderMap,
    agent: &str,
    id: &str,
) -> Result<String, LinkError> {
    let session = state.browser_link().session(agent, id)?;
    if let Some(token) = run_token(headers)
        && let Some(theirs) = state.runtime().session_of_token(token)?
    {
        let named = session.as_deref().map(|session| (agent, session));
        let run = theirs.as_ref().map(|(a, s)| (a.as_str(), s.as_str()));
        if named != run || run.is_none() {
            let theirs = match run {
                Some((agent, session)) => format!("session {session} of {agent}"),
                None => "no session yet".to_string(),
            };
            return Err(LinkError::RunMismatch(format!(
                "the request is for session {id} of {agent}, but its run is in {theirs}"
            )));
        }
    }
    session.ok_or(LinkError::NoSharedTab)
}

/// What the extension gets for an `upload`: the files' content in
/// `contents`, in base64, for the uploaded `attachments` that the request
/// names. Without them the extension has only the paths, which `remote`
/// says are on another machine. It answers `files_needed` when it cannot
/// read them.
fn upload_params(state: &Pinrail, mut params: Value, remote: bool) -> Result<Value, LinkError> {
    let Some(given) = params.as_object_mut() else {
        return Err(Error::invalid("/params", "must be an object").into());
    };
    given.remove("contents");
    given.insert("remote".to_string(), json!(remote));
    let Some(attachments) = given.remove("attachments") else {
        return Ok(params);
    };
    let Some(attachments) = attachments.as_array() else {
        return Err(Error::invalid("/params/attachments", "must be an array").into());
    };
    let mut files = Vec::with_capacity(attachments.len());
    let mut total = 0;
    for (index, file) in attachments.iter().enumerate() {
        let at = format!("/params/attachments/{index}");
        let sha256 = file["sha256"].as_str().unwrap_or("");
        let Some(blob) = state.attachments().confirm(sha256)? else {
            return Err(Error::invalid(format!("{at}/sha256"), "is not an uploaded file").into());
        };
        let Some(name) = file["name"].as_str().filter(|name| !name.is_empty()) else {
            return Err(Error::invalid(format!("{at}/name"), "must be the file's name").into());
        };
        total += blob.size;
        files.push((name, file["media_type"].as_str().unwrap_or(""), blob));
    }
    if total > MAX_PAGE_FILES_BYTES {
        return Err(Error::invalid(
            "/params/attachments",
            format!(
                "the files may be {} together at most",
                guard::megabytes(MAX_PAGE_FILES_BYTES as usize)
            ),
        )
        .into());
    }
    let mut contents = Vec::with_capacity(files.len());
    for (name, media_type, blob) in files {
        let bytes = std::fs::read(state.attachments().path(&blob.sha256)).map_err(Error::from)?;
        contents.push(json!({ "name": name, "type": media_type, "data": BASE64.encode(bytes) }));
    }
    params["contents"] = json!(contents);
    Ok(params)
}

/// The entries after a cursor such as `c_1042`, as its number.
fn cursor(params: &HashMap<String, String>) -> Result<Option<u64>, LinkError> {
    let Some(after) = params.get("after").filter(|after| !after.is_empty()) else {
        return Ok(None);
    };
    after
        .trim_start_matches(|c: char| c.is_ascii_alphabetic() || c == '_')
        .parse()
        .map(Some)
        .map_err(|_| {
            Error::invalid("/after", "must be a cursor a listing gave, such as c_1042").into()
        })
}

fn limit(params: &HashMap<String, String>) -> usize {
    params
        .get("limit")
        .and_then(|limit| limit.parse().ok())
        .unwrap_or(0)
}

/// The options of a read, as the agent gave them, for the extension's list
/// of what the agent did.
fn options(params: &HashMap<String, String>, names: &[(&str, &str)]) -> String {
    names
        .iter()
        .filter_map(|(key, flag)| {
            let value = params.get(*key).filter(|value| !value.is_empty())?;
            Some(if value == "true" {
                flag.to_string()
            } else {
                format!("{flag} {value}")
            })
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The tabs shared with the session, as `tabs`, in the order they were
/// shared: each with its `id`, `url`, `title`, `state` (`shared` or
/// `paused`), whether `actions` are allowed, whether its extension is
/// `connected`, and how many console and network entries the core holds
/// and dropped.
async fn tabs(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Json<Value>, LinkError> {
    let tabs = match session(&state, &headers, &agent, &id) {
        Ok(session) => state.browser_link().tabs(&agent, &session),
        Err(LinkError::NoSharedTab) => Vec::new(),
        Err(refused) => return Err(refused),
    };
    Ok(Json(json!({ "tabs": tabs })))
}

/// Stops sharing a tab with the session, as the person does in the app.
/// With `close=true`, the extension closes the tab when the session's agent
/// opened it. Answers 204.
async fn stop_sharing(
    _person: Person,
    State(state): State<Arc<Pinrail>>,
    Path((agent, id, tab)): Path<(String, String, String)>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<StatusCode, LinkError> {
    let session = state
        .browser_link()
        .session(&agent, &id)?
        .ok_or(LinkError::NoSharedTab)?;
    // `close` closes a tab the session's agent opened
    let close = query.get("close").is_some_and(|close| close == "true");
    state
        .browser_link()
        .stop_sharing(&agent, &session, &tab, close)?;
    Ok(StatusCode::NO_CONTENT)
}

/// The console messages of a shared tab, oldest first, as `entries`: the
/// last `limit` (50 unless given, 500 at most), or the first `limit` after
/// the cursor `after`. `level` keeps the levels it names, separated by
/// commas, among `error`, `warn`, `info`, `log` and `debug`, and `grep` the
/// entries that contain its text. `tab` names a tab other than the one
/// shared last. The answer has the `cursor` to read on from, whether
/// `more` entries follow, how many `earlier` ones were left out, and how
/// many the core `dropped`.
///
/// With `wait_for`, the request waits until an entry after the cursor
/// contains the text, for `timeout` seconds, 15 at most, and answers
/// `matched` with that entry or without.
async fn console(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id)): Path<(String, String)>,
    Query(params): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, LinkError> {
    let session = session(&state, &headers, &agent, &id)?;
    let tab = params.get("tab").map(String::as_str);
    let after = cursor(&params)?;
    if let Some(text) = params.get("wait_for").filter(|text| !text.is_empty()) {
        let timeout = params
            .get("timeout")
            .and_then(|t| t.parse::<u64>().ok())
            .unwrap_or(LONGEST_WAIT)
            .min(LONGEST_WAIT);
        let waited = state
            .browser_link()
            .wait_for_console(
                &agent,
                &session,
                tab,
                text,
                after,
                Duration::from_secs(timeout),
            )
            .await?;
        return Ok(Json(waited).into_response());
    }
    let query = ConsoleQuery {
        levels: params
            .get("level")
            .map(|levels| {
                levels
                    .split(',')
                    .map(|level| level.trim().to_string())
                    .filter(|level| !level.is_empty())
                    .collect()
            })
            .unwrap_or_default(),
        after,
        limit: limit(&params),
        grep: params.get("grep").filter(|grep| !grep.is_empty()).cloned(),
        extensions: params.get("extensions").is_some_and(|e| e == "true"),
    };
    let what = options(
        &params,
        &[
            ("level", "--level"),
            ("grep", "--grep"),
            ("after", "--since"),
            ("extensions", "--extensions"),
        ],
    );
    let listed = state
        .browser_link()
        .console(&agent, &session, tab, &query, Some(&what))?;
    Ok(Json(listed).into_response())
}

/// The network requests of a shared tab as `requests`, without their
/// headers, in the order they last changed, with `limit`, `after` and `tab`
/// as for the console. `failed=true` keeps the requests that failed or
/// were answered with 400 or more, `url` those whose address contains its
/// text, and `method` those of one method.
async fn network(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id)): Path<(String, String)>,
    Query(params): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, LinkError> {
    let session = session(&state, &headers, &agent, &id)?;
    let query = NetworkQuery {
        failed: params.get("failed").is_some_and(|failed| failed == "true"),
        url: params.get("url").filter(|url| !url.is_empty()).cloned(),
        method: params.get("method").filter(|m| !m.is_empty()).cloned(),
        after: cursor(&params)?,
        limit: limit(&params),
        extensions: params.get("extensions").is_some_and(|e| e == "true"),
    };
    let what = options(
        &params,
        &[
            ("failed", "--failed"),
            ("url", "--grep"),
            ("method", "--method"),
            ("after", "--since"),
            ("extensions", "--extensions"),
        ],
    );
    let tab = params.get("tab").map(String::as_str);
    let listed = state
        .browser_link()
        .network(&agent, &session, tab, &query, Some(&what))?;
    Ok(Json(listed).into_response())
}

/// One request of a shared tab in full: what a listing gives, and its
/// `request_headers` and `response_headers` as the extension sent them.
async fn request(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id, request)): Path<(String, String, String)>,
    Query(params): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, LinkError> {
    let session = session(&state, &headers, &agent, &id)?;
    let tab = params.get("tab").map(String::as_str);
    let found = state
        .browser_link()
        .request(&agent, &session, tab, &request)?;
    Ok(Json(found).into_response())
}

/// The frames of a shared tab's WebSocket as `frames`, oldest first, each
/// with its `direction`, `at`, `opcode`, and its `text` or the `bytes` of
/// binary data, with `limit`, `after` and `tab` as for the console. Only
/// full capture keeps frames, which `capture` says.
async fn frames(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id, request)): Path<(String, String, String)>,
    Query(params): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, LinkError> {
    let session = session(&state, &headers, &agent, &id)?;
    let tab = params.get("tab").map(String::as_str);
    let what = [request.clone(), options(&params, &[("after", "--since")])]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let listed = state.browser_link().frames(
        &agent,
        &session,
        tab,
        &request,
        cursor(&params)?,
        limit(&params),
        &what,
    )?;
    Ok(Json(listed).into_response())
}

/// Runs a `command` on a shared tab, through its extension, with the
/// command's `params`: `dom`, `styles`, `a11y`, `source`, `storage`, `screenshot`,
/// `body`, `reload`, `wait`, `navigate`, `click`, `type`, `press`,
/// `select`, `upload`, `drag`, `dialog` or `eval`. `tab` names a tab other
/// than the one shared last. `open` opens a tab of the session's own at
/// the `url` of its params, when the person lets agents open tabs, and
/// answers its id; `close` closes one of those tabs, and `capture` turns
/// their full capture on or off, with `full` in its params.
/// `body` takes the id of a `request`, and answers its bodies.
/// Answers the command's result as JSON. A screenshot is answered as
/// `image/png`, with its result in the `X-Pinrail-Result` header. A
/// `reload` with `wait` answers after the page loaded, with the `errors`
/// that the new page logged and the console's `cursor`.
async fn command(
    State(state): State<Arc<Pinrail>>,
    Path((agent, id)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, LinkError> {
    let session = session(&state, &headers, &agent, &id)?;
    let body = parse_body(&body)?;
    let command = body["command"].as_str().unwrap_or("");
    if !COMMANDS.contains(&command) {
        return Err(Error::invalid(
            "/command",
            format!("must be one of {}", COMMANDS.join(", ")),
        )
        .into());
    }
    let tab = body["tab"].as_str();
    // what the agent says the command does, for the person's list
    let title: Option<String> = body["title"]
        .as_str()
        .map(|title| title.trim().chars().take(TITLE_CHARS).collect())
        .filter(|title: &String| !title.is_empty());
    let title = title.as_deref();
    let params = match &body["params"] {
        Value::Null => json!({}),
        params => params.clone(),
    };
    let link = state.browser_link();
    if command == "open" {
        if state.settings().value(AGENT_TABS) != true {
            return Err(LinkError::AgentTabsOff);
        }
        let Some(url) = params["url"]
            .as_str()
            .filter(|url| url.starts_with("http://") || url.starts_with("https://"))
        else {
            return Err(Error::invalid("/params/url", "must be an http or https address").into());
        };
        let name = state
            .reviews()
            .session_label(&agent, &session)?
            .unwrap_or_else(|| "Pinrail".to_string());
        let reply = link
            .open_tab(&agent, &session, &name, url, RELOAD_WITHIN)
            .await?;
        return Ok(Json(reply.result).into_response());
    }
    // the extension knows a request by the browser's id for it
    let params = if command == "body" {
        let id = params["request"].as_str().unwrap_or("");
        let found = link.request(&agent, &session, tab, id)?;
        json!({ "key": found["key"], "has_body": found["has_body"] == true })
    } else if command == "upload" {
        let remote = match run_token(&headers) {
            Some(token) => state.runtime().is_remote_token(token)?,
            None => false,
        };
        upload_params(&state, params, remote)?
    } else {
        params
    };
    let waits = command == "reload" && params["wait"] == true;
    let before = link.console_cursor(&agent, &session, tab)?;
    let requests_before = link.network_cursor(&agent, &session, tab)?;
    let within = if waits || command == "wait" || command == "a11y" {
        RELOAD_WITHIN
    } else {
        state.config().browser_answer_within
    };
    let reply = link
        .command((&agent, &session), tab, command, params, title, within)
        .await?;
    let mut result = reply.result;
    if waits {
        let query = ConsoleQuery {
            after: Some(before),
            limit: MAX_LIMIT,
            ..Default::default()
        };
        // the extension's list has the reload, and needs no entry for this read
        let logged = link.console(&agent, &session, tab, &query, None)?;
        // what the old page logged last can arrive after the command
        let entries = logged["entries"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let navigated = entries
            .iter()
            .position(|entry| entry["kind"] == "navigation")
            .unwrap_or(0);
        let errors: Vec<&Value> = entries[navigated..]
            .iter()
            .filter(|entry| entry["level"] == "error")
            .collect();
        result["errors"] = json!(errors);
        result["cursor"] = logged["cursor"].clone();
        let query = NetworkQuery {
            failed: true,
            after: Some(requests_before),
            limit: MAX_LIMIT,
            ..Default::default()
        };
        let listed = link.network(&agent, &session, tab, &query, None)?;
        // what the reload cancelled of the old page did not fail
        let failed: Vec<&Value> = listed["requests"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|request| request["canceled"] != true)
            .collect();
        result["failed_requests"] = json!(failed);
    }
    let Some(bytes) = reply.binary else {
        return Ok(Json(result).into_response());
    };
    let mut response = (
        [(header::CONTENT_TYPE, HeaderValue::from_static("image/png"))],
        bytes,
    )
        .into_response();
    if let Ok(value) = HeaderValue::from_str(&result.to_string()) {
        response.headers_mut().insert(RESULT_HEADER, value);
    }
    Ok(response)
}
