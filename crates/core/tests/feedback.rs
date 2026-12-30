//! Feedback reports an agent sends with `pinrail feedback`: stored as a
//! review of the kind `feedback` for the person, and sent to the feedback
//! service when the person decides it.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::common;
use common::{App, app, app_with, call};

fn report() -> Value {
    json!({
        "requested_by": "claude-code",
        "session": "s-1",
        "payload": {
            "subject": "pinrail ask --context @FILE fails with a relative path",
            "message": "Run from a subfolder, the file was not found.",
            "kind": "problem",
            "cli_version": "0.9.0"
        }
    })
}

/// A feedback service on a local port that answers once with `status` and
/// `body`, and hands back the request it got.
fn service(status: &'static str, body: &'static str) -> (String, std::thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1/feedback", listener.local_addr().unwrap());
    let handle = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut head = String::new();
        let mut length = 0;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = value.trim().parse().unwrap();
            }
            head.push_str(&line);
            if line == "\r\n" {
                break;
            }
        }
        let mut sent = vec![0; length];
        reader.read_exact(&mut sent).unwrap();
        let mut stream = stream;
        write!(
            stream,
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        head + &String::from_utf8_lossy(&sent)
    });
    (url, handle)
}

/// Stores `bytes` as an uploaded file, as the CLI does before it sends.
async fn upload(app: &App, bytes: &[u8]) -> String {
    use sha2::Digest;
    let hash = format!("{:x}", sha2::Sha256::digest(bytes));
    let request = Request::builder()
        .method("PUT")
        .uri(format!("/api/v1/attachments/{hash}"))
        .header("host", "127.0.0.1:4747")
        .header("content-type", "application/octet-stream")
        .header("content-length", bytes.len().to_string())
        .body(Body::from(bytes.to_vec()))
        .unwrap();
    let response = app.router.clone().oneshot(request).await.unwrap();
    assert!(response.status().is_success());
    hash
}

/// The value of a form field in a multipart request.
fn field<'a>(request: &'a str, name: &str) -> Option<&'a str> {
    let start = request.find(&format!("name=\"{name}\"\r\n\r\n"))? + name.len() + 11;
    let rest = &request[start..];
    Some(&rest[..rest.find("\r\n--")?])
}

#[tokio::test]
async fn a_report_waits_for_the_person_under_its_subject() {
    let app = app();
    let (status, answer) = call(&app, "POST", "/api/v1/feedback", Some(report())).await;
    assert_eq!(status, StatusCode::CREATED, "{answer}");
    assert_eq!(answer["status"], "pending");
    let review = &answer["review"];
    assert_eq!(review["kind"], "feedback");
    assert_eq!(review["status"], "pending");
    assert_eq!(
        review["title"],
        "pinrail ask --context @FILE fails with a relative path"
    );
    // the session's thread carries it with its report, for the form
    let (_, thread) = call(
        &app,
        "GET",
        "/api/v1/sessions/claude-code/s-1?include=items",
        None,
    )
    .await;
    let items = thread["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{thread}");
    assert_eq!(items[0]["payload"]["kind"], "problem");
}

#[tokio::test]
async fn a_report_is_refused_when_it_is_not_one() {
    let app = app();
    let mut body = report();
    body["payload"]["kind"] = json!("complaint");
    let (status, answer) = call(&app, "POST", "/api/v1/feedback", Some(body)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
    assert_eq!(answer["violations"][0]["path"], "/payload/kind");
    // and a report cannot skip the feedback endpoint
    let mut body = report();
    body["kind"] = json!("feedback");
    body["title"] = json!("A report");
    let (status, answer) = call(&app, "POST", "/api/v1/reviews", Some(body)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
    assert_eq!(answer["violations"][0]["path"], "/kind");
}

#[tokio::test]
async fn sending_a_report_sends_it_as_the_person_edited_it() {
    let (url, request) = service("200 OK", r#"{"ok":true}"#);
    let app = app_with(|config| config.feedback_url = Some(url));
    let log = b"the command's output";
    let shot = b"\x89PNG\r\n\x1a\n not really an image";
    let mut body = report();
    body["attachments"] = json!({
        "output.log": {"sha256": upload(&app, log).await, "size": log.len(), "media_type": "text/plain"},
        "shot.png": {"sha256": upload(&app, shot).await, "size": shot.len(), "media_type": "image/png"}
    });
    let (_, answer) = call(&app, "POST", "/api/v1/feedback", Some(body)).await;
    let id = answer["review"]["id"].as_str().unwrap().to_string();
    let data = json!({
        "subject": "pinrail ask --context @FILE with a relative path",
        "message": "Run from a subfolder, the file was not found. (paths removed)",
        "files": ["output.log"],
        "email": "dev@example.com"
    });
    let (status, decided) = call(
        &app,
        "POST",
        &format!("/api/v1/reviews/{id}/decision"),
        Some(json!({"data": data})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{decided}");
    assert_eq!(decided["status"], "decided");
    let request = request.join().unwrap();
    assert_eq!(
        field(&request, "subject"),
        Some("pinrail ask --context @FILE with a relative path")
    );
    assert_eq!(
        field(&request, "message"),
        Some("Run from a subfolder, the file was not found. (paths removed)")
    );
    assert_eq!(field(&request, "kind"), Some("problem"));
    assert_eq!(
        field(&request, "source"),
        Some("agent:claude-code (pinrail CLI 0.9.0)")
    );
    assert_eq!(field(&request, "email"), Some("dev@example.com"));
    assert!(request.contains("filename=\"output.log\""), "{request}");
    assert!(request.contains("the command's output"), "{request}");
    // the file the person removed stays here
    assert!(!request.contains("shot.png"), "{request}");
}

#[tokio::test]
async fn a_report_the_service_refuses_stays_pending_with_the_reason() {
    let (url, _request) = service(
        "429 Too Many Requests",
        r#"{"error":"rate_limited","message":"too many reports from this address"}"#,
    );
    let app = app_with(|config| config.feedback_url = Some(url));
    let (_, answer) = call(&app, "POST", "/api/v1/feedback", Some(report())).await;
    let id = answer["review"]["id"].as_str().unwrap().to_string();
    let data = json!({"subject": "A subject", "message": "A message", "files": []});
    let (status, refused) = call(
        &app,
        "POST",
        &format!("/api/v1/reviews/{id}/decision"),
        Some(json!({"data": data})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{refused}");
    assert_eq!(
        refused["message"],
        "The feedback was not sent: too many reports from this address."
    );
    let (_, review) = call(&app, "GET", &format!("/api/v1/reviews/{id}"), None).await;
    assert_eq!(review["status"], "pending");
}

#[tokio::test]
async fn a_decision_naming_a_file_the_report_lacks_is_refused_unsent() {
    let app = app();
    let (_, answer) = call(&app, "POST", "/api/v1/feedback", Some(report())).await;
    let id = answer["review"]["id"].as_str().unwrap().to_string();
    let data = json!({"subject": "A subject", "message": "A message", "files": ["secrets.txt"]});
    let (status, refused) = call(
        &app,
        "POST",
        &format!("/api/v1/reviews/{id}/decision"),
        Some(json!({"data": data})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    assert_eq!(refused["violations"][0]["path"], "/files/0");
}

async fn reports_are(app: &App, mode: &str) {
    let (status, body) = call(
        app,
        "PATCH",
        "/api/v1/settings",
        Some(json!({"feedback": {"from_agents": mode}})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

#[tokio::test]
async fn with_reports_off_nothing_is_stored() {
    let app = app();
    reports_are(&app, "off").await;
    let (status, answer) = call(&app, "POST", "/api/v1/feedback", Some(report())).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer, json!({"status": "off"}));
    let (_, thread) = call(
        &app,
        "GET",
        "/api/v1/sessions/claude-code/s-1?include=items",
        None,
    )
    .await;
    assert_eq!(
        thread["items"].as_array().map_or(0, Vec::len),
        0,
        "{thread}"
    );
}

#[tokio::test]
async fn sent_at_once_a_report_goes_as_the_agent_wrote_it_and_ends_sent() {
    let (url, request) = service("200 OK", r#"{"ok":true}"#);
    let app = app_with(|config| config.feedback_url = Some(url));
    reports_are(&app, "send").await;
    let (status, answer) = call(&app, "POST", "/api/v1/feedback", Some(report())).await;
    assert_eq!(status, StatusCode::CREATED, "{answer}");
    assert_eq!(answer["status"], "sent");
    let review = &answer["review"];
    assert_eq!(review["status"], "decided");
    assert_eq!(review["decision"]["decided_by"], "Pinrail");
    assert_eq!(review["decision"]["data"]["automatic"], true);
    let request = request.join().unwrap();
    assert_eq!(
        field(&request, "subject"),
        Some("pinrail ask --context @FILE fails with a relative path")
    );
    assert_eq!(
        field(&request, "message"),
        Some("Run from a subfolder, the file was not found.")
    );
    // no reply address and no diagnostics the person did not see
    assert_eq!(field(&request, "email"), None);
    assert_eq!(field(&request, "diagnostics"), None);
}

#[tokio::test]
async fn a_report_that_cannot_be_sent_at_once_waits_for_the_person() {
    let app =
        app_with(|config| config.feedback_url = Some("http://127.0.0.1:9/v1/feedback".into()));
    reports_are(&app, "send").await;
    let (status, answer) = call(&app, "POST", "/api/v1/feedback", Some(report())).await;
    assert_eq!(status, StatusCode::CREATED, "{answer}");
    assert_eq!(answer["status"], "pending");
    assert_eq!(answer["review"]["status"], "pending");
}
