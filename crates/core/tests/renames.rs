//! A repository that gets another name, as when its checkout gets a remote:
//! its sessions move by themselves, and the person moves the rest.

use std::path::{Path, PathBuf};

use axum::http::StatusCode;
use serde_json::{Value, json};

use crate::common;
use common::{App, app, call};

fn git(folder: &Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(folder)
        .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
        .args(["-c", "commit.gpgsign=false"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// A checkout without a remote, named `name`.
fn checkout(app: &App, name: &str) -> PathBuf {
    let folder = app.dir.path().canonicalize().unwrap().join(name);
    std::fs::create_dir_all(&folder).unwrap();
    git(&folder, &["init", "-q", "-b", "main"]);
    git(&folder, &["commit", "-q", "--allow-empty", "-m", "first"]);
    folder
}

fn set_remote(folder: &Path, repo: &str) {
    let url = format!("https://github.com/{repo}.git");
    git(folder, &["remote", "add", "origin", &url]);
}

async fn ok(app: &App, method: &str, path: &str, body: Option<Value>) -> Value {
    let (status, answer) = call(app, method, path, body).await;
    assert!(status.is_success(), "{method} {path}: {status} {answer}");
    answer
}

/// A status of the session from `folder`, as the CLI sends it.
async fn status(app: &App, session: &str, folder: &Path) {
    let found = pinrail_runtime::checkout::of(folder).unwrap();
    let origin = json!({"repo": found.repo, "ref": found.reference, "folder": found.top});
    let body = json!({"text": "Working", "origin": origin});
    let path = format!("/api/v1/sessions/claude-code/{session}/status");
    ok(app, "POST", &path, Some(body)).await;
}

async fn repo_of(app: &App, session: &str) -> String {
    let id = common::sid(app, "claude-code", session);
    let path = format!("/api/v1/sessions/claude-code/{id}");
    let thread = ok(app, "GET", &path, None).await;
    thread["session"]["repo"].as_str().unwrap().to_string()
}

async fn add_item(app: &App, repo: &str, title: &str) -> String {
    let body = json!({"repo": repo, "title": title});
    let item = ok(app, "POST", "/api/v1/items", Some(body)).await;
    item["key"].as_str().unwrap().to_string()
}

async fn add_review(app: &App, repo: &str) -> String {
    let body = json!({
        "plugin": "list", "title": "Chapters", "origin": {"repo": repo},
        "requested_by": "codex",
        "payload": {"groups": [{"title": "g", "items": [{"id": 1, "title": "x"}]}]}
    });
    let review = ok(app, "POST", "/api/v1/reviews", Some(body)).await;
    review["id"].as_str().unwrap().to_string()
}

async fn listing(app: &App) -> Value {
    ok(app, "GET", "/api/v1/projects", None).await
}

async fn key_and_repo(app: &App, key: &str) -> (String, String) {
    let item = ok(app, "GET", &format!("/api/v1/items/{key}"), None).await;
    let item = item.get("item").unwrap_or(&item);
    let text = |field: &str| item[field].as_str().unwrap().to_string();
    (text("key"), text("repo"))
}

#[tokio::test]
async fn sessions_move_when_their_checkout_gets_a_remote() {
    let app = app();
    let deep = checkout(&app, "deep");
    git(&deep, &["worktree", "add", "-q", "../machines"]);
    let machines = deep.with_file_name("machines");
    status(&app, "main", &deep).await;
    status(&app, "machines", &machines).await;
    // one that its agent put in another repository, from the same folder
    let path = "/api/v1/sessions/claude-code/apart/status";
    let origin = json!({"repo": "acme/other", "folder": deep});
    let body = json!({"text": "Working", "origin": origin});
    ok(&app, "POST", path, Some(body)).await;
    app.state.projects().follow_checkouts().unwrap();
    // a worktree is listed with its main checkout
    assert_eq!(repo_of(&app, "main").await, "deep");
    assert_eq!(repo_of(&app, "machines").await, "deep");

    set_remote(&deep, "me/blink");
    assert_eq!(app.state.projects().follow_checkouts().unwrap(), 2);
    assert_eq!(repo_of(&app, "main").await, "me/blink");
    assert_eq!(repo_of(&app, "machines").await, "me/blink");
    assert_eq!(repo_of(&app, "apart").await, "acme/other");
    assert_eq!(listing(&app).await["renamed"], json!([]));

    // a command from a nested clone still leaves the session there
    let clone = checkout(&app, "deep/vendor/lib");
    set_remote(&clone, "other/lib");
    let found = pinrail_runtime::checkout::of(&clone).unwrap();
    let inside = pinrail_runtime::checkout::outer_repo(&found, None);
    assert_eq!(inside.as_deref(), Some("me/blink"));
    let origin = json!({"repo": found.repo, "folder": found.top, "inside": inside});
    let body = json!({"text": "Working", "origin": origin});
    let path = "/api/v1/sessions/claude-code/main/status";
    ok(&app, "POST", path, Some(body)).await;
    app.state.projects().follow_checkouts().unwrap();
    assert_eq!(repo_of(&app, "main").await, "me/blink");

    // nothing changed since: nothing moves
    assert_eq!(app.state.projects().follow_checkouts().unwrap(), 0);
    // another remote is another name
    git(&deep, &["remote", "remove", "origin"]);
    set_remote(&deep, "me/firstblink");
    app.state.projects().follow_checkouts().unwrap();
    assert_eq!(repo_of(&app, "machines").await, "me/firstblink");
}

#[tokio::test]
async fn a_session_left_under_its_worktree_s_name_moves_to_the_repository() {
    let app = app();
    let deep = checkout(&app, "deep");
    git(&deep, &["worktree", "add", "-q", "../machines"]);
    // as an earlier version listed it, before Pinrail read any checkout
    let origin = json!({"repo": "machines", "folder": deep.with_file_name("machines")});
    let body = json!({"text": "Working", "origin": origin});
    let path = "/api/v1/sessions/claude-code/machines/status";
    ok(&app, "POST", path, Some(body)).await;
    set_remote(&deep, "me/blink");
    app.state.projects().follow_checkouts().unwrap();
    assert_eq!(repo_of(&app, "machines").await, "me/blink");
}

#[tokio::test]
async fn a_repository_that_only_shares_a_folder_s_name_is_not_offered() {
    let app = app();
    add_item(&app, "blink", "Of another repository").await;
    let folder = checkout(&app, "blink");
    set_remote(&folder, "me/blink");
    status(&app, "s", &folder).await;
    app.state.projects().follow_checkouts().unwrap();
    assert_eq!(listing(&app).await["renamed"], json!([]));
}

#[tokio::test]
async fn a_renamed_repository_s_items_and_reviews_move_with_their_keys() {
    let app = app();
    let deep = checkout(&app, "deep");
    status(&app, "main", &deep).await;
    for title in ["One", "Two"] {
        add_item(&app, "deep", title).await;
    }
    let review = add_review(&app, "deep").await;
    let project = json!({"name": "Books", "repos": ["deep"]});
    ok(&app, "POST", "/api/v1/projects", Some(project)).await;
    app.state.projects().follow_checkouts().unwrap();
    set_remote(&deep, "me/blink");
    app.state.projects().follow_checkouts().unwrap();

    let mut renamed = listing(&app).await["renamed"].take();
    // git and `canonicalize` write the same folder differently on Windows
    let folder = renamed[0]["folder"].take();
    let folder = std::path::Path::new(folder.as_str().unwrap());
    assert_eq!(folder.canonicalize().unwrap(), deep);
    assert_eq!(
        renamed,
        json!([{"from": "deep", "to": "me/blink", "folder": null, "items": 2, "reviews": 1,
                "sessions": 0, "prefix": "DEE", "new_prefix": null}])
    );
    let into = json!({"into": "me/blink"});
    ok(&app, "POST", "/api/v1/repos/deep/merge", Some(into)).await;

    let at = |key: &str| (key.to_string(), "me/blink".to_string());
    assert_eq!(key_and_repo(&app, "DEE-2").await, at("DEE-2"));
    // the next number follows
    assert_eq!(add_item(&app, "me/blink", "Three").await, "DEE-3");
    let path = format!("/api/v1/reviews/{review}");
    let moved = ok(&app, "GET", &path, None).await;
    assert_eq!(moved["origin"]["repo"], "me/blink");
    let of = "/api/v1/reviews?repo=me%2Fblink";
    assert_eq!(ok(&app, "GET", of, None).await["total"], 1);
    // the new name takes the old one's place, in its project too
    let listing = listing(&app).await;
    assert_eq!(listing["renamed"], json!([]));
    assert_eq!(listing["loose"], json!([]));
    let repos = listing["projects"][0]["repos"].as_array().unwrap();
    assert_eq!(repos.len(), 1);
    assert_eq!(repos[0]["repo"], "me/blink");
}

#[tokio::test]
async fn items_merged_into_a_repository_with_items_take_its_next_keys() {
    let app = app();
    for title in ["One", "Two"] {
        add_item(&app, "deep", title).await;
    }
    add_item(&app, "me/first", "Zero").await;
    let path = "/api/v1/repos/deep/merge?into=me%2Ffirst";
    let preview = ok(&app, "GET", path, None).await;
    assert_eq!(preview["items"], 2);
    assert_eq!(preview["new_prefix"], "FIR");
    let into = json!({"into": "me/first"});
    ok(&app, "POST", "/api/v1/repos/deep/merge", Some(into)).await;
    let at = |key: &str| (key.to_string(), "me/first".to_string());
    assert_eq!(key_and_repo(&app, "DEE-1").await, at("FIR-2"));
    assert_eq!(key_and_repo(&app, "FIR-3").await, at("FIR-3"));
    assert_eq!(listing(&app).await["old_prefixes"], json!({"DEE": 2}));

    for (into, refused) in [
        ("deep", StatusCode::UNPROCESSABLE_ENTITY),
        ("nowhere", StatusCode::NOT_FOUND),
    ] {
        let body = Some(json!({"into": into}));
        let (status, answer) = call(&app, "POST", "/api/v1/repos/deep/merge", body).await;
        assert_eq!(status, refused, "{answer}");
    }
}

#[tokio::test]
async fn a_repository_kept_separate_is_not_offered_again() {
    let app = app();
    let deep = checkout(&app, "deep");
    status(&app, "main", &deep).await;
    add_item(&app, "deep", "One").await;
    app.state.projects().follow_checkouts().unwrap();
    set_remote(&deep, "me/blink");
    app.state.projects().follow_checkouts().unwrap();
    assert_eq!(listing(&app).await["renamed"].as_array().unwrap().len(), 1);
    ok(&app, "POST", "/api/v1/repos/deep/keep", None).await;
    app.state.projects().follow_checkouts().unwrap();
    assert_eq!(listing(&app).await["renamed"], json!([]));
    assert_eq!(key_and_repo(&app, "DEE-1").await.1, "deep");
}

#[tokio::test]
async fn what_names_a_merged_repository_goes_to_the_one_it_was_merged_into() {
    let app = app();
    let blink = checkout(&app, "blink");
    set_remote(&blink, "me/blink");
    status(&app, "main", &blink).await;
    add_item(&app, "deep", "One").await;
    let merge = |into: &str| Some(json!({"into": into}));
    ok(&app, "POST", "/api/v1/repos/deep/merge", merge("me/blink")).await;

    // the agent still gives the old name
    let id = common::sid(&app, "claude-code", "main");
    let path = format!("/api/v1/sessions/claude-code/{id}/status");
    let body = json!({"text": "Working", "origin": {"repo": "deep"}});
    ok(&app, "POST", &path, Some(body)).await;
    assert_eq!(repo_of(&app, "main").await, "me/blink");
    let review = add_review(&app, "deep").await;
    let review = ok(&app, "GET", &format!("/api/v1/reviews/{review}"), None).await;
    assert_eq!(review["origin"]["repo"], "me/blink");
    let key = add_item(&app, "deep", "Two").await;
    assert_eq!(key_and_repo(&app, &key).await.1, "me/blink");
    for repo in ["deep", "me%2Fblink"] {
        let of = format!("/api/v1/reviews?repo={repo}");
        assert_eq!(ok(&app, "GET", &of, None).await["total"], 1, "{repo}");
    }

    // merged again, both names go to the last one
    status(&app, "other", &checkout(&app, "far")).await;
    let path = "/api/v1/repos/me%2Fblink/merge";
    ok(&app, "POST", path, merge("far")).await;
    for repo in ["deep", "me/blink"] {
        let key = add_item(&app, repo, "Three").await;
        assert_eq!(key_and_repo(&app, &key).await.1, "far", "{repo}");
    }

    // merged back, the name is a repository's own again
    ok(&app, "POST", "/api/v1/repos/far/merge", merge("me/blink")).await;
    for repo in ["deep", "me/blink", "far"] {
        let key = add_item(&app, repo, "Four").await;
        assert_eq!(key_and_repo(&app, &key).await.1, "me/blink", "{repo}");
    }
}

#[tokio::test]
async fn a_repository_stays_in_its_workspace_when_another_is_merged_into_it() {
    let app = app();
    add_item(&app, "deep", "One").await;
    add_item(&app, "me/blink", "Two").await;
    let body = json!({"name": "Client", "repos": ["deep"]});
    ok(&app, "POST", "/api/v1/projects", Some(body)).await;
    let side = ok(
        &app,
        "POST",
        "/api/v1/workspaces",
        Some(json!({"name": "Side"})),
    )
    .await;
    let path = "/api/v1/repos/me%2Fblink/workspace";
    let body = json!({"workspace_id": side["id"]});
    ok(&app, "PUT", path, Some(body)).await;

    let into = Some(json!({"into": "me/blink"}));
    ok(&app, "POST", "/api/v1/repos/deep/merge", into).await;
    let listing = listing(&app).await;
    let loose = listing["loose"].as_array().unwrap();
    assert_eq!(loose.len(), 1, "{loose:?}");
    assert_eq!(loose[0]["repo"], "me/blink");
    assert_eq!(loose[0]["workspace_id"], side["id"]);
}

#[tokio::test]
async fn a_merged_name_is_listed_and_can_be_a_repository_s_own_again() {
    let app = app();
    add_item(&app, "deep", "One").await;
    add_item(&app, "me/blink", "Two").await;
    let into = Some(json!({"into": "me/blink"}));
    ok(&app, "POST", "/api/v1/repos/deep/merge", into).await;
    let merged = |listing: &Value| listing["loose"][0]["merged"].clone();
    assert_eq!(merged(&listing(&app).await), json!(["deep"]));

    ok(&app, "DELETE", "/api/v1/repos/deep/merge", None).await;
    let now = listing(&app).await;
    assert_eq!(merged(&now), json!([]));
    // what was merged stays, and what comes next is the name's own
    assert_eq!(now["loose"].as_array().unwrap().len(), 1);
    assert_eq!(key_and_repo(&app, "DEE-1").await.1, "me/blink");
    let key = add_item(&app, "deep", "Three").await;
    assert_eq!(key_and_repo(&app, &key).await.1, "deep");

    for repo in ["deep", "nowhere"] {
        let path = format!("/api/v1/repos/{repo}/merge");
        let (status, answer) = call(&app, "DELETE", &path, None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{answer}");
    }
}
