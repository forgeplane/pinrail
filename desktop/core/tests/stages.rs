//! A session's thread split into the stages its agent started with
//! `pinrail status --start`: each entry's stage, the outline of the
//! stages, and the thread of chosen stages.

use crate::common;

use axum::http::StatusCode;
use common::{App, app, call};
use serde_json::{Value, json};

const SESSION: &str = "/api/v1/sessions/claude-code/s-1";

async fn report(app: &App, event: &str, extra: Value) {
    let mut body = json!({"event": event, "at": chrono::Utc::now().to_rfc3339()});
    body.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    let (code, _) = call(app, "POST", &format!("{SESSION}/reports"), Some(body)).await;
    assert_eq!(code, StatusCode::NO_CONTENT);
}

async fn status(app: &App, kind: &str, text: &str) {
    let (code, _) = call(
        app,
        "POST",
        &format!("{SESSION}/status"),
        Some(json!({"kind": kind, "text": text})),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
}

/// Two stages: the first ended by the second, the second done. Each
/// started in the turn of the prompt that asked for it, and the person
/// sent a message during the first.
async fn two_stages() -> (App, String) {
    let app = app();
    report(&app, "prompt", json!({"prompt": "Find the cause"})).await;
    status(&app, "start", "Find the cause").await;
    status(&app, "note", "The cache is per process.").await;
    report(&app, "turn_ended", json!({"end": "done"})).await;
    let id = common::sid(&app, "claude-code", "s-1");
    let (code, _) = call(
        &app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{id}/messages"),
        Some(json!({"text": "Fix it"})),
    )
    .await;
    assert_eq!(code, StatusCode::CREATED);
    report(&app, "prompt", json!({"prompt": "Fix it"})).await;
    status(&app, "start", "Fix the cache").await;
    status(&app, "step", "Running the tests").await;
    status(&app, "done", "Committed 3f2a1c").await;
    report(&app, "turn_ended", json!({"end": "done"})).await;
    (app, id)
}

fn numbers(list: &Value, key: &str) -> Vec<Value> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|entry| entry[key].clone())
        .collect()
}

#[tokio::test]
async fn each_entry_of_the_thread_carries_its_stage() {
    let (app, id) = two_stages().await;
    let (code, thread) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{id}"),
        None,
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(numbers(&thread["statuses"], "stage"), [1, 1, 2, 2, 2]);
    // a turn goes with the stage it started
    assert_eq!(numbers(&thread["turns"], "stage"), [1, 2]);
    assert_eq!(numbers(&thread["messages"], "stage"), [1]);
}

#[tokio::test]
async fn the_outline_lists_each_stage_with_what_it_holds() {
    let (app, id) = two_stages().await;
    let (_, thread) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{id}?parts=outline"),
        None,
    )
    .await;
    let outline = thread["outline"].as_array().unwrap();
    // nothing came before the first stage, so there is no stage 0
    assert_eq!(numbers(&thread["outline"], "stage"), [1, 2]);
    assert_eq!(outline[0]["name"], "Find the cause");
    assert_eq!(outline[0]["state"], "ended");
    assert_eq!(outline[0]["last_status"]["text"], "Find the cause");
    assert_eq!(
        outline[0]["counts"],
        json!({"prompts": 1, "notes": 1, "questions": 0, "reviews": 0, "messages": 1, "comments": 0})
    );
    assert_eq!(outline[1]["name"], "Fix the cache");
    assert_eq!(outline[1]["state"], "done");
    assert_eq!(outline[1]["last_status"]["text"], "Committed 3f2a1c");
    assert!(outline[1]["ended_at"].is_string());
    assert!(outline[0]["ended_at"] == outline[1]["started_at"]);
    // the outline alone leaves the lists out
    assert!(thread.get("statuses").is_none());
}

#[tokio::test]
async fn the_thread_of_chosen_stages_keeps_only_their_entries() {
    let (app, id) = two_stages().await;
    let path = |stage: &str| format!("/api/v1/sessions/claude-code/{id}?stage={stage}");
    for stage in ["2", "last"] {
        let (code, thread) = call(&app, "GET", &path(stage), None).await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(numbers(&thread["statuses"], "stage"), [2, 2, 2]);
        assert_eq!(numbers(&thread["turns"], "turn"), [2]);
        assert_eq!(thread["messages"], json!([]));
    }
    let (_, thread) = call(&app, "GET", &path("1,2"), None).await;
    assert_eq!(numbers(&thread["statuses"], "stage"), [1, 1, 2, 2, 2]);
    let (_, thread) = call(&app, "GET", &path("1-2"), None).await;
    assert_eq!(numbers(&thread["turns"], "turn"), [1, 2]);
    let (_, thread) = call(&app, "GET", &path("0"), None).await;
    assert_eq!(thread["statuses"], json!([]));

    for bad in ["x", "2-1", ""] {
        let (code, _) = call(&app, "GET", &path(bad), None).await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
}

#[tokio::test]
async fn a_turn_that_spans_stages_goes_with_the_first_it_started() {
    let app = app();
    report(&app, "prompt", json!({"prompt": "Do the next two items"})).await;
    status(&app, "start", "First item").await;
    status(&app, "start", "Second item").await;
    report(&app, "turn_ended", json!({"end": "done"})).await;
    let id = common::sid(&app, "claude-code", "s-1");
    let (_, thread) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{id}?parts=outline"),
        None,
    )
    .await;
    assert_eq!(thread["outline"][0]["counts"]["prompts"], 1);
    assert_eq!(thread["outline"][1]["counts"]["prompts"], 0);
}
