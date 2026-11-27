//! Browser extensions: pairing one, the token it receives, and removing it.

mod common;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use chrono::Utc;
use common::{App, app};
use http_body_util::BodyExt;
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
        .header("host", "127.0.0.1:4747")
        .header("content-type", "application/json");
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
