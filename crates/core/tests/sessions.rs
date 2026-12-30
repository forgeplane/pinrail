//! An agent's sessions, as the reviews and questions they sent make them:
//! each named by its agent and its session id, listed with what waits in
//! it, and read whole as a thread.

use axum::http::StatusCode;
use serde_json::{Value, json};

use crate::common;
use common::{App, app, call};

fn question(agent: &str, session: Option<&str>, text: &str) -> Value {
    json!({
        "kind": "question",
        "title": text,
        "origin": {"repo": "acme", "ref": "main"},
        "requested_by": agent,
        "session": session,
        "payload": {"questions": [{"id": "q1", "question": text, "answer": "yes-no"}]}
    })
}

fn review(agent: &str, session: Option<&str>, title: &str) -> Value {
    json!({
        "plugin": "list",
        "title": title,
        "origin": {"repo": "acme", "ref": "feature"},
        "requested_by": agent,
        "session": session,
        "payload": {"groups": [{"title": "g", "items": [{"id": 1, "title": "x"}]}]}
    })
}

async fn send(app: &App, body: Value) -> String {
    let (status, sent) = call(app, "POST", "/api/v1/reviews", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{sent}");
    sent["id"].as_str().unwrap().to_string()
}

async fn answer(app: &App, id: &str) {
    let data = json!({"data": {"answers": [{"id": "q1", "yes": true}]}});
    let (status, decided) = call(
        app,
        "POST",
        &format!("/api/v1/reviews/{id}/decision"),
        Some(data),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{decided}");
}

#[tokio::test]
async fn a_session_is_read_as_a_thread_of_its_questions_and_reviews() {
    let app = app();
    let first = send(&app, question("claude-code", Some("s-1"), "Use SQLite?")).await;
    let second = send(&app, review("claude-code", Some("s-1"), "The schema")).await;
    let third = send(&app, question("claude-code", Some("s-1"), "Ship it?")).await;
    // another agent with the same id, and the same agent in another session
    send(&app, question("codex", Some("s-1"), "Elsewhere?")).await;
    send(&app, question("claude-code", Some("s-2"), "Other?")).await;
    answer(&app, &first).await;

    let (status, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{thread}");
    let ids: Vec<&str> = thread["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [first.as_str(), second.as_str(), third.as_str()]);
    // the questions come with what they ask and how they were answered
    assert_eq!(
        thread["items"][0]["payload"]["questions"][0]["question"],
        "Use SQLite?"
    );
    assert_eq!(
        thread["items"][0]["decision"]["data"]["answers"][0]["yes"],
        true
    );
    // a review's payload stays with the review, which the thread opens
    assert_eq!(thread["items"][1]["payload"], Value::Null);
    assert_eq!(thread["items"][1]["kind"], "review");

    let session = &thread["session"];
    assert_eq!(session["agent"], "claude-code");
    assert_eq!(session["agent_session"], "s-1");
    // where the session worked last
    assert_eq!(session["repo"], "acme");
    assert_eq!(session["ref"], "main");
    assert_eq!(session["total"], json!({"questions": 2, "reviews": 1}));
    assert_eq!(session["waiting"], json!({"questions": 1, "reviews": 1}));
    assert!(session["first_at"].as_str().unwrap() <= session["last_at"].as_str().unwrap());
}

#[tokio::test]
async fn sessions_are_listed_with_those_waiting_first() {
    let app = app();
    let done = send(&app, question("claude-code", Some("s-done"), "Done?")).await;
    send(&app, question("codex", Some("s-waiting"), "Waiting?")).await;
    send(&app, review("gemini", Some("s-later"), "Later")).await;
    answer(&app, &done).await;
    let gemini = call(&app, "GET", "/api/v1/reviews?plugin=list", None)
        .await
        .1["reviews"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let (status, _) = call(
        &app,
        "POST",
        &format!("/api/v1/reviews/{gemini}/withdraw"),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    // sent without a session: in no session
    send(&app, question("claude-code", None, "Alone?")).await;

    let (status, listing) = call(&app, "GET", "/api/v1/sessions", None).await;
    assert_eq!(status, StatusCode::OK, "{listing}");
    let names: Vec<(String, String)> = listing["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["agent"].as_str().unwrap().into(),
                s["agent_session"].as_str().unwrap().into(),
            )
        })
        .collect();
    assert_eq!(
        names,
        [
            ("codex".into(), "s-waiting".into()),
            ("gemini".into(), "s-later".into()),
            ("claude-code".into(), "s-done".into()),
        ]
    );
    assert_eq!(listing["total"], 3);

    let (_, waiting) = call(&app, "GET", "/api/v1/sessions?waiting=true", None).await;
    assert_eq!(waiting["total"], 1);
    let (_, by_agent) = call(&app, "GET", "/api/v1/sessions?agent=gemini", None).await;
    assert_eq!(by_agent["sessions"][0]["agent_session"], "s-later");
    let (_, paged) = call(&app, "GET", "/api/v1/sessions?limit=1&offset=1", None).await;
    assert_eq!(paged["sessions"][0]["agent_session"], "s-later");
    assert_eq!(paged["total"], 3);
}

#[tokio::test]
async fn the_listing_searches_titles_and_reports_the_newest_status() {
    let app = app();
    send(
        &app,
        question("claude-code", Some("s-search"), "Deploy the quokka?"),
    )
    .await;
    send(
        &app,
        question("claude-code", Some("s-search"), "Second question"),
    )
    .await;
    status(
        &app,
        "claude-code",
        "s-search",
        json!({"text": "Port the loader", "kind": "start"}),
    )
    .await;
    status(
        &app,
        "claude-code",
        "s-search",
        json!({"text": "Running the tests"}),
    )
    .await;
    status(
        &app,
        "claude-code",
        "s-search",
        json!({"text": "A note last", "kind": "note"}),
    )
    .await;
    send(&app, question("codex", Some("s-other"), "Something else")).await;

    // a word of a question's title, of the session's title, or of its agent
    for (q, found) in [
        ("quokka", vec!["s-search"]),
        ("loader", vec!["s-search"]),
        ("codex", vec!["s-other"]),
        ("quokka loader", vec!["s-search"]),
        ("quokka codex", vec![]),
    ] {
        assert_eq!(
            listed_ids(&app, &format!("?q={}", q.replace(' ', "+"))).await,
            found,
            "{q}"
        );
    }
    // each session counts each question once
    let (_, listing) = call(&app, "GET", "/api/v1/sessions?q=quokka", None).await;
    let session = &listing["sessions"][0];
    assert_eq!(session["total"]["questions"], 2);
    assert_eq!(session["waiting"]["questions"], 2);
    assert_eq!(session["status"]["text"], "Running the tests");
    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-search")
        ),
        None,
    )
    .await;
    let newest = thread["statuses"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
        .clone();
    assert_eq!(newest["text"], "A note last");
}

#[tokio::test]
async fn a_session_nobody_sent_from_is_404() {
    let app = app();
    let (status, _) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "nothing")
        ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_session_is_also_read_by_its_agent_id() {
    let app = app();
    let asked = send(&app, question("claude-code", Some("s-1"), "Use SQLite?")).await;
    send(&app, question("codex", Some("s-1"), "Elsewhere?")).await;

    // an old link names the session by the agent's own id
    let (status, thread) = call(&app, "GET", "/api/v1/sessions/claude-code/s-1", None).await;
    assert_eq!(status, StatusCode::OK, "{thread}");
    assert_eq!(
        thread["session"]["id"],
        common::sid(&app, "claude-code", "s-1")
    );
    assert_eq!(thread["session"]["agent_session"], "s-1");
    assert_eq!(thread["items"][0]["id"], asked);

    let (status, _) = call(&app, "GET", "/api/v1/sessions/gemini/s-1", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn reviews_are_listed_by_session() {
    let app = app();
    let mine = send(&app, question("claude-code", Some("s-1"), "Mine?")).await;
    send(&app, question("codex", Some("s-1"), "Theirs?")).await;
    let (_, listing) = call(
        &app,
        "GET",
        "/api/v1/reviews?agent=claude-code&session=s-1",
        None,
    )
    .await;
    let ids: Vec<&str> = listing["reviews"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [mine.as_str()]);
}

async fn status(app: &App, agent: &str, session: &str, body: Value) -> (StatusCode, Value) {
    call(
        app,
        "POST",
        &format!("/api/v1/sessions/{agent}/{session}/status"),
        Some(body),
    )
    .await
}

#[tokio::test]
async fn statuses_are_kept_in_order_and_the_newest_is_listed() {
    let app = app();
    // a status before anything else makes the session
    let (code, _) = status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "Add rate limiting", "kind": "start", "origin": {"repo": "acme", "ref": "main", "folder": "/work/acme"}}),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    send(&app, question("claude-code", Some("s-1"), "Use SQLite?")).await;
    status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "Running the tests"}),
    )
    .await;
    let (code, _) = status(&app, "claude-code", "s-1", json!({"kind": "done"})).await;
    assert_eq!(code, StatusCode::OK);

    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    let statuses: Vec<(String, String)> = thread["statuses"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["text"].as_str().unwrap().into(),
                s["kind"].as_str().unwrap().into(),
            )
        })
        .collect();
    assert_eq!(
        statuses,
        [
            ("Add rate limiting".into(), "start".into()),
            ("Running the tests".into(), "step".into()),
            (String::new(), "done".into()),
        ]
    );
    // the folder the status gave stays when the question gives none
    assert_eq!(thread["session"]["folder"], "/work/acme");
    assert_eq!(thread["session"]["status"]["kind"], "done");
    // the task started names the session
    assert_eq!(thread["session"]["title"], "Add rate limiting");

    let (_, listing) = call(&app, "GET", "/api/v1/sessions", None).await;
    assert_eq!(listing["sessions"][0]["status"]["kind"], "done");
    assert_eq!(listing["sessions"][0]["title"], "Add rate limiting");
    assert_eq!(listing["sessions"][0]["total"]["questions"], 1);

    // a status after the end starts the work again
    status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "Fixing a review comment"}),
    )
    .await;
    let (_, listing) = call(&app, "GET", "/api/v1/sessions", None).await;
    assert_eq!(
        listing["sessions"][0]["status"]["text"],
        "Fixing a review comment"
    );
    assert_eq!(listing["sessions"][0]["status"]["kind"], "step");

    // a new task renames the session, and the search finds it
    status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "Document the limits", "kind": "start"}),
    )
    .await;
    let (_, found) = call(&app, "GET", "/api/v1/sessions?q=document", None).await;
    assert_eq!(found["total"], 1);
    assert_eq!(found["sessions"][0]["title"], "Document the limits");
}

#[tokio::test]
async fn a_session_with_only_statuses_is_listed_with_nothing_in_it() {
    let app = app();
    status(&app, "codex", "s-quiet", json!({"text": "Planning"})).await;
    let (_, listing) = call(&app, "GET", "/api/v1/sessions", None).await;
    assert_eq!(listing["total"], 1);
    assert_eq!(
        listing["sessions"][0]["total"],
        json!({"questions": 0, "reviews": 0})
    );
    assert_eq!(
        listing["sessions"][0]["waiting"],
        json!({"questions": 0, "reviews": 0})
    );
    let (_, waiting) = call(&app, "GET", "/api/v1/sessions?waiting=true", None).await;
    assert_eq!(waiting["total"], 0);
    let (code, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/codex/{}",
            common::sid(&app, "codex", "s-quiet")
        ),
        None,
    )
    .await;
    assert_eq!(code, StatusCode::OK, "{thread}");
    assert_eq!(thread["items"], json!([]));
}

#[tokio::test]
async fn a_status_is_one_short_line() {
    let app = app();
    for body in [
        json!({"text": ""}),
        json!({"text": "   "}),
        json!({"text": "two\nlines"}),
        json!({"text": "x".repeat(201)}),
        json!({"text": "", "kind": "start"}),
        json!({"text": "Something", "kind": "paused"}),
    ] {
        let (code, refused) = status(&app, "claude-code", "s-1", body.clone()).await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{body} {refused}");
    }
    let (code, _) = status(&app, "claude-code", "s-1", json!({"text": "é".repeat(200)})).await;
    assert_eq!(code, StatusCode::OK);
}

#[tokio::test]
async fn a_status_is_announced_with_its_session() {
    let app = app();
    let mut notices = app.state.events().subscribe();
    status(&app, "claude-code", "s-1", json!({"text": "Building"})).await;
    let notice = notices.recv().await.unwrap();
    assert_eq!(notice.kind, "session_status");
    let session = notice.session.unwrap();
    assert_eq!(session["agent"], "claude-code");
    assert_eq!(session["id"], common::sid(&app, "claude-code", "s-1"));
    assert_eq!(session["status"]["text"], "Building");
    // and the same to a client catching up
    let caught = app.state.events().after(notice.event_id - 1, 10).unwrap();
    assert_eq!(
        caught[0].session.as_ref().unwrap()["status"]["text"],
        "Building"
    );
}

#[tokio::test]
async fn the_history_sweep_deletes_idle_sessions_with_nothing_left() {
    let app = app();
    status(&app, "codex", "s-idle", json!({"text": "Planning"})).await;
    send(&app, question("claude-code", Some("s-kept"), "Pending?")).await;
    let later = chrono::Utc::now() + chrono::Duration::days(1);
    app.state.reviews().sweep_history_before(later).unwrap();
    let (_, listing) = call(&app, "GET", "/api/v1/sessions", None).await;
    let ids: Vec<&str> = listing["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["agent_session"].as_str().unwrap())
        .collect();
    // the pending question keeps its session
    assert_eq!(ids, ["s-kept"]);
}

#[tokio::test]
async fn statuses_and_reviews_sent_within_one_second_have_times_in_their_order() {
    let app = app();
    status(&app, "claude-code", "s-1", json!({"text": "Starting"})).await;
    let question = send(&app, question("claude-code", Some("s-1"), "Use SQLite?")).await;
    status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "Sent a question"}),
    )
    .await;
    let review = send(&app, review("claude-code", Some("s-1"), "The schema")).await;
    status(&app, "claude-code", "s-1", json!({"text": "Sent a review"})).await;

    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    let status_at = |i: usize| thread["statuses"][i]["at"].as_str().unwrap().to_string();
    let review_at = |id: &str| {
        thread["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap()["created_at"]
            .as_str()
            .unwrap()
            .to_string()
    };
    // as text, as the thread sorts them
    let times = [
        status_at(0),
        review_at(&question),
        status_at(1),
        review_at(&review),
        status_at(2),
    ];
    assert!(times.windows(2).all(|w| w[0] < w[1]), "{times:?}");
}

#[tokio::test]
async fn sessions_are_filtered_by_project_and_list_their_projects() {
    let app = app();
    send(&app, question("claude-code", Some("s-acme"), "In acme?")).await;
    let mut other = question("claude-code", Some("s-web"), "In web?");
    other["origin"] = json!({"repo": "acme/web"});
    send(&app, other).await;
    let mut none = question("codex", Some("s-none"), "Nowhere?");
    none["origin"] = json!({});
    send(&app, none).await;

    let ids = |listed: &Value| -> Vec<String> {
        let mut ids: Vec<String> = listed["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["agent_session"].as_str().unwrap().to_string())
            .collect();
        ids.sort();
        ids
    };
    let (_, listed) = call(&app, "GET", "/api/v1/sessions?repo=acme/web", None).await;
    assert_eq!(ids(&listed), ["s-web"]);
    assert_eq!(listed["total"], 1);
    // "-" stands for the sessions with no project
    let (_, listed) = call(&app, "GET", "/api/v1/sessions?repo=-", None).await;
    assert_eq!(ids(&listed), ["s-none"]);
    // the projects to filter by are every session's, whatever the filter
    assert_eq!(listed["facets"]["repos"], json!(["acme", "acme/web"]));
    assert_eq!(listed["facets"]["unassigned"], true);
}

#[tokio::test]
async fn stages_are_searched_by_name_across_sessions() {
    let app = app();
    let start = |text: &str| json!({"text": text, "kind": "start", "origin": {"repo": "acme"}});
    status(&app, "claude-code", "s-a", start("Add rate limiting")).await;
    status(
        &app,
        "claude-code",
        "s-a",
        json!({"text": "Running the tests"}),
    )
    .await;
    status(&app, "claude-code", "s-a", start("Document the limits")).await;
    status(&app, "codex", "s-b", start("Fix the rate of retries")).await;

    let (status_code, found) = call(&app, "GET", "/api/v1/stages?q=rate", None).await;
    assert_eq!(status_code, StatusCode::OK, "{found}");
    let stages = found["stages"].as_array().unwrap();
    // only the starts whose name matches, newest first, with their session
    let names: Vec<&str> = stages.iter().map(|s| s["text"].as_str().unwrap()).collect();
    assert_eq!(names, ["Fix the rate of retries", "Add rate limiting"]);
    assert_eq!(stages[1]["agent"], "claude-code");
    assert_eq!(
        stages[1]["session"],
        common::sid(&app, "claude-code", "s-a")
    );
    assert_eq!(stages[1]["repo"], "acme");
    assert!(stages[1]["id"].is_i64());

    // no words: the newest stages, as many as asked
    let (_, found) = call(&app, "GET", "/api/v1/stages?limit=1", None).await;
    assert_eq!(found["stages"][0]["text"], "Fix the rate of retries");
    assert_eq!(found["stages"].as_array().unwrap().len(), 1);
}

async fn archive(app: &App, method: &str, agent: &str, session: &str) -> StatusCode {
    call(
        app,
        method,
        &format!(
            "/api/v1/sessions/{agent}/{}/archive",
            common::sid(app, agent, session)
        ),
        None,
    )
    .await
    .0
}

async fn listed_ids(app: &App, query: &str) -> Vec<String> {
    let (_, listed) = call(app, "GET", &format!("/api/v1/sessions{query}"), None).await;
    let mut ids: Vec<String> = listed["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["agent_session"].as_str().unwrap().to_string())
        .collect();
    ids.sort();
    ids
}

#[tokio::test]
async fn an_archived_session_leaves_the_listing_until_asked_for() {
    let app = app();
    send(&app, question("claude-code", Some("s-keep"), "Keep?")).await;
    send(&app, question("claude-code", Some("s-old"), "Old?")).await;
    let before = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-old")
        ),
        None,
    )
    .await
    .1["session"]["last_at"]
        .clone();

    assert_eq!(
        archive(&app, "PUT", "claude-code", "s-old").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        archive(&app, "PUT", "claude-code", "s-old").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(listed_ids(&app, "").await, ["s-keep"]);
    assert_eq!(
        listed_ids(&app, "?include_archived=true").await,
        ["s-keep", "s-old"]
    );
    // its thread still opens, and says when it was archived
    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-old")
        ),
        None,
    )
    .await;
    assert!(thread["session"]["archived_at"].is_string(), "{thread}");
    // archiving is not activity
    assert_eq!(thread["session"]["last_at"], before);

    assert_eq!(
        archive(&app, "DELETE", "claude-code", "s-old").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(listed_ids(&app, "").await, ["s-keep", "s-old"]);
    assert_eq!(
        archive(&app, "PUT", "claude-code", "s-nope").await,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn a_question_a_review_or_a_status_brings_an_archived_session_back() {
    let app = app();
    send(&app, question("claude-code", Some("s-1"), "First?")).await;
    for (i, step) in ["question", "review", "status"].iter().enumerate() {
        assert_eq!(
            archive(&app, "PUT", "claude-code", "s-1").await,
            StatusCode::NO_CONTENT
        );
        assert!(
            listed_ids(&app, "").await.is_empty(),
            "archived before the {step}"
        );
        match *step {
            "question" => drop(send(&app, question("claude-code", Some("s-1"), "Again?")).await),
            "review" => {
                drop(send(&app, review("claude-code", Some("s-1"), &format!("R{i}"))).await)
            }
            _ => {
                let (code, _) =
                    status(&app, "claude-code", "s-1", json!({"text": "Working"})).await;
                assert_eq!(code, StatusCode::OK);
            }
        }
        assert_eq!(listed_ids(&app, "").await, ["s-1"], "back after the {step}");
    }
}

#[tokio::test]
async fn archiving_is_announced_with_its_session() {
    let app = app();
    send(&app, question("claude-code", Some("s-1"), "First?")).await;
    let mut notices = app.state.events().subscribe();
    assert_eq!(
        archive(&app, "PUT", "claude-code", "s-1").await,
        StatusCode::NO_CONTENT
    );
    let notice = notices.recv().await.unwrap();
    assert_eq!(notice.kind, "session_archived");
    assert_eq!(
        notice.session.unwrap()["id"],
        common::sid(&app, "claude-code", "s-1")
    );
    assert_eq!(
        archive(&app, "DELETE", "claude-code", "s-1").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(notices.recv().await.unwrap().kind, "session_unarchived");
}

async fn pin(app: &App, method: &str, agent: &str, session: &str) -> StatusCode {
    call(
        app,
        method,
        &format!(
            "/api/v1/sessions/{agent}/{}/pin",
            common::sid(app, agent, session)
        ),
        None,
    )
    .await
    .0
}

/// The listed sessions, in the listing's order, by the agent's ids.
async fn listed_in_order(app: &App, query: &str) -> Vec<String> {
    let (_, listed) = call(app, "GET", &format!("/api/v1/sessions{query}"), None).await;
    listed["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["agent_session"].as_str().unwrap().to_string())
        .collect()
}

async fn pinned_at(app: &App, agent: &str, session: &str) -> Value {
    let path = format!(
        "/api/v1/sessions/{agent}/{}",
        common::sid(app, agent, session)
    );
    call(app, "GET", &path, None).await.1["session"]["pinned_at"].clone()
}

#[tokio::test]
async fn pinned_sessions_are_listed_first_in_the_order_they_were_pinned() {
    let app = app();
    for session in ["s-1", "s-2", "s-3", "s-4"] {
        send(&app, question("claude-code", Some(session), "Go?")).await;
    }
    assert_eq!(
        listed_in_order(&app, "").await,
        ["s-4", "s-3", "s-2", "s-1"]
    );

    assert_eq!(
        pin(&app, "PUT", "claude-code", "s-1").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        pin(&app, "PUT", "claude-code", "s-3").await,
        StatusCode::NO_CONTENT
    );
    let first = pinned_at(&app, "claude-code", "s-1").await;
    assert!(first.is_string(), "{first}");
    // pinning again keeps its first time, and so its place
    assert_eq!(
        pin(&app, "PUT", "claude-code", "s-1").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(pinned_at(&app, "claude-code", "s-1").await, first);
    for query in ["", "?sort=priority", "?limit=3"] {
        let expected: &[&str] = if query == "?limit=3" {
            &["s-1", "s-3", "s-4"]
        } else {
            &["s-1", "s-3", "s-4", "s-2"]
        };
        assert_eq!(listed_in_order(&app, query).await, expected, "{query}");
    }

    assert_eq!(
        pin(&app, "DELETE", "claude-code", "s-1").await,
        StatusCode::NO_CONTENT
    );
    assert!(pinned_at(&app, "claude-code", "s-1").await.is_null());
    assert_eq!(
        listed_in_order(&app, "").await,
        ["s-3", "s-4", "s-2", "s-1"]
    );
    assert_eq!(
        pin(&app, "PUT", "claude-code", "s-nope").await,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn archiving_unpins_a_session_and_an_archived_one_is_not_pinned() {
    let app = app();
    send(&app, question("claude-code", Some("s-1"), "Go?")).await;
    pin(&app, "PUT", "claude-code", "s-1").await;
    archive(&app, "PUT", "claude-code", "s-1").await;
    assert!(pinned_at(&app, "claude-code", "s-1").await.is_null());
    assert_eq!(
        pin(&app, "PUT", "claude-code", "s-1").await,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    // new activity brings it back unpinned
    send(&app, question("claude-code", Some("s-1"), "Again?")).await;
    assert_eq!(listed_ids(&app, "").await, ["s-1"]);
    assert!(pinned_at(&app, "claude-code", "s-1").await.is_null());
}

#[tokio::test]
async fn pinning_is_announced_with_its_session() {
    let app = app();
    send(&app, question("claude-code", Some("s-1"), "First?")).await;
    let mut notices = app.state.events().subscribe();
    pin(&app, "PUT", "claude-code", "s-1").await;
    let notice = notices.recv().await.unwrap();
    assert_eq!(notice.kind, "session_pinned");
    assert_eq!(
        notice.session.unwrap()["id"],
        common::sid(&app, "claude-code", "s-1")
    );
    pin(&app, "DELETE", "claude-code", "s-1").await;
    assert_eq!(notices.recv().await.unwrap().kind, "session_unpinned");
}

#[tokio::test]
async fn a_note_is_kept_with_its_markdown_and_is_not_the_latest_status() {
    let app = app();
    let markdown = "## What changed\n\n- the limits\n- their docs";
    status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "Add rate limiting", "kind": "start"}),
    )
    .await;
    status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "Running the tests"}),
    )
    .await;
    let (code, _) = status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": markdown, "kind": "note"}),
    )
    .await;
    assert_eq!(code, StatusCode::OK);

    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    let last = thread["statuses"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
        .clone();
    assert_eq!(last["kind"], "note");
    assert_eq!(last["text"], markdown);
    // the latest status is still the step
    assert_eq!(thread["session"]["status"]["text"], "Running the tests");
    assert_eq!(thread["session"]["title"], "Add rate limiting");

    // a note after the end leaves the session finished
    status(&app, "claude-code", "s-1", json!({"kind": "done"})).await;
    status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "Pushed the fix.", "kind": "note"}),
    )
    .await;
    let (_, listing) = call(&app, "GET", "/api/v1/sessions", None).await;
    assert_eq!(listing["sessions"][0]["status"]["kind"], "done");
}

#[tokio::test]
async fn a_note_is_markdown_of_at_most_ten_thousand_characters() {
    let app = app();
    for text in ["", "  \n ", &"x".repeat(10_001)] {
        let body = json!({"text": text, "kind": "note"});
        let (code, refused) = status(&app, "claude-code", "s-1", body).await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    }
    let long = format!("# Summary\n\n{}", "é".repeat(9_989));
    assert_eq!(long.chars().count(), 10_000);
    let (code, _) = status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": long, "kind": "note"}),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
}

#[tokio::test]
async fn a_note_is_announced_without_its_markdown() {
    let app = app();
    let mut notices = app.state.events().subscribe();
    status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "A long summary", "kind": "note"}),
    )
    .await;
    let notice = notices.recv().await.unwrap();
    assert_eq!(notice.kind, "session_status");
    let session = notice.session.unwrap();
    assert_eq!(session["status"]["kind"], "note");
    // the thread reads it when the notice says there is one
    assert_eq!(session["status"]["text"], "");
}

#[tokio::test]
async fn a_session_is_read_with_every_round_of_its_reviews() {
    let app = app();
    let first = send(&app, review("claude-code", Some("s-1"), "The schema")).await;
    let asked = send(&app, question("claude-code", Some("s-1"), "Ship it?")).await;
    let mut next = review("claude-code", Some("s-1"), "The schema");
    next["revises"] = json!(first);
    let second = send(&app, next).await;

    let (status, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{thread}");
    let ids: Vec<&str> = thread["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [first.as_str(), asked.as_str(), second.as_str()]);
    assert_eq!(thread["items"][2]["revises"], first.as_str());
    // a review counts once, however many rounds it has
    assert_eq!(
        thread["session"]["total"],
        json!({"questions": 1, "reviews": 1})
    );
}

async fn message(app: &App, session: &str, text: &str) -> (StatusCode, Value) {
    call(
        app,
        "POST",
        &format!(
            "/api/v1/sessions/claude-code/{}/messages",
            common::sid(app, "claude-code", session)
        ),
        Some(json!({ "text": text })),
    )
    .await
}

async fn delete_message(app: &App, session: &str, id: &Value) -> StatusCode {
    call(
        app,
        "DELETE",
        &format!(
            "/api/v1/sessions/claude-code/{}/messages/{id}",
            common::sid(app, "claude-code", session)
        ),
        None,
    )
    .await
    .0
}

/// What `pinrail status` does after printing the messages a status handed
/// over: acknowledges them by id.
async fn acknowledge(app: &App, session: &str, messages: &Value) -> StatusCode {
    let ids: Vec<&Value> = messages
        .as_array()
        .unwrap()
        .iter()
        .map(|m| &m["id"])
        .collect();
    call(
        app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{session}/messages/ack"),
        Some(json!({ "ids": ids })),
    )
    .await
    .0
}

#[tokio::test]
async fn a_status_hands_the_queued_messages_over_until_they_are_acknowledged() {
    let app = app();
    status(&app, "claude-code", "s-1", json!({"text": "Building"})).await;
    let (code, first) = message(&app, "s-1", "  Use the v2 endpoint.  ").await;
    assert_eq!(code, StatusCode::CREATED, "{first}");
    assert_eq!(first["text"], "Use the v2 endpoint.");
    assert_eq!(first["state"], "queued");
    assert_eq!(first["delivered_at"], Value::Null);
    let (_, second) = message(&app, "s-1", "And keep the old tests.").await;
    // another session's message stays where it is
    status(&app, "claude-code", "s-2", json!({"text": "Elsewhere"})).await;
    message(&app, "s-2", "Not for s-1.").await;

    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    let texts: Vec<&str> = thread["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["Use the v2 endpoint.", "And keep the old tests."]);

    let (code, handed) = status(&app, "claude-code", "s-1", json!({"text": "Testing"})).await;
    assert_eq!(code, StatusCode::OK);
    let ids: Vec<&Value> = handed["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| &m["id"])
        .collect();
    assert_eq!(ids, [&first["id"], &second["id"]]);
    // claimed, not yet delivered
    assert_eq!(handed["messages"][0]["state"], "claimed");
    assert_eq!(handed["messages"][0]["delivered_at"], Value::Null);
    // a claimed message is not handed over twice while its claim lasts
    let (_, again) = status(&app, "claude-code", "s-1", json!({"text": "Still testing"})).await;
    assert_eq!(again["messages"], json!([]));

    assert_eq!(
        acknowledge(&app, "s-1", &handed["messages"]).await,
        StatusCode::NO_CONTENT
    );
    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    assert_eq!(thread["messages"][1]["state"], "delivered");
    assert!(thread["messages"][1]["delivered_at"].is_string());
    let (_, other) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-2")
        ),
        None,
    )
    .await;
    assert_eq!(other["messages"][0]["state"], "queued");
    // acknowledging again, or another session's message, changes nothing
    assert_eq!(
        acknowledge(&app, "s-2", &handed["messages"]).await,
        StatusCode::NO_CONTENT
    );
    let (_, other) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-2")
        ),
        None,
    )
    .await;
    assert_eq!(other["messages"][0]["state"], "queued");
}

#[tokio::test]
async fn a_message_whose_handing_over_was_never_acknowledged_is_handed_over_again() {
    let app = app();
    status(&app, "claude-code", "s-1", json!({"text": "Building"})).await;
    let (_, sent) = message(&app, "s-1", "Use the v2 endpoint.").await;
    // the CLI was killed before it printed the message
    let (_, handed) = status(&app, "claude-code", "s-1", json!({"text": "Testing"})).await;
    assert_eq!(handed["messages"][0]["id"], sent["id"]);

    // a minute later, the claim has expired
    let db = rusqlite::Connection::open(app.state.config().db_path()).unwrap();
    db.execute(
        "UPDATE session_messages SET claimed_at = ?1",
        [crate_iso(
            chrono::Utc::now() - chrono::Duration::seconds(61),
        )],
    )
    .unwrap();
    let (_, again) = status(&app, "claude-code", "s-1", json!({"text": "Still testing"})).await;
    assert_eq!(again["messages"][0]["id"], sent["id"]);
    assert_eq!(again["messages"][0]["text"], "Use the v2 endpoint.");
}

/// A time as the core stores it.
fn crate_iso(at: chrono::DateTime<chrono::Utc>) -> String {
    at.format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string()
}

#[tokio::test]
async fn a_message_sent_twice_with_its_local_id_is_one_message() {
    let app = app();
    status(&app, "claude-code", "s-1", json!({"text": "Building"})).await;
    let path = format!(
        "/api/v1/sessions/claude-code/{}/messages",
        common::sid(&app, "claude-code", "s-1")
    );
    let send = || {
        call(
            &app,
            "POST",
            &path,
            Some(json!({ "text": "Use the v2 endpoint.", "local_id": "l-1" })),
        )
    };
    let (code, first) = send().await;
    assert_eq!(code, StatusCode::CREATED);
    let (code, again) = send().await;
    assert_eq!(code, StatusCode::CREATED);
    assert_eq!(again["id"], first["id"]);
    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    assert_eq!(thread["messages"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_queued_message_can_be_deleted_and_a_delivered_one_cannot() {
    let app = app();
    status(&app, "claude-code", "s-1", json!({"text": "Building"})).await;
    let (_, queued) = message(&app, "s-1", "Never mind.").await;
    assert_eq!(
        delete_message(&app, "s-1", &queued["id"]).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        delete_message(&app, "s-1", &queued["id"]).await,
        StatusCode::NOT_FOUND
    );

    let (_, sent) = message(&app, "s-1", "Use the v2 endpoint.").await;
    // a message is deleted only from its own session
    status(&app, "claude-code", "s-2", json!({"text": "Elsewhere"})).await;
    assert_eq!(
        delete_message(&app, "s-2", &sent["id"]).await,
        StatusCode::NOT_FOUND
    );
    // being handed over, it can no longer be taken back
    let (_, handed) = status(&app, "claude-code", "s-1", json!({"text": "Testing"})).await;
    assert_eq!(
        delete_message(&app, "s-1", &sent["id"]).await,
        StatusCode::CONFLICT
    );
    acknowledge(&app, "s-1", &handed["messages"]).await;
    assert_eq!(
        delete_message(&app, "s-1", &sent["id"]).await,
        StatusCode::CONFLICT
    );

    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    assert_eq!(thread["messages"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_message_needs_a_session_and_its_text() {
    let app = app();
    let (code, _) = message(&app, "s-nope", "Anyone?").await;
    assert_eq!(code, StatusCode::NOT_FOUND);
    status(&app, "claude-code", "s-1", json!({"text": "Building"})).await;
    for text in ["   ".to_string(), "é".repeat(4001)] {
        let (code, refused) = message(&app, "s-1", &text).await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    }
    let (code, _) = message(&app, "s-1", &"é".repeat(4000)).await;
    assert_eq!(code, StatusCode::CREATED);
}

#[tokio::test]
async fn messages_are_announced_when_sent_delivered_and_deleted() {
    let app = app();
    status(&app, "claude-code", "s-1", json!({"text": "Building"})).await;
    let mut notices = app.state.events().subscribe();
    let (_, sent) = message(&app, "s-1", "Use the v2 endpoint.").await;
    let notice = notices.recv().await.unwrap();
    assert_eq!(notice.kind, "session_message_sent");
    assert_eq!(notice.session.unwrap()["message"]["id"], sent["id"]);

    let (_, other) = message(&app, "s-1", "Never mind.").await;
    notices.recv().await.unwrap();
    delete_message(&app, "s-1", &other["id"]).await;
    let notice = notices.recv().await.unwrap();
    assert_eq!(notice.kind, "session_message_deleted");
    assert_eq!(notice.session.unwrap()["message"]["id"], other["id"]);

    let (_, handed) = status(&app, "claude-code", "s-1", json!({"text": "Testing"})).await;
    assert_eq!(notices.recv().await.unwrap().kind, "session_status");
    // delivered once the CLI acknowledges what it printed
    acknowledge(&app, "s-1", &handed["messages"]).await;
    let notice = notices.recv().await.unwrap();
    assert_eq!(notice.kind, "session_messages_delivered");
    assert_eq!(notice.session.unwrap()["messages"][0]["id"], sent["id"]);
}

#[tokio::test]
async fn a_queued_message_keeps_its_session_from_the_sweep() {
    let app = app();
    status(&app, "claude-code", "s-queued", json!({"text": "Planning"})).await;
    message(&app, "s-queued", "Use the v2 endpoint.").await;
    status(
        &app,
        "claude-code",
        "s-delivered",
        json!({"text": "Planning"}),
    )
    .await;
    message(&app, "s-delivered", "Use the v2 endpoint.").await;
    let (_, handed) = status(
        &app,
        "claude-code",
        "s-delivered",
        json!({"text": "Received"}),
    )
    .await;
    acknowledge(&app, "s-delivered", &handed["messages"]).await;
    let later = chrono::Utc::now() + chrono::Duration::days(1);
    app.state.reviews().sweep_history_before(later).unwrap();
    let (_, listing) = call(&app, "GET", "/api/v1/sessions", None).await;
    let ids: Vec<&str> = listing["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["agent_session"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["s-queued"]);
}

#[tokio::test]
async fn a_message_sent_between_two_statuses_has_a_time_between_theirs() {
    let app = app();
    status(&app, "claude-code", "s-1", json!({"text": "Reading"})).await;
    let (_, sent) = message(&app, "s-1", "Use the v2 endpoint.").await;
    status(&app, "claude-code", "s-1", json!({"text": "Switching"})).await;
    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    let reading = thread["statuses"][0]["at"].as_str().unwrap();
    let switching = thread["statuses"][1]["at"].as_str().unwrap();
    let sent = sent["sent_at"].as_str().unwrap();
    assert_eq!(thread["messages"][0]["sent_at"], sent);
    assert!(
        reading < sent && sent < switching,
        "{reading} {sent} {switching}"
    );
}

#[tokio::test]
async fn a_status_answers_with_the_open_stage() {
    let app = app();
    // no stage was started yet
    let (_, answer) = status(&app, "claude-code", "s-1", json!({"text": "Reading"})).await;
    assert_eq!(answer["stage"], Value::Null);

    let (_, answer) = status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "Add rate limiting", "kind": "start"}),
    )
    .await;
    assert_eq!(answer["stage"]["text"], "Add rate limiting");
    assert!(answer["stage"]["at"].is_string());

    // a step and a note stay in the stage
    let (_, answer) = status(&app, "claude-code", "s-1", json!({"text": "Testing"})).await;
    assert_eq!(answer["stage"]["text"], "Add rate limiting");
    let (_, answer) = status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "A summary", "kind": "note"}),
    )
    .await;
    assert_eq!(answer["stage"]["text"], "Add rate limiting");

    // the newest stage is the open one
    let (_, answer) = status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "Fix the tests", "kind": "start"}),
    )
    .await;
    assert_eq!(answer["stage"]["text"], "Fix the tests");

    // finishing closes it, and a note does not open it again
    let (_, answer) = status(&app, "claude-code", "s-1", json!({"kind": "done"})).await;
    assert_eq!(answer["stage"], Value::Null);
    let (_, answer) = status(
        &app,
        "claude-code",
        "s-1",
        json!({"text": "A last word", "kind": "note"}),
    )
    .await;
    assert_eq!(answer["stage"], Value::Null);

    // a step after the end says the agent is working again
    let (_, answer) = status(&app, "claude-code", "s-1", json!({"text": "One more"})).await;
    assert_eq!(answer["stage"]["text"], "Fix the tests");

    // another session has its own
    let (_, answer) = status(&app, "claude-code", "s-2", json!({"text": "Elsewhere"})).await;
    assert_eq!(answer["stage"], Value::Null);
}

#[tokio::test]
async fn a_new_app_takes_statuses() {
    let app = common::app_as_new();
    let (code, body) = status(&app, "claude-code", "s-1", json!({"text": "Building"})).await;
    assert!(code.is_success(), "{body}");
}

#[tokio::test]
async fn a_session_says_how_its_agent_can_be_resumed_and_typed_into() {
    let app = app();
    for (agent, resume, while_running) in [
        ("claude-code", true, true),
        ("codex", true, false),
        ("gemini", false, false),
    ] {
        status(&app, agent, "s-1", json!({"text": "Working"})).await;
        let (_, thread) = call(
            &app,
            "GET",
            &format!(
                "/api/v1/sessions/{agent}/{}",
                common::sid(&app, agent, "s-1")
            ),
            None,
        )
        .await;
        assert_eq!(
            thread["session"]["resume"],
            json!({"resume": resume, "while_running": while_running}),
            "{agent}"
        );
        // the agents Pinrail resumes are those it types messages into
        assert_eq!(thread["session"]["types"], resume, "{agent}");
    }
}

#[tokio::test]
async fn a_session_is_named_after_an_element_by_its_id() {
    let app = app();
    let (code, _) = call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/s-name/status",
        Some(json!({"text": "Working"})),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-name")
        ),
        None,
    )
    .await;
    let session = &thread["session"];
    let id = common::sid(&app, "claude-code", "s-name");
    let (number, name) = pinrail_core::elements::name_of("claude-code", &id);
    assert_eq!(session["element"], number);
    assert_eq!(session["generated_name"], name.as_str());
    let element = pinrail_core::elements::by_number(number).expect("a known element");
    assert!(name.ends_with(&format!(" {}", element.name)), "{name}");
    // no name of the person's
    assert!(session["name"].is_null());
}

#[tokio::test]
async fn the_person_renames_a_session_and_can_give_it_back_its_own_name() {
    let app = app();
    let (code, _) = call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/s-rename/status",
        Some(json!({"text": "Working"})),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    let path = &format!(
        "/api/v1/sessions/claude-code/{}",
        common::sid(&app, "claude-code", "s-rename")
    );
    let name = |thread: &Value| thread["session"]["name"].clone();
    let (_, thread) = call(&app, "GET", path, None).await;
    let generated = thread["session"]["generated_name"].clone();
    assert!(generated.is_string());

    let (code, _) = call(
        &app,
        "PATCH",
        path,
        Some(json!({"name": "  Login redirect  "})),
    )
    .await;
    assert_eq!(code, StatusCode::NO_CONTENT);
    let (_, thread) = call(&app, "GET", path, None).await;
    assert_eq!(name(&thread), "Login redirect");
    // the generated name and the element stay
    assert_eq!(thread["session"]["generated_name"], generated);
    let element = thread["session"]["element"].clone();
    assert!(element.is_u64());

    // null clears the person's name
    let (code, _) = call(&app, "PATCH", path, Some(json!({"name": null}))).await;
    assert_eq!(code, StatusCode::NO_CONTENT);
    let (_, thread) = call(&app, "GET", path, None).await;
    assert!(name(&thread).is_null());
    assert_eq!(thread["session"]["generated_name"], generated);
    assert_eq!(thread["session"]["element"], element);

    for bad in [
        json!({"name": "   "}),
        json!({"name": "a".repeat(61)}),
        json!({"name": "two\nlines"}),
        json!({}),
    ] {
        let (code, _) = call(&app, "PATCH", path, Some(bad.clone())).await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    }
    let (code, _) = call(
        &app,
        "PATCH",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-none")
        ),
        Some(json!({"name": "X"})),
    )
    .await;
    assert_eq!(code, StatusCode::NOT_FOUND);

    // an agent cannot rename it
    let (code, _) = common::call_as(&app, "PATCH", path, Some(json!({"name": "Mine"})), &[]).await;
    assert_eq!(code, StatusCode::UNAUTHORIZED);
    let (_, thread) = call(&app, "GET", path, None).await;
    assert!(name(&thread).is_null());
}

#[tokio::test]
async fn a_session_is_found_by_its_name() {
    let app = app();
    call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/s-found/status",
        Some(json!({"text": "Working"})),
    )
    .await;
    let path = &format!(
        "/api/v1/sessions/claude-code/{}",
        common::sid(&app, "claude-code", "s-found")
    );
    call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/s-other/status",
        Some(json!({"text": "Working"})),
    )
    .await;
    call(&app, "PATCH", path, Some(json!({"name": "Quartz Fox"}))).await;
    let (_, found) = call(&app, "GET", "/api/v1/sessions?q=quartz%20fox", None).await;
    let ids: Vec<&str> = found["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["agent_session"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["s-found"]);
    // and by the name Pinrail derives
    let other = common::sid(&app, "claude-code", "s-other");
    let (_, generated) = pinrail_core::elements::name_of("claude-code", &other);
    let (_, found) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions?q={}", generated.replace(' ', "%20")),
        None,
    )
    .await;
    let ids: Vec<&str> = found["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["agent_session"].as_str().unwrap())
        .collect();
    assert!(ids.contains(&"s-other"), "{generated}: {ids:?}");
}

#[tokio::test]
async fn the_elements_are_served_with_their_place_and_description() {
    let app = app();
    let (code, body) = call(&app, "GET", "/api/v1/elements", None).await;
    assert_eq!(code, StatusCode::OK);
    let elements = body["elements"].as_array().unwrap();
    assert_eq!(elements.len(), 118);
    assert_eq!(elements[0]["symbol"], "H");
    assert_eq!(elements[0]["rarity"], "common");
    assert_eq!(elements[0]["row"], 1);
    assert_eq!(elements[0]["column"], 1);
    assert!(elements[0]["description"].as_str().unwrap().ends_with('.'));

    // with how many sessions each names, archived ones included
    call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/s-counted/status",
        Some(json!({"text": "Working"})),
    )
    .await;
    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-counted")
        ),
        None,
    )
    .await;
    let number = thread["session"]["element"].as_u64().unwrap() as usize;
    call(
        &app,
        "PUT",
        &format!(
            "/api/v1/sessions/claude-code/{}/archive",
            common::sid(&app, "claude-code", "s-counted")
        ),
        None,
    )
    .await;
    let (_, body) = call(&app, "GET", "/api/v1/elements", None).await;
    let elements = body["elements"].as_array().unwrap();
    assert_eq!(elements[number - 1]["sessions"], 1);
    let total: u64 = elements
        .iter()
        .map(|e| e["sessions"].as_u64().unwrap())
        .sum();
    assert_eq!(total, 1);
}

#[tokio::test]
async fn the_sessions_of_an_element_are_listed_by_its_number() {
    let app = app();
    for id in ["s-el-1", "s-el-2", "s-el-3"] {
        call(
            &app,
            "POST",
            &format!("/api/v1/sessions/claude-code/{id}/status"),
            Some(json!({"text": "Working"})),
        )
        .await;
    }
    let (_, thread) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-el-2")
        ),
        None,
    )
    .await;
    let element = thread["session"]["element"].as_u64().unwrap();
    let (code, found) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions?element={element}"),
        None,
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    for s in found["sessions"].as_array().unwrap() {
        assert_eq!(s["element"], element);
    }
    assert!(
        found["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["agent_session"] == "s-el-2")
    );
    let (code, _) = call(&app, "GET", "/api/v1/sessions?element=hydrogen", None).await;
    assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn a_message_sent_from_another_session_names_it() {
    let app = app();
    status(&app, "claude-code", "child", json!({"text": "Fixing"})).await;
    status(&app, "codex", "parent", json!({"text": "Delegating"})).await;
    let child = common::sid(&app, "claude-code", "child");
    let parent = common::sid(&app, "codex", "parent");
    let path = format!("/api/v1/sessions/claude-code/{child}/messages");

    let (code, sent) = call(
        &app,
        "POST",
        &path,
        Some(json!({"text": "Add a test", "from": {"agent": "codex", "session": "parent"}})),
    )
    .await;
    assert_eq!(code, StatusCode::CREATED, "{sent}");
    assert_eq!(sent["from"], json!({"agent": "codex", "id": parent}));
    let (_, mine) = message(&app, "child", "From me").await;
    assert_eq!(mine["from"], Value::Null);

    let (_, thread) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{child}"),
        None,
    )
    .await;
    let from: Vec<&Value> = thread["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| &m["from"])
        .collect();
    let generated = pinrail_core::elements::name_of("codex", &parent).1;
    assert_eq!(
        from,
        [
            &json!({"agent": "codex", "id": parent, "name": generated, "relation": "other"}),
            &Value::Null
        ]
    );

    // a session Pinrail does not know sends nothing
    let (code, refused) = call(
        &app,
        "POST",
        &path,
        Some(json!({"text": "Hi", "from": {"agent": "codex", "session": "nobody"}})),
    )
    .await;
    assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
}

/// What the CLI sends from a clone of `other/lib` in a checkout of `acme`.
fn nested() -> Value {
    json!({"repo": "other/lib", "ref": "v2", "folder": "/work/app/vendor/lib", "inside": "acme"})
}

/// Reports a status of the session `s-1` from `origin`.
async fn works_at(app: &App, origin: Value) {
    let path = "/api/v1/sessions/claude-code/s-1/status";
    let body = json!({"text": "Working", "origin": origin});
    let (status, answer) = call(app, "POST", path, Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{answer}");
}

/// The repository, branch and folder of the session `s-1`.
fn place(app: &App) -> [Option<String>; 3] {
    let id = common::sid(app, "claude-code", "s-1");
    let session = common::db(app)
        .session("claude-code", &id, chrono::Utc::now())
        .unwrap()
        .unwrap();
    [session.repo, session.reference, session.folder]
}

fn at(repo: &str, reference: &str, folder: &str) -> [Option<String>; 3] {
    [repo, reference, folder].map(|v| Some(v.to_string()))
}

/// The names of the repositories the app has a row for, shown or not.
fn repos(app: &App) -> Vec<String> {
    let (_, added) = common::db(app).repos_after(0).unwrap();
    added.into_iter().map(|(name, _)| name).collect()
}

#[tokio::test]
async fn a_command_from_a_clone_nested_in_the_checkout_leaves_the_session_there() {
    let app = app();
    let acme = json!({"repo": "acme", "ref": "main", "folder": "/work/app"});
    works_at(&app, acme).await;
    works_at(&app, nested()).await;
    assert_eq!(place(&app), at("acme", "main", "/work/app"));

    // its questions and reviews are filed where it works
    for mut body in [
        question("claude-code", Some("s-1"), "Go on?"),
        review("claude-code", Some("s-1"), "The change"),
    ] {
        body["origin"] = nested();
        body["origin"]["workflow"] = json!("release");
        let id = send(&app, body).await;
        let (_, sent) = call(&app, "GET", &format!("/api/v1/reviews/{id}"), None).await;
        assert_eq!(
            sent["origin"],
            json!({"repo": "acme", "ref": "main", "folder": "/work/app", "workflow": "release"})
        );
    }
    assert_eq!(place(&app), at("acme", "main", "/work/app"));
    assert_eq!(repos(&app), ["acme"]);
}

#[tokio::test]
async fn a_session_moves_to_a_repository_elsewhere_and_to_a_worktree_of_its_own() {
    let app = app();
    works_at(&app, json!({"repo": "acme", "ref": "main"})).await;
    // a worktree in the checkout: the same repository, another branch
    works_at(&app, json!({"repo": "acme", "ref": "fix"})).await;
    let [repo, reference, _] = place(&app);
    assert_eq!(
        (repo.unwrap(), reference.unwrap()),
        ("acme".into(), "fix".into())
    );
    works_at(&app, json!({"repo": "acme/api", "ref": "main"})).await;
    assert_eq!(place(&app)[0].as_deref(), Some("acme/api"));
    // a clone in a checkout that the session does not work in
    works_at(&app, nested()).await;
    assert_eq!(place(&app)[0].as_deref(), Some("other/lib"));
}

#[tokio::test]
async fn a_session_in_no_repository_takes_that_of_a_nested_clone() {
    let app = app();
    works_at(&app, json!({"folder": "/work"})).await;
    works_at(&app, nested()).await;
    assert_eq!(place(&app)[0].as_deref(), Some("other/lib"));
}

#[tokio::test]
async fn a_session_moved_to_a_nested_clone_by_name_stays_there_until_it_goes_back() {
    let app = app();
    let acme = || json!({"repo": "acme", "ref": "main"});
    works_at(&app, acme()).await;
    // the CLI sends no `inside` for a repository given with --origin
    works_at(&app, json!({"repo": "other/lib", "ref": "v2"})).await;
    assert_eq!(place(&app)[0].as_deref(), Some("other/lib"));
    works_at(&app, nested()).await;
    assert_eq!(place(&app)[0].as_deref(), Some("other/lib"));
    works_at(&app, acme()).await;
    assert_eq!(place(&app)[0].as_deref(), Some("acme"));
}
