//! The HTTP API: JSON under `/api/v1`, plugin bundles under `/plugins`, the
//! SDK under `/sdk/v1`, all bound to loopback.

mod attachments;
mod browser;
mod browser_link;
mod error;
mod feedback;
mod files;
mod guard;
mod hosts;
mod items;
mod notifications;
mod picks;
mod plugins;
mod projects;
mod recordings;
pub(crate) mod reviews;
mod runs;
mod session_files;
mod settings;
mod shells;
mod sse;
mod telemetry;
mod terminals;
mod themes;

use std::sync::Arc;
use std::time::Duration;

use axum::http::{HeaderValue, header};
use axum::{Json, Router, extract::FromRef, extract::State, routing::get};
use chrono::{DateTime, Utc};
use serde::Serialize;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::set_header::SetResponseHeaderLayer;

use crate::error::Error;
use crate::{Pinrail, server_info};

#[derive(Debug, Serialize)]
pub struct Info {
    pub version: &'static str,
    pub data_dir: String,
    pub port: u16,
    pub pid: u32,
    pub started_at: DateTime<Utc>,
    pub user: String,
    /// The files stored beside reviews: how many, and their bytes.
    pub attachments: AttachmentTotals,
}

#[derive(Debug, Serialize)]
pub struct AttachmentTotals {
    pub count: u64,
    pub bytes: u64,
}

/// What a handler can reach: the application, and what belongs to this run
/// of the server rather than to the application itself.
#[derive(Clone)]
pub struct ApiState {
    app: Arc<Pinrail>,
    /// When this server started, for `/info` and for `server.json`.
    started_at: DateTime<Utc>,
    /// The tickets that open a terminal's attach socket.
    tickets: terminals::Tickets,
}

impl ApiState {
    fn new(app: Arc<Pinrail>) -> Self {
        ApiState {
            app,
            started_at: Utc::now(),
            tickets: Default::default(),
        }
    }
}

// Handlers ask for the application and get it out of the server's state.
impl FromRef<ApiState> for Arc<Pinrail> {
    fn from_ref(state: &ApiState) -> Arc<Pinrail> {
        state.app.clone()
    }
}

pub fn router(app: Arc<Pinrail>) -> Router {
    router_with(ApiState::new(app))
}

fn router_with(state: ApiState) -> Router {
    let router = Router::new()
        .route("/api/v1/info", get(info))
        .route("/api/v1/runtime", get(runtime))
        .merge(reviews::routes())
        .merge(hosts::routes())
        .merge(feedback::routes())
        .merge(projects::routes())
        .merge(items::routes())
        .merge(notifications::routes())
        .merge(attachments::routes())
        .merge(browser::routes())
        .merge(browser_link::routes())
        .merge(session_files::routes())
        .merge(picks::routes())
        .merge(recordings::routes())
        .merge(plugins::routes())
        .merge(sse::routes())
        .merge(files::routes())
        .merge(settings::routes())
        .merge(themes::routes())
        .merge(telemetry::routes());
    router
        .merge(runs::routes())
        .merge(shells::routes())
        .merge(terminals::routes())
        .layer(axum::middleware::from_fn(log_requests))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            telemetry::count_cli,
        ))
        .layer(axum::extract::DefaultBodyLimit::max(guard::JSON_LIMIT))
        .layer(axum::middleware::from_fn(guard::body_limit))
        // inside CORS, so a preflight is answered before a write is judged
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            guard::window_writes,
        ))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            guard::extension_origins,
        ))
        .layer(axum::middleware::from_fn(guard::json_writes))
        .layer(cors(state.app.clone()))
        // outermost: a request from a page that rebound its name to loopback
        // is refused before anything else looks at it
        .layer(axum::middleware::from_fn(guard::loopback_host))
        // every answer, refusals included: a browser never reads JSON or
        // markdown as a page or a script
        .layer(SetResponseHeaderLayer::if_not_present(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .with_state(state)
}

/// Runs a request as an activity and logs it: each request at `debug`,
/// and one that takes `SLOW` or more at `warn`, with what held it up. The
/// route is logged as its template, without the ids or names it was
/// given. A long poll, which waits by design, is never slow.
async fn log_requests(
    path: Option<axum::extract::MatchedPath>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let route = path.map_or_else(|| "(no route)".to_string(), |p| p.as_str().to_string());
    let name = format!("{} {route}", request.method());
    let (response, report) = crate::activity::run(name.clone(), next.run(request)).await;
    let status = response.status().as_u16();
    if report.took >= crate::activity::SLOW && !route.ends_with("/wait") {
        tracing::warn!(
            "slow request: {name} answered {status} and {}",
            report.describe()
        );
    } else {
        tracing::debug!("{name} answered {status} and {}", report.describe());
    }
    response
}

/// Runs one step of the sweep as an activity, and logs it when it takes
/// `SLOW` or more, or fails.
fn sweep_step<T, E: std::fmt::Display>(name: &str, step: impl FnOnce() -> Result<T, E>) {
    let (result, report) = crate::activity::run_sync(format!("sweep: {name}"), step);
    if let Err(error) = result {
        tracing::warn!("sweep: {name} failed: {error}");
    }
    if report.took >= crate::activity::SLOW {
        tracing::warn!("slow sweep: {name} {}", report.describe());
    }
}

/// The agent runtime: whether it is on, and the terminal host's state.
async fn runtime(State(state): State<ApiState>) -> Json<serde_json::Value> {
    Json(state.app.runtime().status())
}

async fn info(State(state): State<ApiState>) -> Json<Info> {
    let config = state.app.config();
    let (count, bytes) = state.app.attachments().totals().unwrap_or((0, 0));
    Json(Info {
        version: crate::VERSION,
        data_dir: config.data_dir.display().to_string(),
        port: config.port,
        pid: std::process::id(),
        started_at: state.started_at,
        user: config.user.clone(),
        attachments: AttachmentTotals { count, bytes },
    })
}

/// Takes the server's port, before anything else starts, so a caller can
/// tell the person why it cannot. The error names the address.
pub fn bind(config: &crate::Config) -> std::io::Result<std::net::TcpListener> {
    let addr = config.bind_addr();
    let listener = std::net::TcpListener::bind(addr)
        .map_err(|error| std::io::Error::new(error.kind(), format!("{addr}: {error}")))?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

/// Serves the API on a listener from `bind` until `shutdown` resolves. It
/// advertises itself in `server.json` while it runs. Every 30 seconds it
/// sweeps expired reviews, the reviews older than the days the history
/// keeps (when it keeps a limited number), the events no longer worth
/// replaying, files that no review names, and plugin bundles that nothing
/// refers to, each more than an hour old.
/// Every second it notices an edit to settings.json made outside the app,
/// and a change to a linked plugin's folder.
pub async fn serve(
    app: Arc<Pinrail>,
    listener: std::net::TcpListener,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let state = ApiState::new(app);
    let listener = tokio::net::TcpListener::from_std(listener)?;
    crate::activity::watch_runtime(tokio::runtime::Handle::current());
    // the link to the terminal host
    crate::runtime::watch(state.app.clone());
    // the logins of the servers reached with SSH
    crate::hosts::login::watch(state.app.clone());
    server_info::write(state.app.config(), state.started_at)?;
    // a first launch counts once the person has seen the notice
    state
        .app
        .telemetry()
        .record(crate::telemetry::Event::AppStarted { first_run: false });

    let sweeper = {
        let app = state.app.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(30));
            loop {
                tick.tick().await;
                sweep_step("expired reviews", || app.reviews().sweep_expired());
                // what waits is in the inbox, whatever the notifications missed
                sweep_step("notifications reconciled", || {
                    app.notifications().reconcile()
                });
                let keep_days = app
                    .settings()
                    .value("/history/keep_days")
                    .as_u64()
                    .and_then(|d| u32::try_from(d).ok());
                sweep_step("history", || app.reviews().sweep_history(keep_days));
                sweep_step("hidden sessions", || app.reviews().sweep_hidden_sessions());
                // the window marks read updates done on return; the week
                // still applies to the ones it never returns to
                let read_for = match app.settings().value("/inbox/done_read").as_str() {
                    Some("day") => chrono::Duration::days(1),
                    _ => chrono::Duration::days(7),
                };
                sweep_step("notifications", || {
                    app.notifications().sweep(chrono::Utc::now(), read_for)
                });
                // the files of sessions deleted some other way than by the person
                sweep_step("session files", || app.session_files().sweep());
                crate::runtime::remove_chats_later(app.clone());
                sweep_step("events", || app.events().sweep(chrono::Utc::now()));
                app.browser().sweep(chrono::Utc::now());
                // what no hook reports: an agent gone, an interrupt
                if let Some(home) = crate::config::home_dir() {
                    sweep_step("presence", || {
                        app.reviews().check_presence(&home, chrono::Utc::now())
                    });
                }
                // after the history: what a swept review carried is free to go
                let hour_ago = chrono::Utc::now() - chrono::Duration::hours(1);
                sweep_step("attachments", || app.attachments().sweep(hour_ago));
                // the bundles no line refers to, such as one an update or
                // the history replaced
                sweep_step("bundles", || app.bundles().sweep(hour_ago));
            }
        })
    };
    // a checkout that got a remote has another name; Git runs off the async
    // threads, and on its own so that a slow folder holds nothing up
    let checkouts = {
        let app = state.app.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(30));
            loop {
                tick.tick().await;
                let app = app.clone();
                let followed = tokio::task::spawn_blocking(move || {
                    sweep_step("checkouts", || app.projects().follow_checkouts())
                });
                let _ = followed.await;
            }
        })
    };
    // an edit to settings.json or a theme outside the app is noticed within a second
    let watcher = {
        let app = state.app.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(1));
            loop {
                tick.tick().await;
                if let Err(error) = app.settings().reload() {
                    tracing::warn!("settings change not announced: {error}");
                }
                if let Err(error) = app.themes().reload() {
                    tracing::warn!("theme change not announced: {error}");
                }
                if let Err(error) = app.plugins().reload_if_links_changed() {
                    tracing::warn!("a linked plugin's change was not read: {error}");
                }
            }
        })
    };

    // a panic from now on is kept as a crash report, sent at the next start
    crate::telemetry::catch_panics(state.app.telemetry().clone());
    let sender = state.app.config().telemetry_url.clone().map(|url| {
        let app = state.app.clone();
        tokio::spawn(send_usage(app, url))
    });

    let result = axum::serve(listener, router_with(state.clone()))
        .with_graceful_shutdown(shutdown)
        .await;
    sweeper.abort();
    checkouts.abort();
    watcher.abort();
    // a send under way is abandoned: quitting never waits for one
    if let Some(sender) = sender {
        sender.abort();
    }
    server_info::remove(state.app.config());
    crate::person_token::remove(state.app.config());
    result
}

/// Sends the crash report a run before this one left, then the usage
/// data that waits to `url`, looking every 15 seconds for a batch that is
/// due. `PINRAIL_TELEMETRY_DEBUG`, set to any value,
/// prints each batch instead of sending it.
async fn send_usage(app: Arc<Pinrail>, url: String) {
    let debug = std::env::var_os("PINRAIL_TELEMETRY_DEBUG").is_some_and(|v| !v.is_empty());
    // the crash report a run before this one left
    let crashes = crate::telemetry::crashes_url(&url);
    let telemetry = app.telemetry().clone();
    let _ = tokio::task::spawn_blocking(move || telemetry.send_crash(&crashes, debug)).await;
    let mut tick = tokio::time::interval(Duration::from_secs(15));
    loop {
        tick.tick().await;
        let Some(batch) = app.telemetry().due(std::time::Instant::now()) else {
            continue;
        };
        let (url, sending) = (url.clone(), batch.clone());
        let sent =
            tokio::task::spawn_blocking(move || crate::telemetry::send(&url, debug, &sending))
                .await
                .unwrap_or(crate::telemetry::Sent::Failed);
        app.telemetry()
            .settle(batch, sent, std::time::Instant::now());
    }
}

/// The origins the shell runs on: the desktop app's own origin, plus, in
/// debug builds, the Vite dev server and whatever `PINRAIL_SHELL_ORIGIN`
/// names (the shell's tests run it elsewhere). The API answers
/// cross-origin requests from these only, and plugin bundles let only
/// these frame them. Nothing else can read the API or embed a view.
pub(crate) fn shell_origins() -> Vec<String> {
    let mut origins = vec![
        "tauri://localhost".to_string(),
        "http://tauri.localhost".to_string(),
    ];
    if cfg!(debug_assertions) {
        origins.push("http://localhost:5173".to_string());
        if let Ok(extra) = std::env::var("PINRAIL_SHELL_ORIGIN")
            && !extra.is_empty()
        {
            origins.push(extra);
        }
    }
    origins
}

/// Cross-origin requests are answered for the shell's origins and for the
/// origins of the paired browser extensions, which change while the server
/// runs. Any extension may also use the routes it is paired through.
fn cors(app: Arc<Pinrail>) -> CorsLayer {
    let shell = shell_origins();
    let allowed = move |origin: &HeaderValue, request: &axum::http::request::Parts| {
        let Ok(origin) = origin.to_str() else {
            return false;
        };
        shell.iter().any(|s| s == origin)
            || app.browser().is_paired(origin)
            || (crate::browser::is_extension_origin(origin)
                && browser::is_pairing_route(request.uri.path()))
    };
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(allowed))
        .allow_methods([
            axum::http::Method::GET,
            axum::http::Method::POST,
            axum::http::Method::PATCH,
            axum::http::Method::PUT,
            axum::http::Method::DELETE,
        ])
        .allow_headers([
            axum::http::header::CONTENT_TYPE,
            axum::http::header::AUTHORIZATION,
        ])
}

/// Parses an optional JSON body: empty means an empty object.
pub(crate) fn parse_body(bytes: &[u8]) -> Result<serde_json::Value, Error> {
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(serde_json::Value::Object(Default::default()));
    }
    serde_json::from_slice(bytes).map_err(|_| Error::invalid("", "body is not valid JSON"))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    // the guard only keeps other tests off the log file, and this test's
    // runtime has a single thread
    #[allow(clippy::await_holding_lock)]
    #[tokio::test]
    async fn a_slow_request_is_logged_with_its_route_and_status() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("core.log");
        let _log = crate::log::init_for_test(&path);
        let router = axum::Router::new()
            .route(
                "/api/v1/slow/{id}",
                axum::routing::get(|| async {
                    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                }),
            )
            .route("/api/v1/quick", axum::routing::get(|| async {}))
            .route(
                "/api/v1/reviews/{id}/wait",
                axum::routing::get(|| async {
                    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                }),
            )
            .layer(axum::middleware::from_fn(super::log_requests));
        for uri in [
            "/api/v1/slow/42",
            "/api/v1/quick",
            "/api/v1/reviews/r_1/wait",
        ] {
            let request = Request::get(uri).body(Body::empty()).unwrap();
            router.clone().oneshot(request).await.unwrap();
        }
        let log = std::fs::read_to_string(&path).unwrap();
        assert!(
            log.contains("slow request: GET /api/v1/slow/{id} answered 200 and took 6"),
            "{log}"
        );
        // the level is info, so a quick request is not logged
        assert!(!log.contains("/api/v1/quick"), "{log}");
        assert!(!log.contains("/wait"), "{log}");
    }
}
