//! The database's own promises: a review ends once whichever way, status
//! is answered by SQL, and migrations: a new file records what it ran, and
//! a file from a newer build is refused.

use std::path::Path;

use chrono::{Duration, Utc};
use pinrail_core::attachments::ReviewAttachment;
use pinrail_core::db::{Db, Filters, LATEST_MIGRATION, NotStored};
use pinrail_core::reviews::{Decision, Kind, Review, Source, Status};
use serde_json::{Map, json};

fn review(id: &str, expires_in: Option<Duration>) -> Review {
    Review {
        starred_at: None,
        starred: false,
        project: None,
        items: Vec::new(),
        attachments: Vec::new(),
        attachments_total: (0, 0),
        id: id.into(),
        kind: Kind::Review,
        plugin: "list".into(),
        plugin_version: "1.0.0".into(),
        plugin_bundle: None,
        title: format!("review {id}"),
        origin: Map::new(),
        requested_by: None,
        session: None,
        created_at: Utc::now(),
        expires_at: expires_in.map(|d| Utc::now() + d),
        revises: None,
        summary: None,
        payload: Some(json!({})),
        decision: None,
        agent_note: None,
        withdrawn_at: None,
        withdrawn_reason: None,
        withdrawn_by: None,
        withdrawn_via: None,
        withdrawn_session: None,
        discarded_at: None,
        discarded_by: None,
        discarded_reason: None,
        discarded_via: None,
        discarded_session: None,
    }
}

fn decision() -> Decision {
    Decision {
        decided_by: Some("pat".into()),
        decided_at: Utc::now(),
        data: json!({"ok": true}),
        summary: None,
        via: None,
        session: None,
    }
}

fn by_status(db: &Db, status: Status) -> Vec<String> {
    let filters = Filters {
        statuses: vec![status],
        ..Filters::default()
    };
    db.list(&filters, Utc::now())
        .unwrap()
        .into_iter()
        .map(|r| r.id)
        .collect()
}

/// Expiry has no row of its own, so the insert itself refuses an ending
/// once the review's time is up, whatever the caller checked before.
#[test]
fn deleting_a_review_takes_what_hangs_off_it() {
    let db = Db::in_memory().unwrap();
    let sha = "ab".repeat(32);
    db.insert_blob(&sha, 3).unwrap();
    let mut first = review("r_1", None);
    first.payload = Some(json!({"items": [{"id": 1}]}));
    first.attachments = vec![ReviewAttachment {
        name: "a.png".into(),
        sha256: sha.clone(),
        size: 3,
        media_type: "image/png".into(),
    }];
    db.insert_review(&first, None).unwrap().unwrap();
    db.insert_decision("r_1", &decision(), None, None)
        .unwrap()
        .unwrap();
    let mut second = review("r_2", None);
    second.revises = Some("r_1".into());
    second.attachments = first.attachments.clone();
    db.insert_review(&second, None).unwrap().unwrap();

    let read = db.get_review("r_1").unwrap().unwrap();
    assert_eq!(read.payload, Some(json!({"items": [{"id": 1}]})));

    // the older round goes, the newer one stays and revises nothing
    assert_eq!(db.delete_reviews(&["r_1"]).unwrap(), 1);
    assert!(db.get_review("r_1").unwrap().is_none());
    assert_eq!(db.get_review("r_2").unwrap().unwrap().revises, None);
    // the file both carried stays while one of them names it
    let later = Utc::now() + Duration::hours(1);
    assert!(db.delete_orphan_blobs(later).unwrap().is_empty());
    db.delete_reviews(&["r_2"]).unwrap();
    assert_eq!(db.delete_orphan_blobs(later).unwrap(), vec![sha]);
}

/// Two rounds that revise the same review in a race: the unique index
/// refuses the second with the code the service reads it by.
#[test]
fn a_second_round_of_the_same_review_is_refused_as_a_unique_violation() {
    let db = Db::in_memory().unwrap();
    db.insert_review(&review("r_1", None), None)
        .unwrap()
        .unwrap();
    let mut first = review("r_2", None);
    first.revises = Some("r_1".into());
    db.insert_review(&first, None).unwrap().unwrap();
    let mut second = review("r_3", None);
    second.revises = Some("r_1".into());
    match db.insert_review(&second, None) {
        Err(rusqlite::Error::SqliteFailure(error, _)) => {
            assert_eq!(error.extended_code, rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE)
        }
        other => panic!("{other:?}"),
    }
}

/// A round whose earlier round the history sweep deleted after it was
/// checked is not stored, and says which round is gone.
#[test]
fn a_round_of_a_review_that_is_gone_is_not_stored() {
    let db = Db::in_memory().unwrap();
    let mut round = review("r_2", None);
    round.revises = Some("r_gone".into());
    assert!(matches!(
        db.insert_review_once(&round, None).unwrap(),
        Err(NotStored::RevisesGone(id)) if id == "r_gone"
    ));
    assert!(db.get_review("r_2").unwrap().is_none());
}

#[test]
fn nothing_ends_a_review_after_it_expired() {
    let db = Db::in_memory().unwrap();
    db.insert_review(&review("r_1", Some(Duration::seconds(-1))), None)
        .unwrap()
        .unwrap();
    assert!(
        db.insert_decision("r_1", &decision(), None, None)
            .unwrap()
            .is_none()
    );
    assert!(
        db.insert_withdrawal("r_1", Utc::now(), None, None, None, None)
            .unwrap()
            .is_none()
    );
    assert!(
        db.insert_discard("r_1", Utc::now(), Some("pat"), None, &Source::api())
            .unwrap()
            .is_none()
    );
    assert_eq!(by_status(&db, Status::Expired), vec!["r_1".to_string()]);
}

#[test]
fn a_review_ends_once_whichever_way() {
    let db = Db::in_memory().unwrap();
    db.insert_review(&review("r_1", None), None)
        .unwrap()
        .unwrap();
    assert!(
        db.insert_decision("r_1", &decision(), Some("note"), None)
            .unwrap()
            .is_some()
    );
    // every other ending loses to the one on record, across kinds
    assert!(
        db.insert_discard("r_1", Utc::now(), Some("pat"), Some("late"), &Source::api())
            .unwrap()
            .is_none()
    );
    assert!(
        db.insert_withdrawal("r_1", Utc::now(), None, None, None, None)
            .unwrap()
            .is_none()
    );
    assert!(
        db.insert_decision("r_1", &decision(), None, None)
            .unwrap()
            .is_none()
    );
    let r = db.get_review("r_1").unwrap().unwrap();
    assert_eq!(r.status(Utc::now()), Status::Decided);
    assert_eq!(r.agent_note.as_deref(), Some("note"));
    assert!(r.discarded_at.is_none() && r.withdrawn_at.is_none());

    db.insert_review(&review("r_2", None), None)
        .unwrap()
        .unwrap();
    assert!(
        db.insert_discard("r_2", Utc::now(), Some("pat"), Some("no"), &Source::api())
            .unwrap()
            .is_some()
    );
    assert!(
        db.insert_decision("r_2", &decision(), None, None)
            .unwrap()
            .is_none()
    );
    let r = db.get_review("r_2").unwrap().unwrap();
    assert_eq!(r.status(Utc::now()), Status::Discarded);
    assert_eq!(r.discarded_by.as_deref(), Some("pat"));
    assert_eq!(r.discarded_reason.as_deref(), Some("no"));
    assert!(r.decision.is_none() && r.agent_note.is_none());
}

#[test]
fn status_is_answered_by_the_query_and_the_count_is_not_a_listing() {
    let db = Db::in_memory().unwrap();
    for i in 0..7 {
        db.insert_review(&review(&format!("r_{i}"), None), None)
            .unwrap()
            .unwrap();
    }
    db.insert_review(&review("r_x", Some(Duration::seconds(-5))), None)
        .unwrap()
        .unwrap();
    db.insert_review(&review("r_y", Some(Duration::hours(1))), None)
        .unwrap()
        .unwrap();
    db.insert_decision("r_0", &decision(), None, None).unwrap();
    db.insert_withdrawal("r_1", Utc::now(), None, Some("gone"), None, None)
        .unwrap();
    db.insert_discard("r_2", Utc::now(), Some("pat"), None, &Source::api())
        .unwrap();

    assert_eq!(by_status(&db, Status::Decided), vec!["r_0"]);
    assert_eq!(by_status(&db, Status::Withdrawn), vec!["r_1"]);
    assert_eq!(by_status(&db, Status::Discarded), vec!["r_2"]);
    assert_eq!(by_status(&db, Status::Expired), vec!["r_x"]);
    let mut pending = by_status(&db, Status::Pending);
    pending.sort();
    assert_eq!(pending, vec!["r_3", "r_4", "r_5", "r_6", "r_y"]);

    // several statuses at once, and the limit applied to the matches
    let filters = Filters {
        statuses: vec![Status::Withdrawn, Status::Discarded],
        limit: 1,
        ..Filters::default()
    };
    let some = db.list(&filters, Utc::now()).unwrap();
    assert_eq!(some.len(), 1);
    assert_eq!(some[0].id, "r_2", "newest first");
    assert_eq!(
        db.count(&filters, Utc::now()).unwrap(),
        2,
        "a count ignores the limit"
    );
    let pending = Filters {
        statuses: vec![Status::Pending],
        limit: 2,
        ..Filters::default()
    };
    assert_eq!(db.count(&pending, Utc::now()).unwrap(), 5);
    assert_eq!(db.list(&pending, Utc::now()).unwrap().len(), 2);
}

fn applied(path: &Path) -> Vec<i64> {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.prepare("SELECT version FROM schema_migrations ORDER BY version")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn a_new_file_records_each_migration_it_ran() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pinrail.db");
    drop(Db::open(&path).unwrap());
    let versions = applied(&path);
    assert_eq!(versions.last(), Some(&LATEST_MIGRATION));
    // opening again runs nothing
    drop(Db::open(&path).unwrap());
    assert_eq!(applied(&path), versions);
}

#[test]
fn a_file_a_newer_build_migrated_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pinrail.db");
    drop(Db::open(&path).unwrap());
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute(
        "INSERT INTO schema_migrations VALUES (20990101000000, NULL)",
        [],
    )
    .unwrap();
    drop(conn);
    let error = Db::open(&path).unwrap_err().to_string();
    assert!(error.contains("newer Pinrail"), "{error}");
}

/// A pending review moving to another version and a decision made against
/// the version it had: whichever is written first wins, and the other is
/// refused, so a decision is never recorded with a version nobody saw.
#[test]
fn a_move_and_a_decision_have_one_winner() {
    use pinrail_core::db::BundleRecord;
    let db = Db::in_memory().unwrap();
    for hash in ["b1", "b2", "b3"] {
        db.insert_bundle(
            &BundleRecord {
                hash: hash.repeat(32),
                name: "list".into(),
                version: "1.0.0".into(),
                manifest: "{}".into(),
                size: 1,
                stored_at: Utc::now().to_rfc3339(),
            },
            "",
        )
        .unwrap();
    }
    let (b1, b2, b3) = ("b1".repeat(32), "b2".repeat(32), "b3".repeat(32));
    let attrs = json!({"from": "1.0.0", "to": "1.0.1"});

    // the move first: a decision checked against the old version is refused
    let mut first = review("r_1", None);
    first.plugin_bundle = Some(b1.clone());
    db.insert_review(&first, None).unwrap().unwrap();
    assert!(
        db.move_review("r_1", Some(&b1), &b2, "1.0.1", None, &attrs)
            .unwrap()
            .is_some()
    );
    assert!(
        db.insert_decision("r_1", &decision(), None, Some(&b1))
            .unwrap()
            .is_none()
    );
    // a move from a version the review no longer has is refused too
    assert!(
        db.move_review("r_1", Some(&b1), &b3, "1.0.2", None, &attrs)
            .unwrap()
            .is_none()
    );
    assert!(
        db.insert_decision("r_1", &decision(), None, Some(&b2))
            .unwrap()
            .is_some()
    );

    // the decision first: the review no longer moves
    let mut second = review("r_2", None);
    second.plugin_bundle = Some(b1.clone());
    db.insert_review(&second, None).unwrap().unwrap();
    db.insert_decision("r_2", &decision(), None, Some(&b1))
        .unwrap()
        .unwrap();
    assert!(
        db.move_review("r_2", Some(&b1), &b2, "1.0.1", None, &attrs)
            .unwrap()
            .is_none()
    );
    assert_eq!(
        db.get_review("r_2")
            .unwrap()
            .unwrap()
            .plugin_bundle
            .as_deref(),
        Some(b1.as_str())
    );
}

fn extension<'a>(
    id: &'a str,
    origin: &'a str,
    token_digest: &'a str,
) -> pinrail_core::db::NewBrowserExtension<'a> {
    pinrail_core::db::NewBrowserExtension {
        id,
        name: "Pinrail",
        browser: "Chrome",
        origin,
        token_digest,
        scopes: &[],
    }
}

#[test]
fn a_revoked_browser_extension_is_not_listed_and_its_token_finds_nothing() {
    let db = Db::in_memory().unwrap();
    let now = Utc::now();
    let scopes = ["sessions:read".to_string(), "sessions:message".to_string()];
    let mut new = extension("bx_1", "chrome-extension://abc", "d1");
    new.scopes = &scopes;
    let added = db.add_browser_extension(&new, now).unwrap();
    assert_eq!(added.scopes, scopes);
    assert_eq!(added.last_used_at, None);
    assert_eq!(
        db.browser_extension_for_token("d1").unwrap().unwrap().id,
        "bx_1"
    );

    db.touch_browser_extension("bx_1", now).unwrap();
    let listed = db.browser_extensions().unwrap();
    assert_eq!(listed.len(), 1);
    assert!(listed[0].last_used_at.is_some());

    assert!(db.revoke_browser_extension("bx_1", now).unwrap());
    assert!(db.browser_extensions().unwrap().is_empty());
    assert!(db.browser_extension_for_token("d1").unwrap().is_none());
    // there is nothing left to revoke
    assert!(!db.revoke_browser_extension("bx_1", now).unwrap());
}

#[test]
fn pairing_again_from_an_origin_revokes_its_earlier_extension() {
    let db = Db::in_memory().unwrap();
    let now = Utc::now();
    let (chrome, firefox) = ("chrome-extension://abc", "moz-extension://def");
    db.add_browser_extension(&extension("bx_1", chrome, "d1"), now)
        .unwrap();
    db.add_browser_extension(&extension("bx_2", firefox, "d2"), now)
        .unwrap();
    db.add_browser_extension(&extension("bx_3", chrome, "d3"), now)
        .unwrap();

    let mut ids: Vec<String> = db
        .browser_extensions()
        .unwrap()
        .into_iter()
        .map(|e| e.id)
        .collect();
    ids.sort();
    assert_eq!(ids, ["bx_2", "bx_3"]);
    assert!(db.browser_extension_for_token("d1").unwrap().is_none());
    assert!(db.browser_extension_for_token("d3").unwrap().is_some());
}
