//! The hosts routes of Settings › Hosts: the person lists the hosts, adds
//! a server reached with SSH, renames and removes one, and picks from the
//! hosts of their SSH config.

use crate::common;

use axum::http::StatusCode;
use serde_json::json;

use common::{call, call_as};

#[tokio::test]
async fn the_person_adds_renames_and_removes_a_server() {
    let app = common::app_with(|_| {});
    let (status, listed) = call(&app, "GET", "/api/v1/hosts", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed["hosts"].as_array().unwrap().len(), 1);
    assert_eq!(listed["hosts"][0]["id"], "local");
    assert_eq!(listed["hosts"][0]["name"], "This computer");

    let (status, added) = call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "deploy@box.example.com:2222"})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{added}");
    assert_eq!(added["name"], "box");
    assert_eq!(added["kind"], "ssh");
    assert_eq!(added["target"], "ssh://deploy@box.example.com:2222");
    assert_eq!(added["link"]["state"], "not_connected");
    let id = added["id"].as_str().unwrap();

    let (status, renamed) = call(
        &app,
        "PATCH",
        &format!("/api/v1/hosts/{id}"),
        Some(json!({"name": "build"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{renamed}");
    assert_eq!(renamed["name"], "build");
    let (_, shown) = call(&app, "GET", &format!("/api/v1/hosts/{id}"), None).await;
    assert_eq!(shown["name"], "build");

    let (status, _) = call(&app, "DELETE", &format!("/api/v1/hosts/{id}"), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, listed) = call(&app, "GET", "/api/v1/hosts", None).await;
    assert_eq!(listed["hosts"].as_array().unwrap().len(), 1);
    let (status, _) = call(&app, "GET", &format!("/api/v1/hosts/{id}"), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_bad_destination_or_a_taken_name_is_refused_with_its_reason() {
    let app = common::app_with(|_| {});
    let (status, error) = call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "-oProxyCommand=sh"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{error}");
    call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "p@box"})),
    )
    .await;
    let (status, error) = call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "p@other", "name": "Box"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(
        error.to_string().contains("Another host is called Box"),
        "{error}"
    );
    let (status, _) = call(
        &app,
        "PATCH",
        "/api/v1/hosts/local",
        Some(json!({"name": "mac"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = call(&app, "DELETE", "/api/v1/hosts/local", None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn the_ssh_config_lists_its_hosts_and_marks_those_added() {
    let home = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(home.path().join(".ssh")).unwrap();
    std::fs::write(
        home.path().join(".ssh/config"),
        "Host box\n  HostName 10.0.0.7\n  User root\nHost lab\nHost *\n  User p\n",
    )
    .unwrap();
    let ssh_home = home.path().to_path_buf();
    let app = common::app_with(move |config| config.ssh_home = Some(ssh_home));
    call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "box"})),
    )
    .await;
    let (status, config) = call(&app, "GET", "/api/v1/hosts/ssh-config", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        config["hosts"],
        json!([
            {"alias": "box", "hostname": "10.0.0.7", "user": "root", "port": null, "added": true},
            {"alias": "lab", "hostname": null, "user": null, "port": null, "added": false},
        ])
    );
}

#[tokio::test]
async fn only_the_person_reads_and_changes_the_hosts() {
    let app = common::app_with(|_| {});
    for (method, path) in [
        ("GET", "/api/v1/hosts"),
        ("POST", "/api/v1/hosts"),
        ("GET", "/api/v1/hosts/ssh-config"),
        ("DELETE", "/api/v1/hosts/local"),
    ] {
        let (status, _) = call_as(&app, method, path, Some(json!({"target": "p@box"})), &[]).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {path}");
    }
}
