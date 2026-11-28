//! The browser link: a paired extension opens it with a ticket and shares
//! tabs with sessions, until it stops, the person stops it in the app, or
//! the person removes the extension.

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use common::{App, app, call, call_as};
use futures_util::{SinkExt, StreamExt};
use pinrail_core::browser_link::{MAX_TABS, VERSION};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// The origin of the extension that pairs, and of another one.
const CHROME: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const OTHER: &str = "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba";

/// The secret the extension keeps, as it presents it.
const SECRET: &str = "5ec2e75ec2e75ec2e75ec2e75ec2e75ec2e75ec2e75ec2e75ec2e75ec2e75ec2";

const AGENT: &str = "claude-code";

/// A core served on a port of its own.
struct Served {
    app: App,
    port: u16,
}

async fn served() -> Served {
    let app = app();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let router = app.router.clone();
    tokio::spawn(async move { axum::serve(listener, router).await });
    Served { app, port }
}

/// Pairs the extension at `origin` with these scopes, and answers its
/// token and its id.
async fn pair(app: &App, origin: &str, scopes: &[&str]) -> (String, String) {
    let asking = json!({
        "name": "Pinrail",
        "browser": "Chrome",
        "scopes": scopes,
        "secret_digest": pinrail_core::runtime::digest(SECRET),
    });
    let from = [("origin", origin)];
    let (status, pairing) =
        call_as(app, "POST", "/api/v1/browser/pairings", Some(asking), &from).await;
    assert_eq!(status, StatusCode::CREATED, "{pairing}");
    let id = pairing["id"].as_str().unwrap();
    let approve = format!("/api/v1/browser/pairings/{id}/approve");
    let (status, _) = call(app, "POST", &approve, Some(json!({ "scopes": scopes }))).await;
    assert_eq!(status, StatusCode::CREATED);
    let wait = format!("/api/v1/browser/pairings/{id}/wait?timeout=0");
    let secret = format!("Bearer {SECRET}");
    let (_, paired) = call_as(
        app,
        "GET",
        &wait,
        None,
        &[("origin", origin), ("authorization", &secret)],
    )
    .await;
    (
        paired["token"].as_str().unwrap().to_string(),
        paired["extension"]["id"].as_str().unwrap().to_string(),
    )
}

/// A session of the agent, as its first status creates it: the agent's own
/// id for it is `name`. Answers Pinrail's id.
async fn session(app: &App, name: &str) -> String {
    let path = format!("/api/v1/sessions/{AGENT}/{name}/status");
    let status = json!({ "text": "Fix the header", "kind": "start" });
    let (status, body) = call_as(app, "POST", &path, Some(status), &[]).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    common::sid(app, AGENT, name)
}

impl Served {
    async fn ticket(&self, token: &str) -> String {
        let bearer = format!("Bearer {token}");
        let (status, body) = call_as(
            &self.app,
            "POST",
            "/api/v1/browser/link/tickets",
            None,
            &[("origin", CHROME), ("authorization", &bearer)],
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        assert_eq!(body["expires_in"], 30);
        body["ticket"].as_str().unwrap().to_string()
    }

    async fn connect(&self, ticket: &str, origin: Option<&str>) -> Socket {
        let url = format!(
            "ws://127.0.0.1:{}/api/v1/browser/link?ticket={ticket}",
            self.port
        );
        let mut request = url.into_client_request().unwrap();
        if let Some(origin) = origin {
            request
                .headers_mut()
                .insert("origin", origin.parse().unwrap());
        }
        tokio_tungstenite::connect_async(request).await.unwrap().0
    }

    /// Opens the link of the extension with `token`, sharing these tabs.
    async fn link(&self, token: &str, tabs: Value) -> Socket {
        let ticket = self.ticket(token).await;
        let mut socket = self.connect(&ticket, Some(CHROME)).await;
        let hello = hear(&mut socket).await;
        assert_eq!(hello["t"], "hello");
        assert_eq!(hello["v"], VERSION);
        say(
            &mut socket,
            json!({ "t": "hello", "v": VERSION, "tabs": tabs }),
        )
        .await;
        // the core answers in order, so the tabs are in once the pong is back
        say(&mut socket, json!({ "t": "ping" })).await;
        assert_eq!(hear(&mut socket).await["t"], "pong");
        socket
    }
}

async fn say(socket: &mut Socket, message: Value) {
    socket
        .send(Message::Text(message.to_string().into()))
        .await
        .unwrap();
}

/// The next JSON message the core sends.
async fn hear(socket: &mut Socket) -> Value {
    let message = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .expect("the core sent nothing");
    match message {
        Some(Ok(Message::Text(text))) => serde_json::from_str(&text).unwrap(),
        other => panic!("{other:?}"),
    }
}

/// The code the core closes the link with.
async fn closed(socket: &mut Socket) -> u16 {
    loop {
        let message = tokio::time::timeout(Duration::from_secs(5), socket.next())
            .await
            .expect("the core did not close the link");
        match message {
            Some(Ok(Message::Close(Some(frame)))) => return u16::from(frame.code),
            Some(Ok(Message::Text(_))) => {}
            other => panic!("{other:?}"),
        }
    }
}

fn tab(number: i64, session: &str) -> Value {
    json!({
        "tab": number, "agent": AGENT, "session": session,
        "url": "http://localhost:5173/settings", "title": "Settings", "state": "shared",
    })
}

#[tokio::test]
async fn a_ticket_is_given_to_an_extension_granted_the_link() {
    let served = served().await;
    let app = &served.app;
    let tickets = "/api/v1/browser/link/tickets";
    let (status, body) = call_as(app, "POST", tickets, None, &[("origin", CHROME)]).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"], "unpaired_extension");

    let (reader, _) = pair(app, OTHER, &["sessions:read"]).await;
    let bearer = format!("Bearer {reader}");
    let headers = [("origin", OTHER), ("authorization", bearer.as_str())];
    let (status, body) = call_as(app, "POST", tickets, None, &headers).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(body["error"], "scope");

    // the person token is not an extension's
    let (status, body) = call(app, "POST", tickets, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
    assert_eq!(body["error"], "browser_token");
}

#[tokio::test]
async fn the_link_opens_once_with_a_ticket_from_the_extensions_origin() {
    let served = served().await;
    let (token, _) = pair(&served.app, CHROME, &["browser:link"]).await;
    // another paired extension, which the ticket is not for
    pair(&served.app, OTHER, &["browser:link"]).await;

    let mut socket = served.connect("no-such-ticket", Some(CHROME)).await;
    assert_eq!(closed(&mut socket).await, 4001);

    let ticket = served.ticket(&token).await;
    let mut socket = served.connect(&ticket, Some(OTHER)).await;
    assert_eq!(closed(&mut socket).await, 4003);
    // the ticket is used up, whoever presented it
    let mut socket = served.connect(&ticket, Some(CHROME)).await;
    assert_eq!(closed(&mut socket).await, 4001);

    let ticket = served.ticket(&token).await;
    let mut socket = served.connect(&ticket, Some(CHROME)).await;
    assert_eq!(hear(&mut socket).await["t"], "hello");
    say(&mut socket, json!({ "t": "hello", "v": VERSION })).await;
    say(&mut socket, json!({ "t": "ping" })).await;
    assert_eq!(hear(&mut socket).await["t"], "pong");
}

#[tokio::test]
async fn an_extension_of_an_unknown_protocol_version_is_turned_away() {
    let served = served().await;
    let (token, _) = pair(&served.app, CHROME, &["browser:link"]).await;
    let ticket = served.ticket(&token).await;
    let mut socket = served.connect(&ticket, Some(CHROME)).await;
    let hello = hear(&mut socket).await;
    say(&mut socket, json!({ "t": "hello", "v": VERSION + 1 })).await;
    assert_eq!(closed(&mut socket).await, 4002);
    // the core said which versions it takes
    assert_eq!(hello["v"], VERSION);
    assert!(hello["oldest"].as_u64().unwrap() <= VERSION);
}

#[tokio::test]
async fn a_second_link_of_an_extension_replaces_its_first() {
    let served = served().await;
    let (token, _) = pair(&served.app, CHROME, &["browser:link"]).await;
    let mut first = served.link(&token, json!([])).await;
    let _second = served.link(&token, json!([])).await;
    assert_eq!(closed(&mut first).await, 4011);
}

#[tokio::test]
async fn removing_the_extension_closes_its_link_and_ends_its_sharing() {
    let served = served().await;
    let (token, extension) = pair(&served.app, CHROME, &["browser:link"]).await;
    let id = session(&served.app, "abc").await;
    let mut socket = served.link(&token, json!([tab(7, &id)])).await;
    let path = format!("/api/v1/browser/extensions/{extension}");
    let (status, _) = call(&served.app, "DELETE", &path, None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(closed(&mut socket).await, 4010);
    let link = served.app.state.browser_link();
    assert!(!link.is_connected(&extension));
    assert!(link.tabs(AGENT, &id).is_empty());
}

impl Served {
    /// A request an agent makes of its session's tabs.
    async fn agent(&self, name: &str, rest: &str) -> (StatusCode, Value) {
        let path = format!("/api/v1/sessions/{AGENT}/{name}/browser/{rest}");
        call_as(&self.app, "GET", &path, None, &[]).await
    }
}

#[tokio::test]
async fn a_shared_tab_is_listed_for_its_session_until_it_is_no_longer_shared() {
    let served = served().await;
    let (token, _) = pair(&served.app, CHROME, &["browser:link"]).await;
    let id = session(&served.app, "abc").await;
    let other = session(&served.app, "xyz").await;
    let mut notices = served.app.state.events().subscribe();
    let mut socket = served.link(&token, json!([tab(7, &id)])).await;

    // by the agent's own id, as the CLI asks, and by Pinrail's, as the app does
    for name in ["abc", id.as_str()] {
        let (status, listed) = served.agent(name, "tabs").await;
        assert_eq!(status, StatusCode::OK, "{listed}");
        let tabs = listed["tabs"].as_array().unwrap();
        assert_eq!(tabs.len(), 1, "{listed}");
        assert_eq!(tabs[0]["id"], "7");
        assert_eq!(tabs[0]["url"], "http://localhost:5173/settings");
        assert_eq!(tabs[0]["title"], "Settings");
        assert_eq!(tabs[0]["state"], "shared");
        assert_eq!(tabs[0]["actions"], false);
        assert_eq!(tabs[0]["connected"], true);
    }
    // a tab is shared with one session
    assert_eq!(served.agent("xyz", "tabs").await.1["tabs"], json!([]));
    assert_eq!(served.agent("nobody", "tabs").await.1["tabs"], json!([]));
    let notice = notices.recv().await.unwrap();
    assert_eq!(notice.kind, "browser_tabs_changed");
    assert_eq!(notice.session.unwrap()["id"], id);

    // the tab moves to another site, and then to the other session
    let mut moved = tab(7, &id);
    moved["state"] = json!("paused");
    say(&mut socket, json!({ "t": "tabs", "tabs": [moved] })).await;
    say(
        &mut socket,
        json!({ "t": "tabs", "tabs": [tab(7, &other)] }),
    )
    .await;
    say(&mut socket, json!({ "t": "ping" })).await;
    hear(&mut socket).await;
    assert_eq!(served.agent("abc", "tabs").await.1["tabs"], json!([]));
    assert_eq!(served.agent("xyz", "tabs").await.1["tabs"][0]["id"], "7");

    say(&mut socket, json!({ "t": "tabs", "tabs": [] })).await;
    say(&mut socket, json!({ "t": "ping" })).await;
    hear(&mut socket).await;
    assert_eq!(served.agent("xyz", "tabs").await.1["tabs"], json!([]));
}

#[tokio::test]
async fn a_tab_is_refused_for_an_unknown_session_and_past_four_in_a_session() {
    let served = served().await;
    let (token, _) = pair(&served.app, CHROME, &["browser:link"]).await;
    let id = session(&served.app, "abc").await;
    let mut tabs: Vec<Value> = (1..=MAX_TABS as i64 + 1).map(|n| tab(n, &id)).collect();
    tabs.push(tab(99, "s_unknown"));
    let ticket = served.ticket(&token).await;
    let mut socket = served.connect(&ticket, Some(CHROME)).await;
    hear(&mut socket).await;
    say(
        &mut socket,
        json!({ "t": "hello", "v": VERSION, "tabs": tabs }),
    )
    .await;

    let refused = [hear(&mut socket).await, hear(&mut socket).await];
    assert_eq!(refused[0]["t"], "refused");
    assert_eq!(refused[0]["tab"], MAX_TABS as i64 + 1);
    assert!(
        refused[0]["message"]
            .as_str()
            .unwrap()
            .contains("4 tabs are already shared")
    );
    assert_eq!(refused[1]["tab"], 99);
    let listed = served.agent("abc", "tabs").await.1;
    assert_eq!(listed["tabs"].as_array().unwrap().len(), MAX_TABS);
}

#[tokio::test]
async fn the_person_stops_sharing_a_tab_from_the_app() {
    let served = served().await;
    let (token, _) = pair(&served.app, CHROME, &["browser:link"]).await;
    let id = session(&served.app, "abc").await;
    let mut socket = served.link(&token, json!([tab(7, &id)])).await;

    let path = format!("/api/v1/sessions/{AGENT}/{id}/browser/tabs/7");
    // an agent cannot
    let (status, _) = call_as(&served.app, "DELETE", &path, None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, body) = call(&served.app, "DELETE", &path, None).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert_eq!(hear(&mut socket).await, json!({ "t": "unshare", "tab": 7 }));
    assert_eq!(served.agent("abc", "tabs").await.1["tabs"], json!([]));
    let (status, _) = call(&served.app, "DELETE", &path, None).await;
    assert_eq!(status, StatusCode::CONFLICT);
}
