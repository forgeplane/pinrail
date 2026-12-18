//! Workspaces: sets of projects and repositories, such as Work and
//! Personal, that the app shows one at a time. Every repository is in
//! exactly one workspace, and a project and its repositories are in the
//! same one.

use axum::http::StatusCode;
use serde_json::{Value, json};

use crate::common;
use common::{App, app, call};

fn review(repo: Option<&str>, session: &str, title: &str) -> Value {
    let origin = match repo {
        Some(repo) => json!({"repo": repo}),
        None => json!({}),
    };
    json!({
        "plugin": "list",
        "title": title,
        "origin": origin,
        "requested_by": "claude-code",
        "session": session,
        "payload": {"groups": [{"title": "g", "items": [{"id": 1, "title": "x"}]}]}
    })
}

async fn send(app: &App, body: Value) {
    let (status, sent) = call(app, "POST", "/api/v1/reviews", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{sent}");
}

async fn workspaces(app: &App) -> Vec<Value> {
    let (status, listed) = call(app, "GET", "/api/v1/workspaces", None).await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    listed["workspaces"].as_array().unwrap().clone()
}

async fn create(app: &App, body: Value) -> String {
    let (status, made) = call(app, "POST", "/api/v1/workspaces", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{made}");
    made["id"].as_str().unwrap().to_string()
}

async fn project(app: &App, body: Value) -> String {
    let (status, made) = call(app, "POST", "/api/v1/projects", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{made}");
    made["id"].as_str().unwrap().to_string()
}

async fn put(app: &App, path: &str, body: Value) -> (StatusCode, Value) {
    call(app, "PUT", path, Some(body)).await
}

fn repo_path(repo: &str) -> String {
    repo.replace('/', "%2F")
}

/// Each repository the projects listing names, with its workspace and its
/// project, by name.
async fn placed(app: &App) -> Vec<(String, String, Option<String>)> {
    let (_, listing) = call(app, "GET", "/api/v1/projects", None).await;
    let mut placed = Vec::new();
    for project in listing["projects"].as_array().unwrap() {
        for repo in project["repos"].as_array().unwrap() {
            assert_eq!(repo["workspace_id"], project["workspace_id"], "{listing}");
            placed.push((
                repo["repo"].as_str().unwrap().to_string(),
                repo["workspace_id"].as_str().unwrap().to_string(),
                Some(project["name"].as_str().unwrap().to_string()),
            ));
        }
    }
    for repo in listing["loose"].as_array().unwrap() {
        placed.push((
            repo["repo"].as_str().unwrap().to_string(),
            repo["workspace_id"].as_str().unwrap().to_string(),
            None,
        ));
    }
    placed.sort();
    placed
}

fn titles(listed: &Value) -> Vec<String> {
    let mut titles: Vec<String> = listed["reviews"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["title"].as_str().unwrap().to_string())
        .collect();
    titles.sort();
    titles
}

#[tokio::test]
async fn the_first_workspace_holds_every_repository_and_takes_new_ones() {
    let app = app();
    let listed = workspaces(&app).await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["id"], "w_personal");
    assert_eq!(listed[0]["name"], "Personal");
    assert_eq!(listed[0]["default"], true);
    assert_eq!(listed[0]["notify"], "all");

    send(&app, review(Some("acme/api"), "s-1", "Limits")).await;
    project(&app, json!({"name": "Acme", "repos": ["acme/web"]})).await;
    assert_eq!(
        placed(&app).await,
        [
            ("acme/api".into(), "w_personal".into(), None),
            ("acme/web".into(), "w_personal".into(), Some("Acme".into())),
        ]
    );
    // the listing carries the workspaces too, so the app reads one thing
    let (_, listing) = call(&app, "GET", "/api/v1/projects", None).await;
    assert_eq!(listing["workspaces"][0]["id"], "w_personal");
    assert_eq!(listing["workspaces"][0]["projects"], 1);
    assert_eq!(listing["workspaces"][0]["repos"], 2);

    // a repository first seen after another workspace became the default
    // goes there
    let work = create(&app, json!({"name": "Work"})).await;
    let (status, _) = call(
        &app,
        "PATCH",
        &format!("/api/v1/workspaces/{work}"),
        Some(json!({"default": true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    send(&app, review(Some("corp/billing"), "s-2", "Invoices")).await;
    let defaults: Vec<Value> = workspaces(&app)
        .await
        .into_iter()
        .map(|w| w["default"].clone())
        .collect();
    assert_eq!(defaults, [json!(false), json!(true)]);
    assert!(
        placed(&app)
            .await
            .contains(&("corp/billing".into(), work.clone(), None))
    );
}

#[tokio::test]
async fn a_workspace_is_named_coloured_ordered_and_changed() {
    let app = app();
    let work = create(
        &app,
        json!({"name": "  Work ", "color": "green", "emoji": "W"}),
    )
    .await;
    assert!(work.starts_with("w_"));
    let client = create(&app, json!({"name": "Client"})).await;

    // listed in the order they were made, after the first one
    let names = |listed: &[Value]| -> Vec<String> {
        listed
            .iter()
            .map(|w| w["name"].as_str().unwrap().to_string())
            .collect()
    };
    let listed = workspaces(&app).await;
    assert_eq!(names(&listed), ["Personal", "Work", "Client"]);
    assert_eq!(listed[1]["color"], "green");
    assert_eq!(listed[1]["emoji"], "W");
    // a new workspace without a colour takes one
    assert!(listed[2]["color"].is_string());

    // a name another workspace has is refused, whatever its case
    let (status, refused) = call(
        &app,
        "POST",
        "/api/v1/workspaces",
        Some(json!({"name": "work"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    assert!(
        refused
            .to_string()
            .contains("another workspace has this name")
    );

    // the order is set as a whole
    let (status, _) = put(
        &app,
        "/api/v1/workspaces/order",
        json!({"ids": [client, "w_personal", work]}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        names(&workspaces(&app).await),
        ["Client", "Personal", "Work"]
    );
    // an order that leaves one out is refused
    let (status, _) = put(
        &app,
        "/api/v1/workspaces/order",
        json!({"ids": [client, work]}),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let (status, changed) = call(
        &app,
        "PATCH",
        &format!("/api/v1/workspaces/{work}"),
        Some(json!({"name": "Day job", "emoji": "", "notify": "none"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    assert_eq!(changed["name"], "Day job");
    assert_eq!(changed["emoji"], Value::Null);
    assert_eq!(changed["notify"], "none");
    let (status, _) = call(
        &app,
        "PATCH",
        &format!("/api/v1/workspaces/{work}"),
        Some(json!({"notify": "some"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn a_project_and_its_repositories_stay_in_one_workspace() {
    let app = app();
    let work = create(&app, json!({"name": "Work"})).await;
    let acme = project(
        &app,
        json!({"name": "Acme", "repos": ["acme/api", "acme/web"]}),
    )
    .await;
    let side = project(
        &app,
        json!({"name": "Side", "repos": ["me/blog"], "workspace_id": work}),
    )
    .await;
    send(&app, review(Some("me/notes"), "s-1", "Notes")).await;
    assert_eq!(
        placed(&app).await,
        [
            ("acme/api".into(), "w_personal".into(), Some("Acme".into())),
            ("acme/web".into(), "w_personal".into(), Some("Acme".into())),
            ("me/blog".into(), work.clone(), Some("Side".into())),
            ("me/notes".into(), "w_personal".into(), None),
        ]
    );

    // a project moves with its repositories
    let (status, _) = put(
        &app,
        &format!("/api/v1/projects/{acme}/workspace"),
        json!({"workspace_id": work}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    // a repository put in a project of another workspace goes with it
    let (status, _) = put(
        &app,
        &format!("/api/v1/repos/{}/project", repo_path("me/notes")),
        json!({"project_id": side}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        placed(&app).await,
        [
            ("acme/api".into(), work.clone(), Some("Acme".into())),
            ("acme/web".into(), work.clone(), Some("Acme".into())),
            ("me/blog".into(), work.clone(), Some("Side".into())),
            ("me/notes".into(), work.clone(), Some("Side".into())),
        ]
    );

    // a repository moved to another workspace leaves its project; one with
    // nothing in it and in no project is not listed, so it gets a review
    send(&app, review(Some("acme/web"), "s-2", "Theme")).await;
    let (status, _) = put(
        &app,
        &format!("/api/v1/repos/{}/workspace", repo_path("acme/web")),
        json!({"workspace_id": "w_personal"}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(
        placed(&app)
            .await
            .contains(&("acme/web".into(), "w_personal".into(), None))
    );

    // no such workspace
    let (status, _) = put(
        &app,
        &format!("/api/v1/projects/{acme}/workspace"),
        json!({"workspace_id": "w_nope"}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn deleting_a_workspace_moves_what_it_holds_and_the_last_one_stays() {
    let app = app();
    let work = create(&app, json!({"name": "Work"})).await;
    project(
        &app,
        json!({"name": "Acme", "repos": ["acme/api"], "workspace_id": work}),
    )
    .await;
    put(
        &app,
        &format!("/api/v1/repos/{}/workspace", repo_path("acme/loose")),
        json!({"workspace_id": work}),
    )
    .await;
    send(&app, review(Some("acme/loose"), "s-1", "Loose")).await;
    let (status, _) = call(
        &app,
        "PATCH",
        &format!("/api/v1/workspaces/{work}"),
        Some(json!({"default": true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // where its projects and repositories go must be another workspace
    let (status, _) = call(
        &app,
        "DELETE",
        &format!("/api/v1/workspaces/{work}?move_to={work}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = call(&app, "DELETE", &format!("/api/v1/workspaces/{work}"), None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let (status, _) = call(
        &app,
        "DELETE",
        &format!("/api/v1/workspaces/{work}?move_to=w_personal"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        placed(&app).await,
        [
            ("acme/api".into(), "w_personal".into(), Some("Acme".into())),
            ("acme/loose".into(), "w_personal".into(), None),
        ]
    );
    // the default passes to where its work went
    let listed = workspaces(&app).await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["default"], true);

    let (status, refused) = call(&app, "DELETE", "/api/v1/workspaces/w_personal", None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    assert!(refused.to_string().contains("last workspace"));
}

#[tokio::test]
async fn the_lists_keep_one_workspace_and_what_has_no_repository() {
    let app = app();
    let work = create(&app, json!({"name": "Work"})).await;
    project(
        &app,
        json!({"name": "Acme", "repos": ["acme/api"], "workspace_id": work}),
    )
    .await;
    send(&app, review(Some("acme/api"), "s-1", "Limits")).await;
    send(&app, review(Some("me/blog"), "s-2", "Post")).await;
    send(&app, review(None, "s-3", "Scratch")).await;
    for (repo, title) in [("acme/api", "Rate limits"), ("me/blog", "New theme")] {
        let (status, made) = call(
            &app,
            "POST",
            "/api/v1/items",
            Some(json!({"repo": repo, "title": title})),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{made}");
    }

    let (_, listed) = call(
        &app,
        "GET",
        &format!("/api/v1/reviews?workspace={work}"),
        None,
    )
    .await;
    // a review that names no repository is in every workspace
    assert_eq!(titles(&listed), ["Limits", "Scratch"]);
    let (_, listed) = call(&app, "GET", "/api/v1/reviews?workspace=w_personal", None).await;
    assert_eq!(titles(&listed), ["Post", "Scratch"]);

    // the open items' count is the workspace's
    let (_, counts) = call(
        &app,
        "GET",
        &format!("/api/v1/items/counts?workspace={work}"),
        None,
    )
    .await;
    assert_eq!(counts["open"], 1, "{counts}");
    let (_, counts) = call(&app, "GET", "/api/v1/items/counts", None).await;
    assert_eq!(counts["open"], 2, "{counts}");

    // what waits in the inbox, and its count, are the workspace's too
    let (_, counts) = call(
        &app,
        "GET",
        &format!("/api/v1/notifications/counts?workspace={work}"),
        None,
    )
    .await;
    assert_eq!(counts["waiting"], 2, "{counts}");
    let (_, all) = call(&app, "GET", "/api/v1/notifications/counts", None).await;
    assert_eq!(all["waiting"], 3, "{all}");
    let (_, waiting) = call(
        &app,
        "GET",
        "/api/v1/notifications?tab=waiting&workspace=w_personal",
        None,
    )
    .await;
    assert_eq!(waiting["total"], 2, "{waiting}");
    // and what the inbox counts as everything is the workspace's
    assert_eq!(waiting["all"]["waiting"], 2, "{waiting}");

    let (_, sessions) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions?workspace={work}"),
        None,
    )
    .await;
    let mut ids: Vec<&str> = sessions["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["agent_session"].as_str().unwrap())
        .collect();
    ids.sort();
    assert_eq!(ids, ["s-1", "s-3"]);

    let (_, items) = call(
        &app,
        "GET",
        &format!("/api/v1/items?workspace={work}"),
        None,
    )
    .await;
    let items: Vec<&str> = items["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["title"].as_str().unwrap())
        .collect();
    assert_eq!(items, ["Rate limits"]);

    let (_, found) = call(
        &app,
        "GET",
        "/api/v1/items/search?q=theme&workspace=w_personal",
        None,
    )
    .await;
    assert_eq!(found["items"][0]["title"], "New theme", "{found}");
    let (_, found) = call(
        &app,
        "GET",
        &format!("/api/v1/items/search?q=theme&workspace={work}"),
        None,
    )
    .await;
    assert_eq!(found["items"].as_array().unwrap().len(), 0, "{found}");
}

#[tokio::test]
async fn every_change_to_the_workspaces_is_announced_as_a_change_to_the_projects() {
    let app = app();
    let announced = |app: &App| {
        app.state
            .events()
            .after(0, 100)
            .unwrap()
            .into_iter()
            .filter(|n| n.kind == "projects_changed")
            .count()
    };
    let work = create(&app, json!({"name": "Work"})).await;
    call(
        &app,
        "PATCH",
        &format!("/api/v1/workspaces/{work}"),
        Some(json!({"name": "Day job"})),
    )
    .await;
    put(
        &app,
        &format!("/api/v1/repos/{}/workspace", repo_path("acme/api")),
        json!({"workspace_id": work}),
    )
    .await;
    put(
        &app,
        "/api/v1/workspaces/order",
        json!({"ids": [work, "w_personal"]}),
    )
    .await;
    call(
        &app,
        "DELETE",
        &format!("/api/v1/workspaces/{work}?move_to=w_personal"),
        None,
    )
    .await;
    assert_eq!(announced(&app), 5);
}

/// The tray and the Dock count, with a workspace selected, what waits in it
/// and in the workspaces that notify while another one is selected.
#[tokio::test]
async fn the_count_outside_the_app_leaves_out_the_quiet_workspaces() {
    let app = app();
    let (_, made) = call(
        &app,
        "POST",
        "/api/v1/workspaces",
        Some(json!({"name": "Work"})),
    )
    .await;
    let work = made["id"].as_str().unwrap().to_string();
    send(&app, review(Some("acme/api"), "s-1", "Limits")).await;
    send(&app, review(Some("me/blog"), "s-2", "Post")).await;
    send(&app, review(None, "s-3", "Scratch")).await;
    put(
        &app,
        "/api/v1/repos/acme%2Fapi/workspace",
        json!({"workspace_id": work}),
    )
    .await;
    let heard = |selected: &str| pinrail_core::reviews::Filters {
        statuses: vec![pinrail_core::reviews::Status::Pending],
        heard_in: Some(selected.to_string()),
        limit: 50,
        ..Default::default()
    };
    let count = |selected: &str| {
        app.state
            .reviews()
            .listing(&heard(selected), false)
            .unwrap()
            .total
    };
    assert_eq!(count("w_personal"), 3);
    call(
        &app,
        "PATCH",
        &format!("/api/v1/workspaces/{work}"),
        Some(json!({"notify": "none"})),
    )
    .await;
    assert_eq!(count("w_personal"), 2);
    assert_eq!(count(&work), 3);
}

/// A repository seen for the first time is announced once, with the
/// workspace it went into, so the app can offer to move it.
#[tokio::test]
async fn a_new_repository_is_announced_once_with_its_workspace() {
    let app = app();
    send(&app, review(Some("acme/api"), "s-0", "Before")).await;
    let mut live = app.state.events().subscribe();
    send(&app, review(Some("acme/new"), "s-1", "First")).await;
    send(&app, review(Some("acme/new"), "s-2", "Second")).await;
    let added: Vec<_> = std::iter::from_fn(|| live.try_recv().ok())
        .filter(|n| n.kind == "repository_added")
        .map(|n| n.repository.unwrap())
        .collect();
    assert_eq!(
        added,
        [json!({"repo": "acme/new", "workspace_id": "w_personal"})]
    );
}
