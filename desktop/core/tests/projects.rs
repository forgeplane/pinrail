//! Projects: named sets of repositories the person makes in the app. A
//! review or a session names only its repository, and carries the project
//! that repository is in when it is read.

use axum::http::StatusCode;
use serde_json::{Value, json};

use crate::common;
use common::{App, app, call};

fn review(repo: &str, session: &str, title: &str) -> Value {
    json!({
        "plugin": "list",
        "title": title,
        "origin": {"repo": repo, "ref": "main"},
        "requested_by": "claude-code",
        "session": session,
        "payload": {"groups": [{"title": "g", "items": [{"id": 1, "title": "x"}]}]}
    })
}

async fn send(app: &App, body: Value) -> String {
    let (status, sent) = call(app, "POST", "/api/v1/reviews", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{sent}");
    sent["id"].as_str().unwrap().to_string()
}

async fn create(app: &App, body: Value) -> Value {
    let (status, project) = call(app, "POST", "/api/v1/projects", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{project}");
    project
}

async fn listing(app: &App) -> Value {
    let (status, listing) = call(app, "GET", "/api/v1/projects", None).await;
    assert_eq!(status, StatusCode::OK, "{listing}");
    listing
}

async fn move_repo(app: &App, repo: &str, project: Value) -> StatusCode {
    let path = format!("/api/v1/repos/{}/project", repo.replace('/', "%2F"));
    call(app, "PUT", &path, Some(json!({ "project_id": project })))
        .await
        .0
}

fn repos(project: &Value) -> Vec<&str> {
    project["repos"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["repo"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn a_project_groups_its_repositories_and_lists_the_others_apart() {
    let app = app();
    send(&app, review("forgeplane/pinrail", "s-1", "Schema")).await;
    send(&app, review("forgeplane/pinrail-infra", "s-2", "Bucket")).await;
    send(&app, review("acme/api", "s-3", "Rate limits")).await;

    let project = create(
        &app,
        json!({"name": "  Pinrail ", "repos": ["forgeplane/pinrail", "forgeplane/pinrail-infra"]}),
    )
    .await;
    assert!(project["id"].as_str().unwrap().starts_with("p_"));
    assert_eq!(project["name"], "Pinrail");
    assert_eq!(
        repos(&project),
        ["forgeplane/pinrail", "forgeplane/pinrail-infra"]
    );
    // what waits in it, from both repositories
    assert_eq!(project["waiting"], 2);
    assert_eq!(project["sessions"], 2);
    assert!(project["last_at"].is_string());

    let listing = listing(&app).await;
    assert_eq!(listing["projects"].as_array().unwrap().len(), 1);
    let loose: Vec<&str> = listing["loose"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["repo"].as_str().unwrap())
        .collect();
    assert_eq!(loose, ["acme/api"]);
    assert_eq!(listing["loose"][0]["waiting"], 1);
}

#[tokio::test]
async fn a_repository_counts_its_open_work_items() {
    let app = app();
    let repo = "forgeplane/pinrail";
    let mut keys = Vec::new();
    for title in ["Open", "In progress", "Done", "Cancelled"] {
        let body = json!({"repo": repo, "title": title});
        let (status, item) = call(&app, "POST", "/api/v1/items", Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{item}");
        keys.push(item["key"].as_str().unwrap().to_string());
    }
    for (key, status) in keys[1..].iter().zip(["in_progress", "done", "cancelled"]) {
        let path = format!("/api/v1/items/{key}");
        let (code, item) = call(&app, "PATCH", &path, Some(json!({"status": status}))).await;
        assert_eq!(code, StatusCode::OK, "{item}");
    }
    send(&app, review("acme/api", "s-1", "Rate limits")).await;

    let listing = listing(&app).await;
    let counts: Vec<_> = listing["loose"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["repo"].as_str().unwrap(), r["open_items"].as_u64()))
        .collect();
    assert_eq!(counts, [("acme/api", Some(0)), (repo, Some(2))]);
}

#[tokio::test]
async fn the_listing_has_the_old_prefixes_that_still_find_items() {
    let app = app();
    for (repo, title) in [("deep", "One"), ("deep", "Two"), ("acme/web", "Three")] {
        let body = json!({"repo": repo, "title": title});
        let (status, item) = call(&app, "POST", "/api/v1/items", Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{item}");
    }
    assert_eq!(listing(&app).await["old_prefixes"], json!({}));

    // the prefix of a repository that is listed no more, as its items moved
    for key in ["DEE-1", "DEE-2"] {
        let path = format!("/api/v1/items/{key}");
        let (code, item) = call(&app, "PATCH", &path, Some(json!({"repo": "me/blink"}))).await;
        assert_eq!(code, StatusCode::OK, "{item}");
    }
    // and one that was changed, each with the highest number it has given
    let (code, changed) = call(
        &app,
        "PATCH",
        "/api/v1/repos/acme%2Fweb",
        Some(json!({"prefix": "SITE"})),
    )
    .await;
    assert!(code.is_success(), "{changed}");
    assert_eq!(
        listing(&app).await["old_prefixes"],
        json!({"DEE": 2, "WEB": 1})
    );
}

#[tokio::test]
async fn reviews_and_sessions_name_their_project_and_filter_by_it() {
    let app = app();
    let schema = send(&app, review("forgeplane/pinrail", "s-1", "Schema")).await;
    let bucket = send(&app, review("forgeplane/pinrail-infra", "s-2", "Bucket")).await;
    send(&app, review("acme/api", "s-3", "Rate limits")).await;
    let project = create(
        &app,
        json!({"name": "Pinrail", "repos": ["forgeplane/pinrail"]}),
    )
    .await;
    let id = project["id"].as_str().unwrap();

    // the review sent before the project existed names it now
    let (_, read) = call(&app, "GET", &format!("/api/v1/reviews/{schema}"), None).await;
    assert_eq!(
        read["project"],
        json!({"id": id, "name": "Pinrail", "color": "red", "emoji": null, "image": null})
    );
    let (_, read) = call(&app, "GET", &format!("/api/v1/reviews/{bucket}"), None).await;
    assert_eq!(read["project"], Value::Null);
    // and one sent after it names it as it is created
    let sent = call(
        &app,
        "POST",
        "/api/v1/reviews",
        Some(review("forgeplane/pinrail", "s-1", "Docs")),
    )
    .await
    .1;
    assert_eq!(sent["project"]["id"], id);

    // a repository added later brings its reviews and sessions with it
    assert_eq!(
        move_repo(&app, "forgeplane/pinrail-infra", json!(id)).await,
        StatusCode::NO_CONTENT
    );
    let (_, listed) = call(&app, "GET", &format!("/api/v1/reviews?project={id}"), None).await;
    let mut titles: Vec<&str> = listed["reviews"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["title"].as_str().unwrap())
        .collect();
    titles.sort();
    assert_eq!(titles, ["Bucket", "Docs", "Schema"]);
    assert_eq!(listed["total"], 3);

    let (_, sessions) = call(&app, "GET", &format!("/api/v1/sessions?project={id}"), None).await;
    let mut ids: Vec<&str> = sessions["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["agent_session"].as_str().unwrap())
        .collect();
    ids.sort();
    assert_eq!(ids, ["s-1", "s-2"]);
    assert_eq!(sessions["sessions"][0]["project"]["name"], "Pinrail");

    let (_, session) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-3")
        ),
        None,
    )
    .await;
    assert_eq!(session["session"]["project"], Value::Null);
}

#[tokio::test]
async fn a_repository_is_in_one_project_and_moves_between_them() {
    let app = app();
    send(&app, review("forgeplane/pinrail", "s-1", "Schema")).await;
    let pinrail = create(
        &app,
        json!({"name": "Pinrail", "repos": ["forgeplane/pinrail"]}),
    )
    .await;
    let other = create(&app, json!({"name": "Other"})).await;
    let other_id = other["id"].as_str().unwrap();

    // moving it into another project takes it out of the first
    assert_eq!(
        move_repo(&app, "forgeplane/pinrail", json!(other_id)).await,
        StatusCode::NO_CONTENT
    );
    let listing = listing(&app).await;
    let by_name = |name: &str| {
        listing["projects"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == name)
            .unwrap()
            .clone()
    };
    assert_eq!(repos(&by_name("Other")), ["forgeplane/pinrail"]);
    assert!(repos(&by_name("Pinrail")).is_empty());

    // a new project with a repository of another takes it too
    create(
        &app,
        json!({"name": "Third", "repos": ["forgeplane/pinrail"]}),
    )
    .await;
    let listing = self::listing(&app).await;
    let owners: Vec<&str> = listing["projects"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| repos(p).contains(&"forgeplane/pinrail"))
        .map(|p| p["name"].as_str().unwrap())
        .collect();
    assert_eq!(owners, ["Third"]);

    // out of every project, it is listed apart; a repository typed in that
    // nothing has sent from yet can be put in one too
    assert_eq!(
        move_repo(&app, "forgeplane/pinrail", Value::Null).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        move_repo(&app, "acme/web", json!(pinrail["id"])).await,
        StatusCode::NO_CONTENT
    );
    let listing = self::listing(&app).await;
    assert_eq!(listing["loose"][0]["repo"], "forgeplane/pinrail");
    assert_eq!(listing["loose"][0]["sessions"], 1);
    assert_eq!(
        repos(
            listing["projects"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["name"] == "Pinrail")
                .unwrap()
        ),
        ["acme/web"]
    );

    assert_eq!(
        move_repo(&app, "acme/web", json!("p_unknown")).await,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn a_project_is_renamed_and_deleted_without_touching_its_work() {
    let app = app();
    let review = send(&app, review("forgeplane/pinrail", "s-1", "Schema")).await;
    let project = create(
        &app,
        json!({"name": "Pinrail", "repos": ["forgeplane/pinrail"]}),
    )
    .await;
    let id = project["id"].as_str().unwrap();

    let (status, renamed) = call(
        &app,
        "PATCH",
        &format!("/api/v1/projects/{id}"),
        Some(json!({"name": "Pinrail app"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{renamed}");
    assert_eq!(renamed["name"], "Pinrail app");
    let (_, read) = call(&app, "GET", &format!("/api/v1/reviews/{review}"), None).await;
    assert_eq!(read["project"]["name"], "Pinrail app");

    let (status, _) = call(&app, "DELETE", &format!("/api/v1/projects/{id}"), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, read) = call(&app, "GET", &format!("/api/v1/reviews/{review}"), None).await;
    assert_eq!(read["project"], Value::Null);
    assert_eq!(read["title"], "Schema");
    let listing = listing(&app).await;
    assert_eq!(listing["projects"], json!([]));
    assert_eq!(listing["loose"][0]["repo"], "forgeplane/pinrail");

    for (method, body) in [("PATCH", Some(json!({"name": "x"}))), ("DELETE", None)] {
        let (status, _) = call(&app, method, &format!("/api/v1/projects/{id}"), body).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{method}");
    }
}

#[tokio::test]
async fn a_name_must_be_given_short_and_unused() {
    let app = app();
    create(&app, json!({"name": "Pinrail"})).await;
    let long = "x".repeat(81);
    for (body, path) in [
        (json!({"name": "pinrail"}), "/name"),
        (json!({"name": "   "}), "/name"),
        (json!({"name": long}), "/name"),
        (json!({}), "/name"),
        (json!({"name": "Ok", "repos": ["a", " "]}), "/repos/1"),
        (json!({"name": "Ok", "repos": "a"}), "/repos"),
    ] {
        let (status, refused) = call(&app, "POST", "/api/v1/projects", Some(body.clone())).await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{body}: {refused}"
        );
        assert!(refused.to_string().contains(path), "{body}: {refused}");
    }
    // nothing was created by a refused request
    assert_eq!(listing(&app).await["projects"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn every_change_is_announced() {
    let app = app();
    let kinds = |app: &App| {
        app.state
            .events()
            .after(0, 100)
            .unwrap()
            .into_iter()
            .filter(|n| n.kind == "projects_changed")
            .count()
    };
    let project = create(&app, json!({"name": "Pinrail"})).await;
    let id = project["id"].as_str().unwrap();
    move_repo(&app, "acme/api", json!(id)).await;
    call(
        &app,
        "PATCH",
        &format!("/api/v1/projects/{id}"),
        Some(json!({"name": "P"})),
    )
    .await;
    call(&app, "DELETE", &format!("/api/v1/projects/{id}"), None).await;
    assert_eq!(kinds(&app), 4);
}

#[tokio::test]
async fn a_project_has_an_optional_description_that_can_be_changed_or_removed() {
    let app = app();
    let project = create(
        &app,
        json!({"name": "Pinrail", "description": "  The app, its plugins and its site  "}),
    )
    .await;
    assert_eq!(project["description"], "The app, its plugins and its site");
    let id = project["id"].as_str().unwrap();
    let path = format!("/api/v1/projects/{id}");

    // a new description leaves the name as it is
    let (status, changed) = call(
        &app,
        "PATCH",
        &path,
        Some(json!({"description": "The app"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    assert_eq!(changed["name"], "Pinrail");
    assert_eq!(changed["description"], "The app");
    // and a new name the description
    let (_, changed) = call(&app, "PATCH", &path, Some(json!({"name": "Pinrail app"}))).await;
    assert_eq!(changed["description"], "The app");
    // empty or null removes it
    for gone in [json!(""), Value::Null] {
        call(&app, "PATCH", &path, Some(json!({"description": "again"}))).await;
        let (_, changed) = call(&app, "PATCH", &path, Some(json!({ "description": gone }))).await;
        assert_eq!(changed["description"], Value::Null, "{gone}");
    }
    // one without a description has none
    let other = create(&app, json!({"name": "Other"})).await;
    assert_eq!(other["description"], Value::Null);

    let long = "x".repeat(281);
    let (status, refused) = call(&app, "PATCH", &path, Some(json!({ "description": long }))).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(refused.to_string().contains("/description"), "{refused}");
    let (status, _) = call(&app, "PATCH", &path, Some(json!({}))).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn a_project_has_an_optional_colour_and_emoji_that_its_reviews_and_sessions_carry() {
    let app = app();
    let review = send(&app, review("forgeplane/pinrail", "s-1", "Schema")).await;
    let project = create(
        &app,
        json!({"name": "Pinrail", "color": "blue", "emoji": "🚂", "repos": ["forgeplane/pinrail"]}),
    )
    .await;
    assert_eq!(project["color"], "blue");
    assert_eq!(project["emoji"], "🚂");
    let id = project["id"].as_str().unwrap();

    // a review and a session name the project with its avatar
    let (_, read) = call(&app, "GET", &format!("/api/v1/reviews/{review}"), None).await;
    assert_eq!(
        read["project"],
        json!({"id": id, "name": "Pinrail", "color": "blue", "emoji": "🚂", "image": null})
    );
    let (_, session) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-1")
        ),
        None,
    )
    .await;
    assert_eq!(session["session"]["project"]["emoji"], "🚂");

    // each is changed or removed on its own
    let path = format!("/api/v1/projects/{id}");
    let (_, changed) = call(&app, "PATCH", &path, Some(json!({"color": "green"}))).await;
    assert_eq!(changed["color"], "green");
    assert_eq!(changed["emoji"], "🚂");
    let (_, changed) = call(&app, "PATCH", &path, Some(json!({"emoji": null}))).await;
    assert_eq!(changed["emoji"], Value::Null);
    assert_eq!(changed["color"], "green");
    // up to three letters or digits
    for letters in ["PR", "API", "v2"] {
        let (_, changed) = call(&app, "PATCH", &path, Some(json!({ "emoji": letters }))).await;
        assert_eq!(changed["emoji"], letters);
    }
    // one emoji, even made of several characters
    let (status, _) = call(&app, "PATCH", &path, Some(json!({"emoji": "👩🏽‍💻"}))).await;
    assert_eq!(status, StatusCode::OK);
    // one made without them takes a colour of its own and no emoji
    let plain = create(&app, json!({"name": "Plain"})).await;
    assert_eq!(
        (plain["color"].clone(), plain["emoji"].clone()),
        (json!("red"), Value::Null)
    );

    for (body, path_part) in [
        (json!({"color": "chartreuse"}), "/color"),
        (json!({"emoji": "four"}), "/emoji"),
        (json!({"emoji": "🚂x"}), "/emoji"),
    ] {
        let (status, refused) = call(&app, "PATCH", &path, Some(body.clone())).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert!(refused.to_string().contains(path_part), "{refused}");
    }
}

/// A request with a raw body, as the app sends an image: the status, the
/// content type and the bytes of the answer.
async fn raw(app: &App, method: &str, path: &str, body: Vec<u8>) -> (StatusCode, String, Vec<u8>) {
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header("host", "127.0.0.1:4747")
        .header("origin", "tauri://localhost")
        .header(
            "authorization",
            format!("Bearer {}", app.state.config().person_token),
        )
        .header("content-type", "image/png")
        .body(Body::from(body))
        .unwrap();
    let response = app.router.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let kind = response
        .headers()
        .get("content-type")
        .map(|v| v.to_str().unwrap().to_string())
        .unwrap_or_default();
    let bytes = response
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec();
    (status, kind, bytes)
}

/// The start of a PNG, which is all the core checks, and some bytes after it.
fn png(fill: u8, len: usize) -> Vec<u8> {
    let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
    bytes.resize(len, fill);
    bytes
}

#[tokio::test]
async fn a_new_project_without_a_colour_takes_the_one_fewest_projects_show() {
    let app = app();
    // the first takes the first colour, as no project shows any yet
    let first = create(&app, json!({"name": "First"})).await;
    assert_eq!(first["color"], "red");
    // a chosen one counts, and the next is the first still unused
    create(&app, json!({"name": "Chosen", "color": "orange"})).await;
    let next = create(&app, json!({"name": "Next"})).await;
    assert_eq!(next["color"], "amber");
    // a colour given is kept, even one already shown
    let again = create(&app, json!({"name": "Again", "color": "red"})).await;
    assert_eq!(again["color"], "red");
    // once every colour is shown, the one fewest show
    for i in 0..13 {
        create(&app, json!({ "name": format!("Fill {i}") })).await;
    }
    let after = create(&app, json!({"name": "After"})).await;
    assert_eq!(after["color"], "orange");
    // an existing project keeps its colour
    let listed = listing(&app).await;
    let kept = listed["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == first["id"]);
    assert_eq!(kept.unwrap()["color"], "red");
}

#[tokio::test]
async fn a_project_takes_a_png_for_its_avatar_which_its_reviews_carry_and_the_sweep_keeps() {
    let app = app();
    let review = send(&app, review("forgeplane/pinrail", "s-1", "Schema")).await;
    let project = create(
        &app,
        json!({"name": "Pinrail", "repos": ["forgeplane/pinrail"]}),
    )
    .await;
    let id = project["id"].as_str().unwrap();
    let path = format!("/api/v1/projects/{id}/image");

    let image = png(7, 4096);
    let (status, _, answer) = raw(&app, "PUT", &path, image.clone()).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&answer)
    );
    let set: Value = serde_json::from_slice(&answer).unwrap();
    let sha = set["image"].as_str().unwrap().to_string();
    assert_eq!(sha.len(), 64);

    // served as a PNG and nothing else
    let (status, kind, served) = raw(&app, "GET", &path, Vec::new()).await;
    assert_eq!((status, kind.as_str()), (StatusCode::OK, "image/png"));
    assert_eq!(served, image);
    // a review in the project names it
    let (_, read) = call(&app, "GET", &format!("/api/v1/reviews/{review}"), None).await;
    assert_eq!(read["project"]["image"], sha);

    // the sweep of unreferenced files leaves it, however old
    let later = chrono::Utc::now() + chrono::Duration::hours(2);
    app.state.attachments().sweep(later).unwrap();
    assert_eq!(raw(&app, "GET", &path, Vec::new()).await.0, StatusCode::OK);

    // removed, the avatar shows the letter again, and the sweep may take the file
    let (status, _, answer) = raw(&app, "DELETE", &path, Vec::new()).await;
    assert_eq!(status, StatusCode::OK);
    let removed: Value = serde_json::from_slice(&answer).unwrap();
    assert_eq!(removed["image"], Value::Null);
    assert_eq!(
        raw(&app, "GET", &path, Vec::new()).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(app.state.attachments().sweep(later).unwrap(), 1);
}

#[tokio::test]
async fn an_avatar_image_must_be_a_png_of_at_most_512_kb() {
    let app = app();
    let project = create(&app, json!({"name": "Pinrail"})).await;
    let path = format!("/api/v1/projects/{}/image", project["id"].as_str().unwrap());
    for (body, said) in [
        (b"GIF89a not a png".to_vec(), "is not a PNG"),
        (png(1, 512 * 1024 + 1), "larger than 512 KB"),
    ] {
        let (status, _, answer) = raw(&app, "PUT", &path, body).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(
            String::from_utf8_lossy(&answer).contains(said),
            "{}",
            String::from_utf8_lossy(&answer)
        );
    }
    assert_eq!(
        raw(&app, "PUT", "/api/v1/projects/p_unknown/image", png(1, 100))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn deleting_a_repository_discards_what_waits_and_deletes_its_reviews_and_sessions() {
    let app = app();
    let waiting = send(&app, review("acme/api", "s-api", "Waiting")).await;
    let decided = send(&app, review("acme/api", "s-api", "Decided")).await;
    let (status, _) = call(
        &app,
        "POST",
        &format!("/api/v1/reviews/{decided}/decision"),
        Some(json!({"data": {"decisions": [{"id": 1, "action": "accept"}], "undecided": []}})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let other = send(&app, review("acme/web", "s-web", "Elsewhere")).await;
    let project = create(
        &app,
        json!({"name": "Acme", "repos": ["acme/api", "acme/web"]}),
    )
    .await;

    let (status, deleted) = call(&app, "DELETE", "/api/v1/repos/acme%2Fapi", None).await;
    assert_eq!(status, StatusCode::OK, "{deleted}");
    assert_eq!(
        deleted,
        json!({"repo": "acme/api", "reviews": 2, "sessions": 1, "items": 0, "discarded": 1})
    );

    // the one that waited was discarded first (the waiting agent's test
    // shows what it is told); its events went with it
    for id in [&waiting, &decided] {
        let (status, _) = call(&app, "GET", &format!("/api/v1/reviews/{id}"), None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{id}");
    }
    let (status, _) = call(
        &app,
        "GET",
        &format!(
            "/api/v1/sessions/claude-code/{}",
            common::sid(&app, "claude-code", "s-api")
        ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // the other repository, its session and the project stay; the deleted
    // repository is in no list
    let (status, _) = call(&app, "GET", &format!("/api/v1/reviews/{other}"), None).await;
    assert_eq!(status, StatusCode::OK);
    let listing = listing(&app).await;
    let acme = listing["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == project["id"])
        .unwrap();
    assert_eq!(repos(acme), ["acme/web"]);
    assert!(!listing.to_string().contains("acme/api"));
}

#[tokio::test]
async fn an_agent_waiting_on_a_deleted_repository_is_told_it_was_discarded() {
    let app = app();
    let waiting = send(&app, review("acme/api", "s-api", "Waiting")).await;
    let router = app.router.clone();
    let path = format!("/api/v1/reviews/{waiting}/wait?timeout=20");
    let waiter = tokio::spawn(async move {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;
        let request = Request::get(path)
            .header("host", "127.0.0.1:4747")
            .body(Body::empty())
            .unwrap();
        let response = router.oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null),
        )
    });
    // the wait is listening before the repository goes
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    let (status, _) = call(&app, "DELETE", "/api/v1/repos/acme%2Fapi", None).await;
    assert_eq!(status, StatusCode::OK);

    let (status, answer) = waiter.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["status"], "discarded");
    assert!(
        answer["discarded_reason"]
            .as_str()
            .unwrap()
            .contains("deleted this repository"),
        "{answer}"
    );
}

#[tokio::test]
async fn deleting_a_review_deletes_every_round_and_tells_the_waiting_agent() {
    let app = app();
    let first = send(&app, review("acme/api", "s-api", "First round")).await;
    let mut second = review("acme/api", "s-api", "Second round");
    second["revises"] = json!(first);
    let second = send(&app, second).await;
    let other = send(&app, review("acme/api", "s-api", "Another review")).await;

    let router = app.router.clone();
    let path = format!("/api/v1/reviews/{second}/wait?timeout=20");
    let waiter = tokio::spawn(async move {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;
        let request = Request::get(path)
            .header("host", "127.0.0.1:4747")
            .body(Body::empty())
            .unwrap();
        let response = router.oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null),
        )
    });
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;

    // deleting from the first round takes the second with it
    let (status, deleted) = call(&app, "DELETE", &format!("/api/v1/reviews/{first}"), None).await;
    assert_eq!(status, StatusCode::OK, "{deleted}");
    let mut ids: Vec<String> = serde_json::from_value(deleted["ids"].clone()).unwrap();
    ids.sort();
    let mut expected = vec![first.clone(), second.clone()];
    expected.sort();
    assert_eq!(ids, expected);
    for id in [&first, &second] {
        let (status, _) = call(&app, "GET", &format!("/api/v1/reviews/{id}"), None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{id}");
    }
    let (status, _) = call(&app, "GET", &format!("/api/v1/reviews/{other}"), None).await;
    assert_eq!(status, StatusCode::OK);

    let (status, answer) = waiter.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["status"], "discarded");
    assert_eq!(
        answer["discarded_reason"],
        "The person deleted this review from Pinrail."
    );

    let (status, _) = call(&app, "DELETE", &format!("/api/v1/reviews/{first}"), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
