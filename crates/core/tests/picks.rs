//! The elements the person picks on a page and sends to an agent: the side
//! panel records each batch under the session, and the agent reads them.

use crate::common;

use axum::http::StatusCode;
use common::{App, app, call};
use serde_json::{Value, json};

/// A session the agent started, by Pinrail's id and by the agent's own.
async fn session(app: &App) -> (String, String) {
    let (status, _) = call(
        app,
        "POST",
        "/api/v1/sessions/claude-code/s-1/status",
        Some(json!({"text": "Working"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let id = common::sid(app, "claude-code", "s-1");
    (
        format!("/api/v1/sessions/claude-code/{id}/browser/picks"),
        "/api/v1/sessions/claude-code/s-1/browser/picks".to_string(),
    )
}

fn pick(selector: &str) -> Value {
    json!({"kind": "element", "selector": selector, "comment": "Make it wider", "page": {"url": "http://localhost:5173/"}})
}

#[tokio::test]
async fn the_agent_reads_the_last_batch_of_picks_or_all_of_them() {
    let app = app();
    let (panel, agent) = session(&app).await;

    let (status, first) = call(
        &app,
        "POST",
        &panel,
        Some(json!({"picks": [pick("button.save")]})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    assert_eq!(first["picks"][0]["number"], 1);
    let (_, second) = call(
        &app,
        "POST",
        &panel,
        Some(json!({"picks": [pick("h1.title"), pick("nav")]})),
    )
    .await;
    assert_eq!(second["batch"], 2);
    // the numbers count on across the session's batches
    assert_eq!(second["picks"][0]["number"], 2);
    assert_eq!(second["picks"][1]["number"], 3);

    // the agent names the session by its own id
    let (status, last) = call(&app, "GET", &agent, None).await;
    assert_eq!(status, StatusCode::OK);
    let selectors = |v: &Value| -> Vec<String> {
        v["picks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["selector"].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(selectors(&last), ["h1.title", "nav"]);
    let (_, all) = call(&app, "GET", &format!("{agent}?all=true"), None).await;
    assert_eq!(selectors(&all), ["button.save", "h1.title", "nav"]);
}

#[tokio::test]
async fn a_pick_is_updated_after_it_is_checked_again() {
    let app = app();
    let (panel, agent) = session(&app).await;
    let (_, sent) = call(
        &app,
        "POST",
        &panel,
        Some(json!({"picks": [pick("button.save")]})),
    )
    .await;
    let id = sent["picks"][0]["id"].as_str().unwrap();

    let (status, updated) = call(
        &app,
        "PATCH",
        &format!("{panel}/{id}"),
        Some(json!({"checked": {"screenshot": "/files/after.png", "at": "2026-11-28T12:00:00Z"}})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{updated}");
    let (_, last) = call(&app, "GET", &agent, None).await;
    assert_eq!(
        last["picks"][0]["checked"]["screenshot"],
        "/files/after.png"
    );
    assert_eq!(last["picks"][0]["selector"], "button.save");

    let (status, _) = call(&app, "PATCH", &format!("{panel}/pk_none"), Some(json!({}))).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_session_keeps_its_last_fifty_picks() {
    let app = app();
    let (panel, agent) = session(&app).await;
    for n in 0..6 {
        let picks: Vec<Value> = (0..10).map(|i| pick(&format!("#p{n}-{i}"))).collect();
        call(&app, "POST", &panel, Some(json!({ "picks": picks }))).await;
    }
    let (_, all) = call(&app, "GET", &format!("{agent}?all=true"), None).await;
    let picks = all["picks"].as_array().unwrap();
    assert_eq!(picks.len(), 50);
    assert_eq!(picks[0]["selector"], "#p1-0");
    assert_eq!(all["dropped"], 10);
}

#[tokio::test]
async fn picks_of_an_unknown_session_are_refused() {
    let app = app();
    let (status, _) = call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/ses_none/browser/picks",
        Some(json!({"picks": [pick("a")]})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = call(
        &app,
        "GET",
        "/api/v1/sessions/claude-code/unknown/browser/picks",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_pick_keeps_the_number_its_marker_shows() {
    let app = app();
    let (panel, _) = session(&app).await;
    let mut third = pick("footer");
    third["number"] = json!(3);
    let (_, sent) = call(
        &app,
        "POST",
        &panel,
        Some(json!({"picks": [pick("header"), third]})),
    )
    .await;
    assert_eq!(sent["picks"][0]["number"], 1);
    assert_eq!(sent["picks"][1]["number"], 3);
}

#[tokio::test]
async fn the_picks_say_the_number_the_next_pick_takes() {
    let app = app();
    let (panel, _) = session(&app).await;
    let (_, none) = call(&app, "GET", &format!("{panel}?all=true"), None).await;
    assert_eq!(none["next"], 1);
    let mut seventh = pick("footer");
    seventh["number"] = json!(7);
    call(&app, "POST", &panel, Some(json!({"picks": [seventh]}))).await;
    let (_, listed) = call(&app, "GET", &panel, None).await;
    assert_eq!(listed["next"], 8);
    let (_, sent) = call(&app, "POST", &panel, Some(json!({"picks": [pick("nav")]}))).await;
    assert_eq!(sent["picks"][0]["number"], 8);
}
