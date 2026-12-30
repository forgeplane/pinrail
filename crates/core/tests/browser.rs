//! Browser extensions: pairing one, what its token allows, what the API
//! refuses an extension, and removing one.

use crate::common;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use chrono::Utc;
use common::{App, app};
use http_body_util::BodyExt;
use pinrail_core::events::Notice;
use serde_json::{Value, json};
use tower::ServiceExt;

/// The origin of the extension that pairs, and of another one.
const CHROME: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const FIREFOX: &str = "moz-extension://0d8a1f0e-6f0c-4c1b-9f43-2f0a5b7c9d1e";

/// The secret the extension keeps, as it presents it.
const SECRET: &str = "5ec2e75ec2e75ec2e75ec2e75ec2e75ec2e75ec2e75ec2e75ec2e75ec2e75ec2";

/// A request with these headers, and its answer as JSON.
async fn send(
    router: &Router,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header("host", "127.0.0.1:4747");
    if !headers.iter().any(|(name, _)| *name == "content-type") {
        request = request.header("content-type", "application/json");
    }
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let body = body.map_or_else(Body::empty, |b| Body::from(b.to_string()));
    let response = router
        .clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// What an extension sends to be paired, asking for these scopes.
fn asking(scopes: &[&str]) -> Value {
    json!({
        "name": "Pinrail",
        "browser": "Chrome",
        "scopes": scopes,
        "secret_digest": pinrail_core::runtime::digest(SECRET),
    })
}

/// Starts a pairing from `origin` and answers it.
async fn request_pairing(app: &App, origin: &str, scopes: &[&str]) -> Value {
    let (status, pairing) = send(
        &app.router,
        "POST",
        "/api/v1/browser/pairings",
        &[("origin", origin)],
        Some(asking(scopes)),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{pairing}");
    pairing
}

/// The extension's wait for the pairing, for `timeout` seconds at most.
async fn wait(
    router: &Router,
    origin: &str,
    id: &str,
    secret: &str,
    timeout: u64,
) -> (StatusCode, Value) {
    send(
        router,
        "GET",
        &format!("/api/v1/browser/pairings/{id}/wait?timeout={timeout}"),
        &[
            ("origin", origin),
            ("authorization", &format!("Bearer {secret}")),
        ],
        None,
    )
    .await
}

/// The person's approval of the pairing with these scopes.
async fn approve(app: &App, id: &str, scopes: &[&str]) -> (StatusCode, Value) {
    common::call(
        app,
        "POST",
        &format!("/api/v1/browser/pairings/{id}/approve"),
        Some(json!({ "scopes": scopes })),
    )
    .await
}

async fn deny(app: &App, id: &str) -> StatusCode {
    let path = format!("/api/v1/browser/pairings/{id}/deny");
    common::call(app, "POST", &path, None).await.0
}

/// Pairs the extension at `origin` with these scopes, and answers its
/// token and its id.
async fn pair(app: &App, origin: &str, scopes: &[&str]) -> (String, String) {
    let pairing = request_pairing(app, origin, scopes).await;
    let id = pairing["id"].as_str().unwrap();
    let (status, _) = approve(app, id, scopes).await;
    assert_eq!(status, StatusCode::CREATED);
    let (_, paired) = wait(&app.router, origin, id, SECRET, 0).await;
    (
        paired["token"].as_str().unwrap().to_string(),
        paired["extension"]["id"].as_str().unwrap().to_string(),
    )
}

async fn extensions(app: &App) -> Vec<Value> {
    let (status, listed) = common::call(app, "GET", "/api/v1/browser/extensions", None).await;
    assert_eq!(status, StatusCode::OK);
    listed["extensions"].as_array().unwrap().clone()
}

#[tokio::test]
async fn an_approved_extension_collects_its_token_once() {
    let app = app();
    let pairing = request_pairing(&app, CHROME, &["sessions:read", "sessions:message"]).await;
    let id = pairing["id"].as_str().unwrap();
    let code = pairing["code"].as_str().unwrap();
    assert_eq!(code.len(), 6, "{code}");
    assert!(code.bytes().all(|b| b.is_ascii_alphanumeric()), "{code}");
    let expires = pinrail_core::reviews::parse_datetime(pairing["expires_at"].as_str().unwrap());
    let left = expires.unwrap() - Utc::now();
    assert!(left > chrono::Duration::seconds(110) && left <= chrono::Duration::seconds(120));

    // nothing to collect until the person answers
    let (status, _) = wait(&app.router, CHROME, id, SECRET, 0).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(extensions(&app).await.is_empty());

    let (status, extension) = approve(&app, id, &["sessions:read"]).await;
    assert_eq!(status, StatusCode::CREATED, "{extension}");
    assert_eq!(extension["name"], "Pinrail");
    assert_eq!(extension["browser"], "Chrome");
    assert_eq!(extension["origin"], CHROME);
    assert_eq!(extension["scopes"], json!(["sessions:read"]));

    let (status, paired) = wait(&app.router, CHROME, id, SECRET, 0).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(paired["state"], "approved");
    assert_eq!(paired["extension"], extension);
    let token = paired["token"].as_str().unwrap();
    assert_eq!(token.len(), 64);

    // the token is handed over once
    let (status, _) = wait(&app.router, CHROME, id, SECRET, 0).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // the list shows the extension, and never its token
    let listed = extensions(&app).await;
    assert_eq!(listed, [extension]);
    let stored = std::fs::read(app.state.config().db_path()).unwrap();
    assert!(!String::from_utf8_lossy(&stored).contains(token));
}

#[tokio::test]
async fn a_waiting_extension_is_answered_when_the_person_approves() {
    let app = app();
    let pairing = request_pairing(&app, CHROME, &["sessions:read"]).await;
    let id = pairing["id"].as_str().unwrap().to_string();
    let waiting = tokio::spawn({
        let (router, id) = (app.router.clone(), id.clone());
        async move { wait(&router, CHROME, &id, SECRET, 30).await }
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(!waiting.is_finished());

    approve(&app, &id, &["sessions:read"]).await;
    let (status, paired) = tokio::time::timeout(std::time::Duration::from_secs(5), waiting)
        .await
        .expect("the wait was not answered")
        .unwrap();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(paired["state"], "approved");
}

#[tokio::test]
async fn a_denied_pairing_gives_no_token() {
    let app = app();
    let pairing = request_pairing(&app, CHROME, &["sessions:read"]).await;
    let id = pairing["id"].as_str().unwrap();
    assert_eq!(deny(&app, id).await, StatusCode::NO_CONTENT);

    // the answer stands
    let (status, _) = approve(&app, id, &["sessions:read"]).await;
    assert_eq!(status, StatusCode::CONFLICT);

    let (status, paired) = wait(&app.router, CHROME, id, SECRET, 0).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(paired, json!({ "state": "denied" }));
    assert!(extensions(&app).await.is_empty());
}

#[tokio::test]
async fn an_expired_pairing_can_be_neither_approved_nor_collected() {
    let app = app();
    let pairing = request_pairing(&app, CHROME, &["sessions:read"]).await;
    let id = pairing["id"].as_str().unwrap().to_string();
    let waiting = tokio::spawn({
        let (router, id) = (app.router.clone(), id.clone());
        async move { wait(&router, CHROME, &id, SECRET, 30).await }
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;

    // a minute before it expires, it still waits
    app.state
        .browser()
        .sweep(Utc::now() + chrono::Duration::seconds(60));
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(!waiting.is_finished());

    app.state
        .browser()
        .sweep(Utc::now() + chrono::Duration::seconds(121));
    let (status, _) = tokio::time::timeout(std::time::Duration::from_secs(5), waiting)
        .await
        .expect("the wait was not answered")
        .unwrap();
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = approve(&app, &id, &["sessions:read"]).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(deny(&app, &id).await, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn at_most_three_pairings_wait_at_once() {
    let app = app();
    let mut ids = Vec::new();
    for _ in 0..3 {
        let pairing = request_pairing(&app, CHROME, &["sessions:read"]).await;
        ids.push(pairing["id"].as_str().unwrap().to_string());
    }
    let fourth = || {
        send(
            &app.router,
            "POST",
            "/api/v1/browser/pairings",
            &[("origin", FIREFOX)],
            Some(asking(&["sessions:read"])),
        )
    };
    let (status, refused) = fourth().await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(refused["error"], "too_many_pairings");

    // an answered pairing no longer waits
    deny(&app, &ids[0]).await;
    let (status, _) = fourth().await;
    assert_eq!(status, StatusCode::CREATED);
}

#[tokio::test]
async fn only_the_holder_of_the_secret_collects_the_token() {
    let app = app();
    let pairing = request_pairing(&app, CHROME, &["sessions:read"]).await;
    let id = pairing["id"].as_str().unwrap();
    approve(&app, id, &["sessions:read"]).await;

    let (status, refused) = wait(&app.router, CHROME, id, &"0".repeat(64), 0).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(refused["error"], "pairing_secret");
    assert_eq!(refused.get("token"), None);
    // without any secret
    let path = format!("/api/v1/browser/pairings/{id}/wait?timeout=0");
    let (status, _) = send(&app.router, "GET", &path, &[("origin", CHROME)], None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    // the pairing code is not the secret
    let code = pairing["code"].as_str().unwrap();
    let (status, _) = wait(&app.router, CHROME, id, code, 0).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // the token still waits for its extension
    let (status, paired) = wait(&app.router, CHROME, id, SECRET, 0).await;
    assert_eq!(status, StatusCode::OK);
    assert!(paired["token"].is_string());
}

#[tokio::test]
async fn the_person_grants_only_scopes_the_extension_asked_for() {
    let app = app();
    let pairing = request_pairing(&app, CHROME, &["sessions:read", "terminals:attach"]).await;
    let id = pairing["id"].as_str().unwrap();
    // in the order the scopes are documented in, each once
    assert_eq!(
        pairing["scopes"],
        json!(["sessions:read", "terminals:attach"])
    );

    let (status, refused) = approve(&app, id, &["sessions:read", "runs:control"]).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(refused["violations"][0]["path"], "/scopes");
    let (status, _) = approve(&app, id, &["settings:write"]).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    // a refused approval leaves the pairing waiting
    let (status, extension) = approve(&app, id, &["terminals:attach"]).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(extension["scopes"], json!(["terminals:attach"]));
}

#[tokio::test]
async fn a_pairing_request_names_the_extension_and_known_scopes() {
    let app = app();
    let post = |origin: Option<&'static str>, body: Value| {
        let router = app.router.clone();
        async move {
            let headers: Vec<(&str, &str)> = origin.map(|o| ("origin", o)).into_iter().collect();
            send(
                &router,
                "POST",
                "/api/v1/browser/pairings",
                &headers,
                Some(body),
            )
            .await
        }
    };
    // a program, or a web page, is not an extension
    for origin in [None, Some("https://example.com")] {
        let (status, refused) = post(origin, asking(&["sessions:read"])).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{origin:?}");
        assert_eq!(refused["error"], "extension_origin");
    }

    let (status, refused) = post(
        Some(CHROME),
        json!({ "name": " ", "scopes": ["sessions:read", "everything"], "secret_digest": "abc" }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let paths: Vec<&str> = refused["violations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["path"].as_str().unwrap())
        .collect();
    assert_eq!(
        paths,
        ["/name", "/browser", "/scopes/1", "/secret_digest"],
        "{refused}"
    );
    let (status, _) = post(Some(CHROME), asking(&[])).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn removing_an_extension_takes_it_off_the_list() {
    let app = app();
    let (_, chrome) = pair(&app, CHROME, &["sessions:read"]).await;
    let (_, firefox) = pair(&app, FIREFOX, &["sessions:read"]).await;
    assert_eq!(extensions(&app).await.len(), 2);

    let path = format!("/api/v1/browser/extensions/{chrome}");
    let (status, _) = common::call(&app, "DELETE", &path, None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let listed = extensions(&app).await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["id"], firefox.as_str());

    let (status, _) = common::call(&app, "DELETE", &path, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn pairing_again_replaces_the_extensions_earlier_token() {
    let app = app();
    let (_, first) = pair(&app, CHROME, &["sessions:read"]).await;
    let (_, second) = pair(&app, CHROME, &["sessions:read", "sessions:message"]).await;
    assert_ne!(first, second);
    let listed = extensions(&app).await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["id"], second.as_str());
}

#[tokio::test]
async fn only_the_person_answers_pairings_and_manages_extensions() {
    let app = app();
    let pairing = request_pairing(&app, CHROME, &["sessions:read"]).await;
    let id = pairing["id"].as_str().unwrap();
    for (method, path) in [
        ("POST", format!("/api/v1/browser/pairings/{id}/approve")),
        ("POST", format!("/api/v1/browser/pairings/{id}/deny")),
        ("GET", "/api/v1/browser/extensions".to_string()),
        ("DELETE", "/api/v1/browser/extensions/bx_1".to_string()),
    ] {
        let body = json!({ "scopes": ["sessions:read"] });
        let (status, _) = send(&app.router, method, &path, &[], Some(body)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {path}");
    }
    // the pairing still waits
    let (status, _) = wait(&app.router, CHROME, id, SECRET, 0).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

/// A request from the extension at `origin` with this browser token.
async fn send_as(
    app: &App,
    origin: &str,
    token: Option<&str>,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let bearer = token.map(|token| format!("Bearer {token}"));
    let mut headers = vec![("origin", origin)];
    if let Some(bearer) = &bearer {
        headers.push(("authorization", bearer));
    }
    send(&app.router, method, path, &headers, body).await
}

/// A session, as the agent names it by its own id.
const SESSION: &str = "/api/v1/sessions/claude-code/s-1";

/// Starts the session, as its agent's first status does, and answers its
/// path by Pinrail's id, as the person's routes name it.
async fn start_session(app: &App) -> String {
    let path = format!("{SESSION}/status");
    let body = Some(json!({"text": "Working"}));
    let (status, _) = send(&app.router, "POST", &path, &[], body).await;
    assert_eq!(status, StatusCode::OK);
    format!(
        "/api/v1/sessions/claude-code/{}",
        common::sid(app, "claude-code", "s-1")
    )
}

/// A message for the agent.
fn text() -> Option<Value> {
    Some(json!({"text": "Use the blue button"}))
}

#[tokio::test]
async fn an_unpaired_extension_reaches_only_the_pairing_routes() {
    let app = app();
    let person = app.state.config().person_token.clone();
    for (method, path) in [
        ("GET", "/api/v1/reviews"),
        ("GET", "/api/v1/info"),
        ("GET", "/api/v1/events"),
        ("POST", "/api/v1/reviews"),
        ("POST", "/api/v1/sessions/claude-code/s-1/status"),
        ("GET", "/api/v1/browser/extensions"),
        ("POST", "/api/v1/browser/pairings/bp_1/approve"),
    ] {
        for origin in [CHROME, FIREFOX] {
            // even with the person token, which an extension never holds
            let (status, refused) =
                send_as(&app, origin, Some(&person), method, path, Some(json!({}))).await;
            assert_eq!(
                status,
                StatusCode::FORBIDDEN,
                "{method} {path} from {origin}"
            );
            assert_eq!(refused["error"], "unpaired_extension");
        }
    }
    // a web page's origin is not an extension's: the other guards judge it
    let page = [("origin", "https://chrome-extension.example")];
    let (status, _) = send(&app.router, "GET", "/api/v1/info", &page, None).await;
    assert_eq!(status, StatusCode::OK);

    let pairing = request_pairing(&app, CHROME, &["sessions:read"]).await;
    let id = pairing["id"].as_str().unwrap();
    let (status, _) = wait(&app.router, CHROME, id, SECRET, 0).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    // once paired, it reads; the other extension still does not
    approve(&app, id, &["sessions:read"]).await;
    let (status, _) = send_as(&app, CHROME, None, "GET", "/api/v1/reviews", None).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = send_as(&app, FIREFOX, None, "GET", "/api/v1/reviews", None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_paired_extension_writes_only_with_its_browser_token() {
    let app = app();
    let (chrome, _) = pair(&app, CHROME, &["sessions:read"]).await;
    let (firefox, _) = pair(&app, FIREFOX, &["sessions:read"]).await;
    let person = app.state.config().person_token.clone();
    // a write that a program makes without any token
    let path = format!("{SESSION}/status");
    let body = || Some(json!({"text": "Working"}));

    for token in [None, Some("nope"), Some(&person), Some(&firefox)] {
        let (status, refused) = send_as(&app, CHROME, token, "POST", &path, body()).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{token:?}");
        assert_eq!(refused["error"], "browser_token");
    }
    // with its token, it still writes only to the routes made for browsers
    let (status, refused) = send_as(&app, CHROME, Some(&chrome), "POST", &path, body()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(refused["error"], "browser_not_allowed");

    // reading needs no token, as from the app's window
    let (status, _) = send_as(&app, CHROME, None, "GET", "/api/v1/sessions", None).await;
    assert_eq!(status, StatusCode::OK);
    // and it can always pair again, as after losing its token
    request_pairing(&app, CHROME, &["sessions:read"]).await;
}

#[tokio::test]
async fn a_browser_token_allows_only_the_scopes_granted() {
    let app = app();
    let session = start_session(&app).await;
    let (reader, _) = pair(&app, CHROME, &["sessions:read"]).await;
    let scopes = ["sessions:message", "sessions:files", "browser:link"];
    let (writer, _) = pair(&app, FIREFOX, &scopes).await;
    let messages = format!("{session}/messages");

    let (status, refused) = send_as(&app, CHROME, Some(&reader), "POST", &messages, text()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(refused["error"], "scope");
    let said = refused["message"].as_str().unwrap();
    assert!(said.contains("sessions:message"), "{said}");

    let (status, message) = send_as(&app, FIREFOX, Some(&writer), "POST", &messages, text()).await;
    assert_eq!(status, StatusCode::CREATED, "{message}");
    let message = format!("{messages}/{}", message["id"]);
    // retyping is allowed: the message waits in the Queue, as Pinrail does
    // not run this session
    let retype = format!("{message}/type");
    let (status, _) = send_as(&app, CHROME, Some(&reader), "POST", &retype, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = send_as(&app, FIREFOX, Some(&writer), "POST", &retype, None).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let (status, _) = send_as(&app, CHROME, Some(&reader), "DELETE", &message, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = send_as(&app, FIREFOX, Some(&writer), "DELETE", &message, None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    // a session file
    let file = format!("{session}/files/shot.png");
    for (origin, token, expected) in [
        (CHROME, &reader, StatusCode::FORBIDDEN),
        (FIREFOX, &writer, StatusCode::CREATED),
    ] {
        let bearer = format!("Bearer {token}");
        let headers = [
            ("origin", origin),
            ("authorization", bearer.as_str()),
            ("content-type", "application/octet-stream"),
        ];
        let (status, _) = send(&app.router, "PUT", &file, &headers, Some(json!("png"))).await;
        assert_eq!(status, expected, "{origin}");
    }

    // what only the person does stays the person's, whatever the scopes:
    // a write the guard refuses to every browser, a read that needs the
    // person token
    for (method, path, expected, error) in [
        (
            "PATCH",
            "/api/v1/settings".to_string(),
            StatusCode::FORBIDDEN,
            "browser_not_allowed",
        ),
        (
            "PUT",
            format!("{session}/archive"),
            StatusCode::FORBIDDEN,
            "browser_not_allowed",
        ),
        (
            "GET",
            "/api/v1/browser/extensions".to_string(),
            StatusCode::UNAUTHORIZED,
            "person_token",
        ),
    ] {
        let body = Some(json!({}));
        let (status, refused) = send_as(&app, FIREFOX, Some(&writer), method, &path, body).await;
        assert_eq!(status, expected, "{method} {path}");
        assert_eq!(refused["error"], error);
    }
}

#[cfg(unix)]
#[tokio::test]
async fn reading_a_runs_output_and_screen_needs_the_scope_to_read_sessions() {
    let app = app();
    let (reader, _) = pair(&app, CHROME, &["sessions:read"]).await;
    let (writer, _) = pair(&app, FIREFOX, &["sessions:message"]).await;
    for path in ["/api/v1/runs/run_1/output", "/api/v1/runs/run_1/screen"] {
        let (status, _) = send_as(&app, CHROME, None, "GET", path, None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{path}");
        let (status, refused) = send_as(&app, FIREFOX, Some(&writer), "GET", path, None).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{path}");
        assert_eq!(refused["error"], "scope");
        // allowed: there is no such run to read
        let (status, _) = send_as(&app, CHROME, Some(&reader), "GET", path, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
        // the person reads it as before
        let (status, _) = common::call(&app, "GET", path, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
    }
}

#[tokio::test]
async fn a_removed_extensions_token_and_origin_are_refused() {
    let app = app();
    let session = start_session(&app).await;
    let (token, id) = pair(&app, CHROME, &["sessions:message"]).await;
    let messages = format!("{session}/messages");
    let (status, _) = send_as(&app, CHROME, Some(&token), "POST", &messages, text()).await;
    assert_eq!(status, StatusCode::CREATED);

    let path = format!("/api/v1/browser/extensions/{id}");
    common::call(&app, "DELETE", &path, None).await;

    // from the extension, which is unpaired again
    let (status, refused) = send_as(&app, CHROME, Some(&token), "POST", &messages, text()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(refused["error"], "unpaired_extension");
    let (status, _) = send_as(&app, CHROME, None, "GET", "/api/v1/sessions", None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // and from a program that kept the token
    let bearer = format!("Bearer {token}");
    let headers = [("authorization", bearer.as_str())];
    let (status, _) = send(&app.router, "POST", &messages, &headers, text()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_browser_token_works_only_from_its_extensions_origin() {
    let app = app();
    let session = start_session(&app).await;
    let (chrome, _) = pair(&app, CHROME, &["sessions:message"]).await;
    pair(&app, FIREFOX, &["sessions:read"]).await;
    let messages = format!("{session}/messages");

    let (status, _) = send_as(&app, FIREFOX, Some(&chrome), "POST", &messages, text()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = send_as(&app, CHROME, Some(&chrome), "POST", &messages, text()).await;
    assert_eq!(status, StatusCode::CREATED);
}

#[tokio::test]
async fn the_use_of_a_browser_token_is_recorded() {
    let app = app();
    let session = start_session(&app).await;
    let (token, _) = pair(&app, CHROME, &["sessions:message"]).await;
    assert_eq!(extensions(&app).await[0]["last_used_at"], Value::Null);

    let before = Utc::now();
    let messages = format!("{session}/messages");
    send_as(&app, CHROME, Some(&token), "POST", &messages, text()).await;
    let listed = extensions(&app).await;
    let used = pinrail_core::reviews::parse_datetime(listed[0]["last_used_at"].as_str().unwrap());
    assert!(used.unwrap() >= before - chrono::Duration::seconds(1));
}

/// The origin that a preflight for `path` from `origin` is allowed, if any.
async fn preflight(app: &App, origin: &str, path: &str) -> Option<String> {
    let request = Request::builder()
        .method("OPTIONS")
        .uri(path)
        .header("host", "127.0.0.1:4747")
        .header("origin", origin)
        .header("access-control-request-method", "POST")
        .header(
            "access-control-request-headers",
            "authorization,content-type",
        )
        .body(Body::empty())
        .unwrap();
    let response = app.router.clone().oneshot(request).await.unwrap();
    response
        .headers()
        .get("access-control-allow-origin")
        .map(|v| v.to_str().unwrap().to_string())
}

#[tokio::test]
async fn cross_origin_requests_are_answered_for_paired_extensions() {
    let app = app();
    let messages = format!("{SESSION}/messages");
    assert_eq!(preflight(&app, CHROME, &messages).await, None);
    // any extension may ask to be paired, and wait for the answer
    let pairings = "/api/v1/browser/pairings";
    let allowed = Some(CHROME.to_string());
    assert_eq!(preflight(&app, CHROME, pairings).await, allowed);
    let waiting = format!("{pairings}/bp_1/wait");
    assert_eq!(preflight(&app, CHROME, &waiting).await, allowed);
    let approving = format!("{pairings}/bp_1/approve");
    assert_eq!(preflight(&app, CHROME, &approving).await, None);
    // a web page may not
    assert_eq!(
        preflight(&app, "https://evil.example", pairings).await,
        None
    );

    let (_, id) = pair(&app, CHROME, &["sessions:message"]).await;
    assert_eq!(preflight(&app, CHROME, &messages).await, allowed);
    assert_eq!(preflight(&app, FIREFOX, &messages).await, None);
    // the app's window, as before
    let shell = "tauri://localhost";
    assert_eq!(
        preflight(&app, shell, &messages).await.as_deref(),
        Some(shell)
    );

    let path = format!("/api/v1/browser/extensions/{id}");
    common::call(&app, "DELETE", &path, None).await;
    assert_eq!(preflight(&app, CHROME, &messages).await, None);
}

/// The browser notices published since the last look: each one's kind,
/// and the state of the pairing it is about.
fn heard(notices: &mut tokio::sync::broadcast::Receiver<Notice>) -> Vec<(String, Value)> {
    let mut heard = Vec::new();
    while let Ok(notice) = notices.try_recv() {
        if notice.kind.starts_with("browser_") {
            let state = notice.pairing.map_or(Value::Null, |p| p["state"].clone());
            heard.push((notice.kind, state));
        }
    }
    heard
}

fn pairing_notice(state: &str) -> (String, Value) {
    ("browser_pairing".to_string(), json!(state))
}

fn extensions_notice() -> (String, Value) {
    ("browser_extensions_changed".to_string(), Value::Null)
}

#[tokio::test]
async fn the_app_hears_of_each_pairing_and_how_it_ends() {
    let app = app();
    let mut notices = app.state.events().subscribe();

    // the notice carries what the app shows the person
    let pairing = request_pairing(&app, CHROME, &["sessions:read"]).await;
    let notice = notices.try_recv().unwrap();
    assert_eq!(notice.kind, "browser_pairing");
    assert_eq!(notice.pairing, Some(pairing.clone()));
    assert_eq!(pairing["state"], "pending");
    assert!(pairing.get("secret_digest").is_none());

    let id = pairing["id"].as_str().unwrap();
    approve(&app, id, &["sessions:read"]).await;
    assert_eq!(
        heard(&mut notices),
        [pairing_notice("approved"), extensions_notice()]
    );

    let pairing = request_pairing(&app, FIREFOX, &["sessions:read"]).await;
    deny(&app, pairing["id"].as_str().unwrap()).await;
    assert_eq!(
        heard(&mut notices),
        [pairing_notice("pending"), pairing_notice("denied")]
    );

    // an answered pairing that expires uncollected is not news
    request_pairing(&app, FIREFOX, &["sessions:read"]).await;
    app.state
        .browser()
        .sweep(Utc::now() + chrono::Duration::seconds(121));
    assert_eq!(
        heard(&mut notices),
        [pairing_notice("pending"), pairing_notice("expired")]
    );

    // a client that was away reads the same notices
    let replayed: Vec<Value> = app
        .state
        .events()
        .after(0, 1000)
        .unwrap()
        .into_iter()
        .filter(|notice| notice.kind == "browser_pairing")
        .map(|notice| notice.pairing.unwrap()["state"].clone())
        .collect();
    assert_eq!(
        replayed,
        [
            "pending", "approved", "pending", "denied", "pending", "expired"
        ]
    );
}

#[tokio::test]
async fn the_app_hears_when_an_extension_is_removed() {
    let app = app();
    let (_, id) = pair(&app, CHROME, &["sessions:read"]).await;
    let mut notices = app.state.events().subscribe();

    let path = format!("/api/v1/browser/extensions/{id}");
    common::call(&app, "DELETE", &path, None).await;
    assert_eq!(heard(&mut notices), [extensions_notice()]);
    // removing it again changes nothing
    common::call(&app, "DELETE", &path, None).await;
    assert_eq!(heard(&mut notices), []);
}

#[tokio::test]
async fn an_extension_reads_what_its_token_was_granted_until_it_is_removed() {
    let app = app();
    let (token, id) = pair(&app, CHROME, &["sessions:read", "terminals:attach"]).await;
    let path = "/api/v1/browser/extension";

    let (status, extension) = send_as(&app, CHROME, Some(&token), "GET", path, None).await;
    assert_eq!(status, StatusCode::OK, "{extension}");
    assert_eq!(extension["id"], id.as_str());
    assert_eq!(
        extension["scopes"],
        json!(["sessions:read", "terminals:attach"])
    );

    // a request without the extension's Origin, as Chrome sends its reads
    let bearer = format!("Bearer {token}");
    let headers = [("authorization", bearer.as_str())];
    let (status, _) = send(&app.router, "GET", path, &headers, None).await;
    assert_eq!(status, StatusCode::OK);

    common::call(
        &app,
        "DELETE",
        &format!("/api/v1/browser/extensions/{id}"),
        None,
    )
    .await;
    let (status, refused) = send(&app.router, "GET", path, &headers, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(refused["error"], "browser_token");
    let (status, _) = send(
        &app.router,
        "GET",
        path,
        &[("authorization", "Bearer pr_nothing")],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

/// A question the agent asks, and a review of the `list` plugin.
async fn waiting(app: &App) -> (String, String) {
    let question = json!({
        "kind": "question", "title": "Ship it?", "requested_by": "claude-code", "session": "s-1",
        "payload": {"questions": [{"id": "q1", "question": "Ship it?", "answer": "yes-no"}]}
    });
    let review = json!({
        "plugin": "list", "title": "MR !42", "origin": {"repo": "acme"}, "requested_by": "claude-code",
        "payload": {"groups": [{"title": "a.rs", "items": [{"id": 1, "title": "Rename it"}]}]}
    });
    let (_, question) = common::call(app, "POST", "/api/v1/reviews", Some(question)).await;
    let (status, review) = common::call(app, "POST", "/api/v1/reviews", Some(review)).await;
    assert_eq!(status, StatusCode::CREATED, "{review}");
    (
        question["id"].as_str().unwrap().to_string(),
        review["id"].as_str().unwrap().to_string(),
    )
}

#[tokio::test]
async fn a_paired_extension_writes_only_to_the_routes_meant_for_it() {
    let app = app();
    let (token, _) = pair(&app, CHROME, &["sessions:read", "sessions:message"]).await;
    let (_, review) = waiting(&app).await;
    let patch = Some(json!({"close_window": "quit"}));
    let (status, refused) = send_as(
        &app,
        CHROME,
        Some(&token),
        "PATCH",
        "/api/v1/settings",
        patch,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{refused}");
    assert_eq!(refused["error"], "browser_not_allowed");
    let discard = format!("/api/v1/reviews/{review}/discard");
    let (status, _) = send_as(
        &app,
        CHROME,
        Some(&token),
        "POST",
        &discard,
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn an_extension_answers_questions_only_when_granted_and_decides_no_review() {
    let app = app();
    let (question, review) = waiting(&app).await;
    let answer = Some(json!({"data": {"answers": [{"id": "q1", "yes": true}]}}));
    let decide = |id: &str| format!("/api/v1/reviews/{id}/decision");

    let (plain, _) = pair(&app, CHROME, &["sessions:read"]).await;
    let (status, refused) = send_as(
        &app,
        CHROME,
        Some(&plain),
        "POST",
        &decide(&question),
        answer.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(refused["error"], "scope");

    let (token, _) = pair(&app, CHROME, &["sessions:read", "questions:answer"]).await;
    let accept =
        Some(json!({"data": {"decisions": [{"id": 1, "action": "accept"}], "undecided": []}}));
    let (status, refused) =
        send_as(&app, CHROME, Some(&token), "POST", &decide(&review), accept).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{refused}");
    assert_eq!(refused["error"], "not_a_question");
    let (status, decided) = send_as(
        &app,
        CHROME,
        Some(&token),
        "POST",
        &decide(&question),
        answer,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{decided}");
    assert_eq!(decided["status"], "decided");
}

#[tokio::test]
async fn an_extension_starts_agents_and_adds_items_only_when_granted() {
    let app = app();
    let (plain, _) = pair(&app, CHROME, &["sessions:read"]).await;
    let start = Some(json!({"agent": "claude-code", "folder": "/tmp"}));
    let item = || Some(json!({"title": "Tidy the footer", "repo": "acme/app"}));

    let (status, refused) = send_as(
        &app,
        CHROME,
        Some(&plain),
        "POST",
        "/api/v1/runs",
        start.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{refused}");
    assert_eq!(refused["error"], "scope");
    let (status, refused) =
        send_as(&app, CHROME, Some(&plain), "POST", "/api/v1/items", item()).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{refused}");
    assert_eq!(refused["error"], "scope");

    let (token, _) = pair(
        &app,
        CHROME,
        &["sessions:read", "runs:control", "items:write"],
    )
    .await;
    // past the browser's checks: the test core runs no agents
    let (status, started) =
        send_as(&app, CHROME, Some(&token), "POST", "/api/v1/runs", start).await;
    assert!(
        ![StatusCode::UNAUTHORIZED, StatusCode::FORBIDDEN].contains(&status),
        "{status} {started}"
    );
    let (status, added) =
        send_as(&app, CHROME, Some(&token), "POST", "/api/v1/items", item()).await;
    assert_eq!(status, StatusCode::CREATED, "{added}");
}

#[tokio::test]
async fn an_extension_that_may_start_agents_lists_the_recent_folders() {
    let app = app();
    let path = "/api/v1/folders/recent";

    let (plain, _) = pair(&app, CHROME, &["sessions:read"]).await;
    let (status, refused) = send_as(&app, CHROME, Some(&plain), "GET", path, None).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{refused}");
    assert_eq!(refused["error"], "scope");

    let (token, _) = pair(&app, CHROME, &["sessions:read", "runs:control"]).await;
    let (status, body) = send_as(&app, CHROME, Some(&token), "GET", path, None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["folders"].is_array(), "{body}");
}

#[tokio::test]
async fn an_extension_that_may_start_agents_reads_the_hosts_they_can_start_on() {
    let app = app();
    let target = Some(json!({"target": "me@build.invalid", "name": "build-box"}));
    let (status, added) = common::call(&app, "POST", "/api/v1/hosts", target).await;
    assert_eq!(status, StatusCode::CREATED, "{added}");
    let host = added["id"].as_str().unwrap();
    let startable = "/api/v1/hosts/startable".to_string();
    let agents = format!("/api/v1/hosts/{host}/agents");
    let folders = format!("/api/v1/hosts/{host}/folders");

    let (plain, _) = pair(&app, CHROME, &["sessions:read"]).await;
    for path in [&startable, &agents, &folders] {
        let (status, refused) = send_as(&app, CHROME, Some(&plain), "GET", path, None).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{path} {refused}");
    }

    let (token, _) = pair(&app, CHROME, &["sessions:read", "runs:control"]).await;
    let (status, body) = send_as(&app, CHROME, Some(&token), "GET", &startable, None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["hosts"][0]["id"], "local", "{body}");
    assert_eq!(body["hosts"][0]["ready"], true, "{body}");
    assert_eq!(body["hosts"][1]["name"], "build-box", "{body}");
    assert_eq!(body["hosts"][1]["ready"], false, "{body}");
    // not how the host is reached
    assert!(!body.to_string().contains("build.invalid"), "{body}");
    // past the scope: the host is not connected
    for path in [&agents, &folders] {
        let (status, body) = send_as(&app, CHROME, Some(&token), "GET", path, None).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{path} {body}");
    }
    // the person's own list of hosts stays theirs
    let (status, _) = send_as(&app, CHROME, Some(&token), "GET", "/api/v1/hosts", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}
