//! The person token: what only the person may do, and what a request that
//! says it comes from the app's window must prove.

use crate::common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::app;
use http_body_util::BodyExt;
use serde_json::Value;
use tower::ServiceExt;

/// A request with the headers given, and the status it is answered with.
async fn send(
    app: &common::App,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header("host", "127.0.0.1:4747")
        .header("content-type", "application/json");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let response = app
        .router
        .clone()
        .oneshot(request.body(Body::from("{}")).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// The writes only the person makes, through the app's window: they need
/// the person token from whoever sends them. Every other write is open to
/// programs, which act as themselves.
const PERSON_ONLY: [(&str, &str); 81] = [
    ("PUT", "/api/v1/hosts/skill"),
    ("PUT", "/api/v1/hosts/{host}/agents/{agent}"),
    ("DELETE", "/api/v1/hosts/{host}/agents/{agent}"),
    ("DELETE", "/api/v1/hosts/{host}/devices/{device}"),
    ("POST", "/api/v1/hosts/pairings"),
    ("DELETE", "/api/v1/hosts/pairings/{pairing}"),
    ("PUT", "/api/v1/hosts/{host}/direct"),
    ("DELETE", "/api/v1/hosts/{host}/direct"),
    ("DELETE", "/api/v1/hosts/{host}/login"),
    ("POST", "/api/v1/hosts/{host}/install"),
    ("DELETE", "/api/v1/hosts/{host}/install"),
    ("POST", "/api/v1/hosts/{host}/check"),
    ("POST", "/api/v1/hosts/{host}/take-over"),
    ("POST", "/api/v1/hosts/{host}/pair-again"),
    ("POST", "/api/v1/hosts/{host}/reconnect"),
    ("POST", "/api/v1/hosts/{host}/login"),
    ("POST", "/api/v1/hosts"),
    ("POST", "/api/v1/hosts/try"),
    ("PATCH", "/api/v1/hosts/{host}"),
    ("DELETE", "/api/v1/hosts/{host}"),
    ("PATCH", "/api/v1/sessions/{agent}/{id}"),
    ("DELETE", "/api/v1/sessions/{agent}/{id}"),
    ("POST", "/api/v1/sessions/{agent}/{id}/messages"),
    ("POST", "/api/v1/sessions/{agent}/{id}/browser/picks"),
    ("POST", "/api/v1/sessions/{agent}/{id}/browser/recordings"),
    (
        "PATCH",
        "/api/v1/sessions/{agent}/{id}/browser/picks/{pick}",
    ),
    ("DELETE", "/api/v1/sessions/{agent}/{id}/messages/{message}"),
    ("PUT", "/api/v1/sessions/{agent}/{id}/archive"),
    ("DELETE", "/api/v1/sessions/{agent}/{id}/archive"),
    ("PUT", "/api/v1/sessions/{agent}/{id}/pin"),
    ("DELETE", "/api/v1/sessions/{agent}/{id}/pin"),
    ("PUT", "/api/v1/sessions/{agent}/{id}/repository"),
    ("PUT", "/api/v1/sessions/{agent}/{id}/seen"),
    ("DELETE", "/api/v1/sessions/{agent}/{id}/seen"),
    ("PATCH", "/api/v1/settings"),
    ("POST", "/api/v1/projects"),
    ("PATCH", "/api/v1/projects/{id}"),
    ("DELETE", "/api/v1/projects/{id}"),
    ("PUT", "/api/v1/projects/{id}/image"),
    ("DELETE", "/api/v1/projects/{id}/image"),
    ("PUT", "/api/v1/repos/{repo}/project"),
    ("PATCH", "/api/v1/repos/{repo}"),
    ("DELETE", "/api/v1/repos/{repo}"),
    ("POST", "/api/v1/workspaces"),
    ("PUT", "/api/v1/workspaces/order"),
    ("PATCH", "/api/v1/workspaces/{id}"),
    ("DELETE", "/api/v1/workspaces/{id}"),
    ("PUT", "/api/v1/projects/{id}/workspace"),
    ("POST", "/api/v1/repos/{repo}/merge"),
    ("DELETE", "/api/v1/repos/{repo}/merge"),
    ("POST", "/api/v1/repos/{repo}/keep"),
    ("PUT", "/api/v1/repos/{repo}/workspace"),
    ("POST", "/api/v1/themes"),
    ("PUT", "/api/v1/reviews/{id}/star"),
    ("DELETE", "/api/v1/reviews/{id}/star"),
    ("POST", "/api/v1/reviews/{id}/viewed"),
    ("POST", "/api/v1/runs"),
    ("POST", "/api/v1/runs/{run}/stop"),
    ("POST", "/api/v1/sessions/{agent}/{id}/resume"),
    ("DELETE", "/api/v1/runtime/restarted"),
    (
        "POST",
        "/api/v1/sessions/{agent}/{id}/messages/{message}/type",
    ),
    ("POST", "/api/v1/messages/{message}/withdraw"),
    ("POST", "/api/v1/shells"),
    ("DELETE", "/api/v1/shells/{terminal}"),
    ("POST", "/api/v1/terminals/{terminal}/tickets"),
    ("POST", "/api/v1/notifications/read"),
    ("POST", "/api/v1/notifications/done-read"),
    ("PUT", "/api/v1/sessions/{agent}/{id}/files/{name}"),
    ("PUT", "/api/v1/staged-files/{draft}/{name}"),
    ("PUT", "/api/v1/notifications/{id}/read"),
    ("DELETE", "/api/v1/notifications/{id}/read"),
    ("PUT", "/api/v1/notifications/{id}/done"),
    ("DELETE", "/api/v1/notifications/{id}/done"),
    ("PUT", "/api/v1/notifications/{id}/mute"),
    ("DELETE", "/api/v1/notifications/{id}/mute"),
    ("PUT", "/api/v1/notifications/of/mute"),
    ("DELETE", "/api/v1/notifications/of/mute"),
    ("POST", "/api/v1/browser/pairings/{id}/approve"),
    ("POST", "/api/v1/browser/pairings/{id}/deny"),
    ("DELETE", "/api/v1/browser/extensions/{id}"),
    ("DELETE", "/api/v1/sessions/{agent}/{id}/browser/tabs/{tab}"),
];

/// The writes only a paired browser extension makes, with its browser
/// token: the person's token does not do for them.
const EXTENSION_ONLY: [(&str, &str); 1] = [("POST", "/api/v1/browser/link/tickets")];

/// Every write route the API declares, as its method and path, read from
/// the router's source, so that a route added later is checked too.
fn write_routes() -> Vec<(String, String)> {
    let mut routes = Vec::new();
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/src/api");
    for entry in std::fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        let source = std::fs::read_to_string(&path).unwrap();
        let mut rest = source.as_str();
        while let Some(at) = rest.find(".route(") {
            // the call, up to its closing parenthesis
            let call = &rest[at + ".route(".len()..];
            let mut depth = 1;
            let end = call
                .char_indices()
                .find(|(_, c)| {
                    match c {
                        '(' => depth += 1,
                        ')' => depth -= 1,
                        _ => {}
                    }
                    depth == 0
                })
                .map(|(i, _)| i)
                .unwrap();
            let call = &call[..end];
            let path = call.split('"').nth(1).unwrap().to_string();
            for method in ["post", "put", "patch", "delete"] {
                let named = call
                    .match_indices(&format!("{method}("))
                    .any(|(i, _)| !call[..i].ends_with(|c: char| c.is_alphanumeric() || c == '_'));
                if named {
                    routes.push((method.to_uppercase(), path.clone()));
                }
            }
            rest = &rest[at + ".route(".len() + end..];
        }
    }
    routes.sort();
    routes
}

/// A path the route answers, with a value in each of its parameters.
fn concrete(path: &str) -> String {
    path.replace("{sha256}", &"0".repeat(64))
        .replace("{agent}", "claude-code")
        .replace("{repo}", "acme%2Fweb")
        .replace("{message}", "1")
        .split('/')
        .map(|part| match part.starts_with('{') {
            true => "x-1",
            false => part,
        })
        .collect::<Vec<_>>()
        .join("/")
}

#[tokio::test]
async fn every_write_needs_the_person_token_to_act_as_the_person() {
    let app = app();
    let token = app.state.config().person_token.clone();
    let bearer = format!("Bearer {token}");
    let window = [
        ("origin", "tauri://localhost"),
        ("authorization", bearer.as_str()),
    ];
    let forged = [("origin", "tauri://localhost")];
    let wrong = [
        ("origin", "tauri://localhost"),
        ("authorization", "Bearer nope"),
    ];
    let routes = write_routes();
    assert!(routes.len() > 40, "{routes:?}");
    // the list names routes that exist
    for (method, path) in PERSON_ONLY {
        assert!(
            routes.contains(&(method.to_string(), path.to_string())),
            "{method} {path} is no route"
        );
    }
    for (method, path) in &routes {
        let person_only = PERSON_ONLY.contains(&(method.as_str(), path.as_str()));
        let extension_only = EXTENSION_ONLY.contains(&(method.as_str(), path.as_str()));
        let at = concrete(path);
        // saying it is the window is never enough
        for headers in [&forged[..], &wrong[..]] {
            let (status, body) = send(&app, method, &at, headers).await;
            assert_eq!(
                status,
                StatusCode::UNAUTHORIZED,
                "{method} {path} {headers:?}"
            );
            assert_eq!(body["error"], "person_token", "{method} {path}");
        }
        let (status, body) = send(&app, method, &at, &window).await;
        assert_eq!(
            status == StatusCode::UNAUTHORIZED,
            extension_only,
            "{method} {path} from the window"
        );
        if extension_only {
            assert_eq!(body["error"], "browser_token", "{method} {path}");
        }
        // a program that acts as itself is refused only what the person
        // does, and what a paired extension does
        let (status, _) = send(&app, method, &at, &[("x-pinrail-client", "cli")]).await;
        assert_eq!(
            status == StatusCode::UNAUTHORIZED,
            person_only || extension_only,
            "{method} {path} from a program"
        );
    }

    // reading needs no token, from the window or anywhere
    for headers in [&[][..], &forged[..]] {
        let (status, _) = send(&app, "GET", "/api/v1/reviews", headers).await;
        assert_eq!(status, StatusCode::OK);
    }
}

#[tokio::test]
async fn each_core_has_a_token_of_its_own() {
    let (a, b) = (app(), app());
    let (a, b) = (
        &a.state.config().person_token,
        &b.state.config().person_token,
    );
    assert_eq!(a.len(), 64);
    assert_ne!(a, b);
}

/// The person token file, once it holds `token` or is gone.
async fn token_file_becomes(path: &std::path::Path, token: Option<&str>) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        let read = std::fs::read_to_string(path).ok();
        if read.as_deref() == token {
            return;
        }
        assert!(std::time::Instant::now() < deadline, "{read:?}");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn cli_control_still_applies_after_the_watcher_missed_notices() {
    let app = app();
    let config = app.state.config();
    let path = pinrail_core::person_token::path(config);
    pinrail_core::runtime::watch(app.state.clone());
    // the change is lost among more notices than the watcher keeps, as
    // nothing runs it until this test waits
    app.state
        .settings()
        .change(&serde_json::json!({"runtime": {"cli_control": true}}))
        .unwrap();
    for _ in 0..1000 {
        app.state
            .events()
            .publish(pinrail_core::events::Notice::new(
                0,
                "item_changed",
                &serde_json::json!({}),
            ));
    }
    token_file_becomes(&path, Some(&config.person_token)).await;
    // and the watcher goes on
    app.state
        .settings()
        .change(&serde_json::json!({"runtime": {"cli_control": false}}))
        .unwrap();
    token_file_becomes(&path, None).await;
}

#[tokio::test]
async fn the_cli_gets_the_person_token_only_while_cli_control_is_on() {
    let app = app();
    let config = app.state.config();
    let path = pinrail_core::person_token::path(config);
    pinrail_core::runtime::watch(app.state.clone());
    // off by default
    assert!(!path.exists());

    app.state
        .settings()
        .change(&serde_json::json!({"runtime": {"cli_control": true}}))
        .unwrap();
    token_file_becomes(&path, Some(&config.person_token)).await;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
    #[cfg(windows)]
    common::owner_only(&path).unwrap();

    app.state
        .settings()
        .change(&serde_json::json!({"runtime": {"cli_control": false}}))
        .unwrap();
    token_file_becomes(&path, None).await;

    // a core that quits leaves another core's token alone
    std::fs::write(&path, "another core's").unwrap();
    pinrail_core::person_token::remove(config);
    assert!(path.exists());
}
