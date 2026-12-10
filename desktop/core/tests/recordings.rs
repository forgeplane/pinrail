//! What the person recorded in a tab with the side panel's Record button:
//! the side panel records it under the session, and the agent reads it.

use crate::common;

use axum::http::StatusCode;
use common::{app, call};
use serde_json::json;

fn recording(selector: &str) -> serde_json::Value {
    json!({ "recording": {
        "tab_id": 7,
        "page": { "url": "http://localhost:5173/", "title": "Shop" },
        "started_at": 1_000,
        "ended_at": 41_000,
        "steps": [{ "kind": "click", "at": 2_000, "selector": selector, "label": "Save", "shot": null }]
    }})
}

#[tokio::test]
async fn the_agent_reads_a_recording_by_its_number_or_the_last_one() {
    let app = app();
    let (status, _) = call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/s-1/status",
        Some(json!({"text": "Working"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let id = common::sid(&app, "claude-code", "s-1");
    let panel = format!("/api/v1/sessions/claude-code/{id}/browser/recordings");
    let agent = "/api/v1/sessions/claude-code/s-1/browser/recordings";

    let (status, none) = call(&app, "GET", agent, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{none}");

    let (status, first) = call(&app, "POST", &panel, Some(recording("button.save"))).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    assert_eq!(first["number"], 1);
    let (_, second) = call(&app, "POST", &panel, Some(recording("a.next"))).await;
    assert_eq!(second["number"], 2);

    let (status, last) = call(&app, "GET", agent, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(last["number"], 2);
    assert_eq!(last["steps"][0]["selector"], "a.next");
    assert_eq!(last["page"]["title"], "Shop");
    let (_, first) = call(&app, "GET", &format!("{agent}?number=1"), None).await;
    assert_eq!(first["steps"][0]["selector"], "button.save");
    let (status, _) = call(&app, "GET", &format!("{agent}?number=3"), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, _) = call(
        &app,
        "POST",
        &panel,
        Some(json!({ "recording": { "steps": "no" } })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}
