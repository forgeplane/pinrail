//! `/api/v1/settings` against a fresh data directory: defaults, a change,
//! a refusal, an edit to the file, and the port read at start.

use axum::http::StatusCode;
use serde_json::{Value, json};

use crate::common;
use common::{App, call};

#[tokio::test]
async fn every_setting_is_listed_at_its_default() {
    let app = common::app_as_new();
    let (status, body) = call(&app, "GET", "/api/v1/settings", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["appearance"]["theme"], "system");
    assert_eq!(body["appearance"]["text_size"], "default");
    assert_eq!(body["appearance"]["tables"], "bordered");
    assert_eq!(body["appearance"]["table_width"], "fit");
    assert_eq!(body["appearance"]["element_tiles"], false);
    assert_eq!(body["autostart"], false);
    assert_eq!(body["close_window"], "hide");
    assert_eq!(body["menu_bar_icon"], true);
    // connected agents follow the app's skill and hooks unless turned off
    assert_eq!(body["agents"]["auto_update"], true);
    assert_eq!(body["sidebar"]["open"], true);
    assert_eq!(body["notifications"]["enabled"], true);
    assert!(body["notifications"]["paused_until"].is_null());
    assert_eq!(body["notifications"]["sound"], true);
    assert_eq!(body["notifications"]["muted_plugins"], json!([]));
    assert!(body["notifications"]["quiet_hours"].is_null());
    assert_eq!(body["shortcut"]["global"], "alt+shift+w");
    assert_eq!(body["shortcut"]["global_opens"], "oldest");
    assert_eq!(body["port"], 4747);
    assert!(body["history"]["keep_days"].is_null());
    assert_eq!(body["inbox"]["open_in"], "panel");
    assert!(body["whats_new"]["seen"].is_null());
    assert!(
        !app.dir.path().join("settings.json").exists(),
        "nothing is written until something changes"
    );
}

#[tokio::test]
async fn a_change_is_applied_written_and_announced() {
    let app = common::app_as_new();
    let mut rx = app.state.events().subscribe();
    let (status, body) = call(
        &app,
        "PATCH",
        "/api/v1/settings",
        Some(json!({"appearance": {"theme": "light"}, "notifications": {"muted_plugins": ["hello"]}})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["appearance"]["theme"], "light");
    assert_eq!(body["appearance"]["text_size"], "default");
    assert_eq!(body["notifications"]["muted_plugins"], json!(["hello"]));

    let (_, again) = call(&app, "GET", "/api/v1/settings", None).await;
    assert_eq!(again, body, "GET returns what PATCH returned");

    let on_disk: Value = serde_json::from_str(
        &std::fs::read_to_string(app.dir.path().join("settings.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        on_disk,
        json!({"appearance": {"theme": "light"}, "notifications": {"muted_plugins": ["hello"]}})
    );

    let notice = rx.try_recv().unwrap();
    assert_eq!(notice.kind, "settings_changed");
    assert_eq!(
        notice.keys,
        Some(vec![
            "/appearance/theme".to_string(),
            "/notifications/muted_plugins".to_string()
        ])
    );
    assert!(notice.review_id.is_none());

    // and the event is on record, keys included, for the stream's backlog
    let events = pinrail_core::db::Db::open(&app.state.config().db_path())
        .unwrap()
        .events_after(0, 10)
        .unwrap();
    let recorded = events
        .iter()
        .find(|e| e.kind == "settings_changed")
        .unwrap();
    assert_eq!(
        recorded.attrs["keys"],
        json!(["/appearance/theme", "/notifications/muted_plugins"])
    );
}

#[tokio::test]
async fn a_change_that_changes_nothing_announces_nothing() {
    let app = common::app_as_new();
    let mut rx = app.state.events().subscribe();
    let (status, _) = call(
        &app,
        "PATCH",
        "/api/v1/settings",
        Some(json!({"port": 4747})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(rx.try_recv().is_err());
}

/// The release whose notes were last shown: a version, or null.
#[tokio::test]
async fn the_last_release_shown_is_a_version() {
    let app = common::app_as_new();
    let patch = |seen: Value| json!({"whats_new": {"seen": seen}});
    let (status, body) = call(
        &app,
        "PATCH",
        "/api/v1/settings",
        Some(patch(json!("0.3.0"))),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["whats_new"]["seen"], "0.3.0");
    for bad in [json!("soon"), json!("0.3"), json!(3)] {
        let (status, body) = call(&app, "PATCH", "/api/v1/settings", Some(patch(bad))).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(body["violations"][0]["path"], "/whats_new/seen");
    }
    let (status, _) = call(&app, "PATCH", "/api/v1/settings", Some(patch(Value::Null))).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn a_bad_change_is_refused_with_paths_and_applies_nothing() {
    let app = common::app_as_new();
    let (status, body) = call(
        &app,
        "PATCH",
        "/api/v1/settings",
        Some(json!({"appearance": {"theme": "sepia", "text_size": "large"}, "typo": true})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["error"], "invalid");
    assert_eq!(
        body["violations"],
        json!([
            {"path": "/appearance/theme", "message": "must be one of system, dark, light"},
            {"path": "/typo", "message": "unknown setting"}
        ])
    );
    let (_, now) = call(&app, "GET", "/api/v1/settings", None).await;
    assert_eq!(
        now["appearance"]["text_size"], "default",
        "the valid part was not applied either"
    );

    let (status, body) = call(&app, "PATCH", "/api/v1/settings", Some(json!([1]))).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["violations"][0]["message"], "must be a JSON object");
}

#[tokio::test]
async fn an_edit_to_the_file_is_picked_up_with_its_keys() {
    let app = common::app_as_new();
    call(
        &app,
        "PATCH",
        "/api/v1/settings",
        Some(json!({"autostart": true})),
    )
    .await;
    assert!(app.state.settings().reload().unwrap().is_none());
    std::fs::write(
        app.dir.path().join("settings.json"),
        r#"{"autostart": true, "shortcut": {"global": "ctrl+alt+r"}, "someday": 1}"#,
    )
    .unwrap();
    let keys = app.state.settings().reload().unwrap().unwrap();
    assert_eq!(keys, vec!["/shortcut/global"]);
    let (_, body) = call(&app, "GET", "/api/v1/settings", None).await;
    assert_eq!(body["shortcut"]["global"], "ctrl+alt+r");
    assert_eq!(body["someday"], 1, "an unknown key passes through");
}

#[test]
fn the_port_is_read_from_the_file_when_it_names_one() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("settings.json"), r#"{"port": 4900}"#).unwrap();
    assert_eq!(pinrail_core::settings::port_in(dir.path()), Some(4900));
    // which wins over the environment is config's resolve_port, tested there
    std::fs::write(dir.path().join("settings.json"), r#"{"port": "a"}"#).unwrap();
    assert_eq!(pinrail_core::settings::port_in(dir.path()), None);
}

/// An installed plugin with settings of its own, linked from its folder.
async fn with_knobs(app: &App) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let plugin = dir.path().join("knobs");
    std::fs::create_dir_all(&plugin).unwrap();
    std::fs::create_dir_all(plugin.join("view")).unwrap();
    std::fs::write(plugin.join("view/index.html"), "<html></html>").unwrap();
    std::fs::create_dir_all(plugin.join("schemas")).unwrap();
    std::fs::write(plugin.join("schemas/payload.schema.json"), "{}").unwrap();
    std::fs::write(plugin.join("schemas/decision.schema.json"), "{}").unwrap();
    std::fs::write(
        plugin.join("manifest.json"),
        r#"{"name":"knobs","version":"1.0.0","title":"Knobs",
            "settings_schema":{"type":"object","properties":{
              "diff":{"type":"string","title":"Diff","enum":["inline","split"],"default":"inline"},
              "wrap":{"type":"boolean","title":"Wrap","default":true}}}}"#,
    )
    .unwrap();
    let (status, row) = call(
        app,
        "POST",
        "/api/v1/plugins/install",
        Some(json!({"source": plugin.display().to_string(), "link": true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{row}");
    dir
}

#[tokio::test]
async fn a_plugin_declares_settings_and_the_core_keeps_them() {
    let app = common::app_as_new();
    let _dir = with_knobs(&app).await;
    let mut rx = app.state.events().subscribe();

    // the row carries the schema and the values as they stand
    let (_, body) = call(&app, "GET", "/api/v1/plugins", None).await;
    let knobs = body["plugins"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "knobs")
        .unwrap();
    assert_eq!(
        knobs["settings_schema"]["properties"]["diff"]["title"],
        "Diff"
    );
    assert_eq!(knobs["settings"], json!({"diff": "inline", "wrap": true}));
    let list = body["plugins"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "list")
        .unwrap();
    assert!(list["settings_schema"].is_null() && list["settings"].is_null());

    // a change is checked against the plugin's schema and announced leaf by leaf
    let (status, body) = call(
        &app,
        "PATCH",
        "/api/v1/settings",
        Some(json!({"plugins": {"knobs": {"diff": "split"}}})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["plugins"], json!({"knobs": {"diff": "split"}}));
    let notice = rx.try_recv().unwrap();
    assert_eq!(notice.keys, Some(vec!["/plugins/knobs/diff".to_string()]));
    let (_, body) = call(&app, "GET", "/api/v1/plugins", None).await;
    let knobs = body["plugins"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "knobs")
        .unwrap();
    assert_eq!(knobs["settings"], json!({"diff": "split", "wrap": true}));

    // refused: a value outside the schema, a key it does not have, a plugin without settings
    for (patch, path) in [
        (
            json!({"plugins": {"knobs": {"diff": "wide"}}}),
            "/plugins/knobs/diff",
        ),
        (
            json!({"plugins": {"knobs": {"nope": 1}}}),
            "/plugins/knobs/nope",
        ),
        (
            json!({"plugins": {"list": {"anything": 1}}}),
            "/plugins/list",
        ),
        (
            json!({"plugins": {"knobs": {"wrap": {"deep": true}}}}),
            "/plugins/knobs/wrap",
        ),
    ] {
        let (status, body) = call(&app, "PATCH", "/api/v1/settings", Some(patch.clone())).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{patch}: {body}");
        let paths: Vec<&str> = body["violations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["path"].as_str().unwrap())
            .collect();
        assert!(paths.contains(&path), "{patch}: {body}");
    }
    assert!(rx.try_recv().is_err(), "a refusal announces nothing");

    // a plugin that is not registered now keeps what a newer or older setup wrote
    let (status, body) = call(
        &app,
        "PATCH",
        "/api/v1/settings",
        Some(json!({"plugins": {"gone": {"mode": "x"}}})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["plugins"]["gone"], json!({"mode": "x"}));
    assert_eq!(
        rx.try_recv().unwrap().keys,
        Some(vec!["/plugins/gone/mode".to_string()])
    );
}

/// The arguments the person gives an agent for every start: a line, as a
/// shell splits it, or null to clear it.
#[tokio::test]
async fn an_agent_s_arguments_are_a_line_without_the_flags_pinrail_sets() {
    let app = common::app_as_new();
    let patch = |id: &str, line: Value| json!({"agents": {"args": {id: line}}});
    // the person's own choice, permission checks turned off included
    let line = json!("--model opus --dangerously-skip-permissions");
    let (status, body) = call(
        &app,
        "PATCH",
        "/api/v1/settings",
        Some(patch("claude-code", line.clone())),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["agents"]["args"]["claude-code"], line);
    assert_eq!(
        app.state.settings().agent_args("claude-code"),
        ["--model", "opus", "--dangerously-skip-permissions"]
    );

    for (id, bad, says) in [
        ("claude-code", json!("--session-id abc"), "--session-id"),
        ("claude-code", json!("--name \"open"), "quote"),
        ("no-such-agent", json!("--model opus"), "agent"),
        ("claude-code", json!(["--model"]), "string"),
    ] {
        let (status, body) = call(&app, "PATCH", "/api/v1/settings", Some(patch(id, bad))).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(body["violations"][0]["path"], format!("/agents/args/{id}"));
        assert!(
            body["violations"][0]["message"]
                .as_str()
                .unwrap()
                .contains(says),
            "{body}"
        );
    }

    let (status, body) = call(
        &app,
        "PATCH",
        "/api/v1/settings",
        Some(patch("claude-code", Value::Null)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        body["agents"]["args"].get("claude-code").is_none(),
        "{body}"
    );
    assert!(app.state.settings().agent_args("claude-code").is_empty());
}
