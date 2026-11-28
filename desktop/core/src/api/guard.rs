//! What keeps web pages out of a server that only listens on loopback.
//!
//! Listening on 127.0.0.1 keeps other machines out, not the browser on this
//! one. A page the person visits can rebind its own name to 127.0.0.1 and
//! then talk to the API as if it were same-origin: it reads every review
//! and can decide them. What it cannot forge is the `Host` header, which
//! still names the page's own site, so a request that names a host must
//! name a loopback one. Programs on the machine are trusted, and may leave
//! `Host` out; a browser always sends it.
//!
//! A page on any site can also send a "simple" request cross-origin without
//! asking first: a POST whose body is `text/plain`, a form, or nothing at
//! all. CORS then only hides the answer; the server has already acted. So
//! a write must say it is JSON, which no page can send cross-origin
//! without a preflight, and the preflight is refused to every origin but
//! the shell's.
//!
//! A browser extension is not a page: with access to localhost it can send
//! any request, JSON included, and read the answer. So a request from an
//! extension's origin is refused unless the person paired that extension,
//! and a paired extension's write must carry its browser token, which
//! allows only the scopes the person granted.

use std::marker::PhantomData;
use std::sync::Arc;

use axum::Json;
use axum::extract::{FromRef, FromRequestParts, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde_json::json;

use crate::Pinrail;
use crate::browser::{Scope, is_extension_origin};
use crate::db::BrowserExtension;

/// The most a JSON body may be. Payloads carry text and small inlined
/// images; files belong beside a review, not inside its JSON.
pub(crate) const JSON_LIMIT: usize = 4 * 1024 * 1024;

/// The names the server answers to, without the port.
const LOOPBACK: [&str; 3] = ["127.0.0.1", "localhost", "[::1]"];

/// Refuses a request whose `Host` names anything but loopback.
pub(crate) async fn loopback_host(request: Request, next: Next) -> Response {
    match request.headers().get(header::HOST) {
        None => next.run(request).await,
        Some(host) if host.to_str().is_ok_and(is_loopback) => next.run(request).await,
        Some(host) => refuse(
            StatusCode::FORBIDDEN,
            "forbidden_host",
            format!(
                "this server answers to 127.0.0.1, localhost and [::1] only, not {}",
                String::from_utf8_lossy(host.as_bytes())
            ),
        ),
    }
}

/// Refuses a POST or PATCH that does not say its body is JSON, empty
/// bodies included: `withdraw` and `discard` take none, and act.
pub(crate) async fn json_writes(request: Request, next: Next) -> Response {
    let writes = request.method() == Method::POST || request.method() == Method::PATCH;
    let json = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(is_json);
    if !writes || json {
        return next.run(request).await;
    }
    refuse(
        StatusCode::UNSUPPORTED_MEDIA_TYPE,
        "unsupported_media_type",
        "a POST or PATCH must send Content-Type: application/json, even with no body".into(),
    )
}

/// Refuses a write that comes from the app's window, by its `Origin`,
/// without the person token. A program on this machine can send any
/// `Origin`, and a decision, a discard or a work-item change from the
/// window is recorded as the person's, so the origin alone proves nothing.
/// Reads need no token, and a preflight is answered before this runs.
pub(crate) async fn window_writes(
    State(state): State<super::ApiState>,
    request: Request,
    next: Next,
) -> Response {
    let reads = matches!(
        *request.method(),
        Method::GET | Method::HEAD | Method::OPTIONS
    );
    let window = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|o| super::shell_origins().iter().any(|s| s == o));
    if reads || !window || has_person_token(request.headers(), &state.app.config().person_token) {
        return next.run(request).await;
    }
    unauthorized()
}

/// Refuses a request from a browser extension, by its `Origin`, unless the
/// extension is paired, and a write from a paired extension without its
/// browser token. The routes an extension is paired through are open to
/// every extension. A program on this machine can send any `Origin`, so a
/// paired origin alone proves nothing, as with the app's window.
pub(crate) async fn extension_origins(
    State(state): State<super::ApiState>,
    request: Request,
    next: Next,
) -> Response {
    let origin = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .filter(|origin| is_extension_origin(origin));
    let Some(origin) = origin else {
        return next.run(request).await;
    };
    if super::browser::is_pairing_route(request.uri().path()) {
        return next.run(request).await;
    }
    if !state.app.browser().is_paired(origin) {
        return refuse(
            StatusCode::FORBIDDEN,
            "unpaired_extension",
            "this browser extension is not paired with Pinrail".into(),
        );
    }
    let reads = matches!(
        *request.method(),
        Method::GET | Method::HEAD | Method::OPTIONS
    );
    if reads {
        return next.run(request).await;
    }
    if browser_extension(&state.app, request.headers()).is_some() {
        if browser_may_write(request.uri().path()) {
            return next.run(request).await;
        }
        return refuse(
            StatusCode::FORBIDDEN,
            "browser_not_allowed",
            "a browser extension cannot do this; do it in the Pinrail app".into(),
        );
    }
    refuse(
        StatusCode::UNAUTHORIZED,
        "browser_token",
        "a paired browser extension must send its browser token to do this".into(),
    )
}

/// Whether a paired browser extension may write to `path`: the routes made
/// for it, each of which checks its scope. Settings, plugins, projects,
/// review decisions other than answers, and the rest are the person's, in
/// the app.
fn browser_may_write(path: &str) -> bool {
    let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    matches!(
        parts.as_slice(),
        ["api", "v1", "browser", ..]
            | ["api", "v1", "sessions", _, _, "messages", ..]
            | ["api", "v1", "sessions", _, _, "files", _]
            | ["api", "v1", "sessions", _, _, "browser", ..]
            | ["api", "v1", "terminals", _, "tickets"]
            | ["api", "v1", "reviews", _, "decision"]
            | ["api", "v1", "runs"]
            | ["api", "v1", "runs", _, "stop"]
            | ["api", "v1", "sessions", _, _, "resume"]
            | ["api", "v1", "items"]
    )
}

/// A scope that a route asks of a browser token.
pub(crate) trait Grant {
    const SCOPE: Scope;
}

/// Reading sessions, runs and what their terminals show.
pub(crate) struct SessionsRead;
/// Sending, retyping and deleting a message.
pub(crate) struct SessionsMessage;
/// Saving a session file.
pub(crate) struct SessionsFiles;
/// Watching and typing into the terminals of the agents Pinrail runs.
pub(crate) struct TerminalsAttach;
/// Starting, resuming and stopping the agents Pinrail runs.
pub(crate) struct RunsControl;

/// The browser extension a request comes from, by its token: none for the
/// app's window and other programs. A route that a browser may use with a
/// scope of its own checks it.
pub(crate) struct FromBrowser(pub(crate) Option<BrowserExtension>);

impl<S> FromRequestParts<S> for FromBrowser
where
    Arc<Pinrail>: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Response> {
        let app = Arc::<Pinrail>::from_ref(state);
        if has_person_token(&parts.headers, &app.config().person_token) {
            return Ok(FromBrowser(None));
        }
        Ok(FromBrowser(browser_extension(&app, &parts.headers)))
    }
}

/// Opening the browser link and sharing tabs.
pub(crate) struct BrowserLink;

impl Grant for BrowserLink {
    const SCOPE: Scope = Scope::BrowserLink;
}

impl Grant for SessionsRead {
    const SCOPE: Scope = Scope::SessionsRead;
}

impl Grant for SessionsMessage {
    const SCOPE: Scope = Scope::SessionsMessage;
}

impl Grant for SessionsFiles {
    const SCOPE: Scope = Scope::SessionsFiles;
}

impl Grant for TerminalsAttach {
    const SCOPE: Scope = Scope::TerminalsAttach;
}

impl Grant for RunsControl {
    const SCOPE: Scope = Scope::RunsControl;
}

/// A handler's proof that the request may do what the scope `G` allows: it
/// carries the person token, or the token of a paired browser extension
/// that the person granted the scope, which it names. The use of a
/// browser token is recorded.
pub(crate) struct Authorized<G> {
    /// The extension whose token it carries; none for the person token.
    pub(crate) extension: Option<BrowserExtension>,
    grant: PhantomData<fn() -> G>,
}

impl<S, G> FromRequestParts<S> for Authorized<G>
where
    Arc<Pinrail>: FromRef<S>,
    S: Send + Sync,
    G: Grant,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Response> {
        let app = Arc::<Pinrail>::from_ref(state);
        if has_person_token(&parts.headers, &app.config().person_token) {
            return Ok(Authorized {
                extension: None,
                grant: PhantomData,
            });
        }
        let scope = G::SCOPE.name();
        match browser_extension(&app, &parts.headers) {
            Some(extension) if extension.scopes.iter().any(|s| s == scope) => Ok(Authorized {
                extension: Some(extension),
                grant: PhantomData,
            }),
            Some(_) => Err(refuse(
                StatusCode::FORBIDDEN,
                "scope",
                format!("this browser extension was not granted {scope}"),
            )),
            None => Err(unauthorized()),
        }
    }
}

/// A handler's proof that a paired browser extension made the request, with
/// a token that the person granted the scope `G`: the extension, for what
/// only an extension does. The use of its token is recorded.
pub(crate) struct Paired<G>(pub BrowserExtension, pub PhantomData<fn() -> G>);

impl<S, G> FromRequestParts<S> for Paired<G>
where
    Arc<Pinrail>: FromRef<S>,
    S: Send + Sync,
    G: Grant,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Response> {
        let app = Arc::<Pinrail>::from_ref(state);
        let scope = G::SCOPE.name();
        match browser_extension(&app, &parts.headers) {
            Some(extension) if extension.scopes.iter().any(|s| s == scope) => {
                Ok(Paired(extension, PhantomData))
            }
            Some(_) => Err(refuse(
                StatusCode::FORBIDDEN,
                "scope",
                format!("this browser extension was not granted {scope}"),
            )),
            None => Err(refuse(
                StatusCode::UNAUTHORIZED,
                "browser_token",
                "this browser extension is not paired with Pinrail".into(),
            )),
        }
    }
}

/// The paired extension whose browser token `Authorization` carries, when
/// the request comes from no other origin than the extension's.
fn browser_extension(app: &Pinrail, headers: &HeaderMap) -> Option<BrowserExtension> {
    let token = bearer(headers)?;
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    app.browser()
        .authorize(token, origin, chrono::Utc::now())
        .unwrap_or_else(|error| {
            tracing::warn!("a browser token could not be checked: {error:?}");
            None
        })
}

/// The token of `Authorization: Bearer <token>`.
fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
}

/// A handler's proof that the person made the request: it carries the
/// person token. For what only the person does, such as sending an agent a
/// message or changing settings.
pub(crate) struct Person;

impl<S> FromRequestParts<S> for Person
where
    Arc<Pinrail>: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Response> {
        let app = Arc::<Pinrail>::from_ref(state);
        if has_person_token(&parts.headers, &app.config().person_token) {
            Ok(Person)
        } else {
            Err(unauthorized())
        }
    }
}

/// Whether `Authorization` is `Bearer <token>`, compared in constant time.
fn has_person_token(headers: &HeaderMap, token: &str) -> bool {
    let Some(given) = bearer(headers) else {
        return false;
    };
    let (given, token) = (given.as_bytes(), token.as_bytes());
    given.len() == token.len()
        && !token.is_empty()
        && given
            .iter()
            .zip(token)
            .fold(0, |diff, (a, b)| diff | (a ^ b))
            == 0
}

fn unauthorized() -> Response {
    refuse(
        StatusCode::UNAUTHORIZED,
        "person_token",
        "only the person can do this, from the Pinrail app".into(),
    )
}

/// Says in JSON, as every other refusal does, that a body was over
/// [`JSON_LIMIT`]. The limit itself is axum's `DefaultBodyLimit`, which
/// answers 413 in plain text from inside the extractor.
pub(crate) async fn body_limit(request: Request, next: Next) -> Response {
    let length = request
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok());
    let response = next.run(request).await;
    // a 413 a handler answered itself is already in JSON
    let plain = !response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(is_json);
    if response.status() != StatusCode::PAYLOAD_TOO_LARGE || !plain {
        return response;
    }
    let sent = length
        .map(|n| format!("the body is {}; ", megabytes(n)))
        .unwrap_or_default();
    refuse(
        StatusCode::PAYLOAD_TOO_LARGE,
        "too_large",
        format!("{sent}the limit is {}", megabytes(JSON_LIMIT)),
    )
}

pub(crate) fn megabytes(bytes: usize) -> String {
    let mb = bytes as f64 / (1024.0 * 1024.0);
    if mb.fract() == 0.0 {
        format!("{mb:.0} MB")
    } else {
        format!("{mb:.1} MB")
    }
}

/// `application/json`, with or without parameters such as a charset.
fn is_json(value: &str) -> bool {
    value
        .split(';')
        .next()
        .is_some_and(|essence| essence.trim().eq_ignore_ascii_case("application/json"))
}

/// `host` or `host:port`, with the host one of [`LOOPBACK`].
fn is_loopback(value: &str) -> bool {
    let name = match value.rsplit_once(':') {
        // `[::1]` alone has colons inside the brackets and no port
        Some((name, port)) if !name.is_empty() && !port.contains(']') => {
            // a port is digits and nothing else, since a bundle's CSP
            // repeats the Host it was asked with
            if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                return false;
            }
            name
        }
        _ => value,
    };
    LOOPBACK.iter().any(|l| name.eq_ignore_ascii_case(l))
}

/// A refusal in the shape every API error has.
pub(crate) fn refuse(status: StatusCode, kind: &str, message: String) -> Response {
    (
        status,
        Json(json!({ "error": kind, "message": message, "violations": [] })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_read_in_megabytes() {
        assert_eq!(megabytes(JSON_LIMIT), "4 MB");
        assert_eq!(megabytes(3 * 1024 * 1024 + 300 * 1024), "3.3 MB");
    }

    #[test]
    fn json_with_or_without_parameters() {
        for ok in [
            "application/json",
            "application/json; charset=utf-8",
            "Application/JSON",
        ] {
            assert!(is_json(ok), "{ok}");
        }
        for bad in [
            "text/plain",
            "application/x-www-form-urlencoded",
            "multipart/form-data; boundary=x",
            "application/jsonp",
            "",
        ] {
            assert!(!is_json(bad), "{bad}");
        }
    }

    #[test]
    fn loopback_names_with_or_without_a_port() {
        for ok in [
            "127.0.0.1",
            "127.0.0.1:4747",
            "localhost:4747",
            "LOCALHOST",
            "[::1]",
            "[::1]:4747",
        ] {
            assert!(is_loopback(ok), "{ok}");
        }
        for bad in [
            "evil.example",
            "evil.example:4747",
            "127.0.0.1.evil.example:4747",
            "localhost.evil.example",
            "0.0.0.0:4747",
            "[::2]:4747",
            "",
            // the port is digits: the Host is copied into a bundle's CSP
            "127.0.0.1:1 * 'unsafe-eval'",
            "127.0.0.1:",
            "localhost:47x",
            "[::1]:",
        ] {
            assert!(!is_loopback(bad), "{bad}");
        }
    }
}
