//! What a plugin view can send to the network from the app's web view.
//! `mise run check:views` runs it.
//!
//! A hidden window shows a frame with a view's sandbox and policy, which
//! tries each way out, as do the frames nested in it. Listeners on
//! 127.0.0.1 record what arrives; nothing leaves this computer. It runs
//! with nothing closed first, where everything must arrive, or the check
//! would show nothing; then with the script alone; then as the app runs.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, UdpSocket};
use std::process::{Command, ExitCode};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pinrail_desktop::view_network;
use tauri::{WebviewUrl, WebviewWindowBuilder};

const PHASES: [&str; 3] = ["open", "script", "closed"];
/// The frames that run in every web view, and one that some do not run.
const FRAMES: [&str; 3] = ["view", "srcdoc", "nested"];
const JAVASCRIPT: &str = "javascript";
/// How long to wait for what must arrive, and for what must not. What
/// arrives does so within a second.
const ARRIVES: Duration = Duration::from_secs(20);
const QUIET: Duration = Duration::from_secs(4);

#[derive(Default)]
struct Seen {
    /// what each frame that ran found to open a connection with
    frames: BTreeMap<String, String>,
    /// the ways out that reached a listener, such as `srcdoc udp`
    arrived: BTreeSet<String>,
}

fn main() -> ExitCode {
    if let Some(phase) = std::env::args().nth(1) {
        run(&phase);
    }
    let exe = std::env::current_exe().unwrap();
    let failed = PHASES
        .iter()
        .filter(|phase| !Command::new(&exe).arg(phase).status().unwrap().success())
        .count();
    ExitCode::from(u8::from(failed > 0))
}

/// Opens the window for one phase, and exits once it is checked.
fn run(phase: &str) -> ! {
    let seen = Arc::new(Mutex::new(Seen::default()));
    let url = serve(&seen);
    let mut app = tauri::Builder::default();
    if phase == "closed" {
        app = app.plugin(view_network::plugin());
    }
    let phase = phase.to_string();
    app.setup(move |app| {
        #[cfg(target_os = "macos")]
        app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
        let mut window =
            WebviewWindowBuilder::new(app, "views", WebviewUrl::External(url.parse()?))
                .visible(false)
                .incognito(true);
        if phase == "script" {
            window = window.initialization_script_for_all_frames(view_network::SCRIPT);
        }
        window.build()?;
        std::thread::spawn(move || {
            let checked = check(&phase, &seen);
            let seen = seen.lock().unwrap();
            println!(
                "{phase}: {}",
                checked.as_ref().err().map_or("ok", String::as_str)
            );
            println!("  frames that ran: {:?}", seen.frames);
            println!("  arrived: {:?}", seen.arrived);
            std::process::exit(i32::from(checked.is_err()));
        });
        Ok(())
    })
    .run(tauri::test::mock_context(tauri::test::noop_assets()))
    .unwrap();
    unreachable!("the check exits")
}

fn check(phase: &str, seen: &Mutex<Seen>) -> Result<(), String> {
    let until = |done: &dyn Fn(&Seen) -> bool| {
        let start = Instant::now();
        while start.elapsed() < ARRIVES {
            if done(&seen.lock().unwrap()) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    };
    if !until(&|seen| FRAMES.iter().all(|kind| seen.frames.contains_key(*kind))) {
        return Err("FAILED, a frame did not run".into());
    }
    if phase == "open" {
        let all = |seen: &Seen| {
            FRAMES.iter().all(|kind| {
                ways()
                    .iter()
                    .all(|way| seen.arrived.contains(&format!("{kind} {way}")))
            })
        };
        return until(&all)
            .then_some(())
            .ok_or("FAILED, not everything arrives with nothing closed".into());
    }
    std::thread::sleep(QUIET);
    let seen = seen.lock().unwrap();
    let left = seen.frames.values().any(|found| !found.is_empty());
    let out = seen
        .arrived
        .iter()
        // no script closes `preconnect` links, only macOS's settings
        .any(|way| {
            !way.ends_with("preconnect") || (phase == "closed" && cfg!(target_os = "macos"))
        });
    if left || out {
        return Err("FAILED, a view can reach the network".into());
    }
    Ok(())
}

/// The ways out that are open in this system's web view with nothing closed.
fn ways() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        &["udp", "tcp", "preconnect"]
    } else {
        &["udp", "tcp"]
    }
}

/// Starts a listener for each frame's ways out, and the server of the pages.
fn serve(seen: &Arc<Mutex<Seen>>) -> String {
    let mut ports = serde_json::Map::new();
    for kind in FRAMES.into_iter().chain([JAVASCRIPT]) {
        let udp = UdpSocket::bind("127.0.0.1:0").unwrap();
        let mut frame = serde_json::json!({"udp": udp.local_addr().unwrap().port()});
        let record = {
            let seen = seen.clone();
            move |way: &str| {
                let arrived = format!("{kind} {way}");
                seen.lock().unwrap().arrived.insert(arrived);
            }
        };
        for way in ["tcp", "preconnect"] {
            let tcp = TcpListener::bind("127.0.0.1:0").unwrap();
            frame[way] = tcp.local_addr().unwrap().port().into();
            let record = record.clone();
            std::thread::spawn(move || tcp.incoming().for_each(|_| record(way)));
        }
        std::thread::spawn(move || {
            while udp.recv(&mut [0; 1024]).is_ok() {
                record("udp");
            }
        });
        ports.insert(kind.into(), frame);
    }
    let view = include_str!("view_network.html")
        .replace("__PORTS__", &serde_json::Value::from(ports).to_string());
    // the app's page: it frames the view, and passes on what the frames say
    let shell = r#"<!doctype html><script>
        addEventListener("message", ({ data }) => fetch(`/ran/${data.kind}/${encodeURIComponent(data.found)}`));
        </script><iframe sandbox="allow-scripts" src="/view"></iframe>"#;
    // the policy the core serves a view with, without its bundle's address
    let policy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; \
                  connect-src 'none'; form-action 'none'; base-uri 'none'";

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let seen = seen.clone();
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut request = BufReader::new(&stream).lines().map_while(Result::ok);
            let line = request.next().unwrap_or_default();
            // the rest of the request, so that closing does not reset it
            request.take_while(|line| !line.is_empty()).for_each(drop);
            let path = line.split(' ').nth(1).unwrap_or_default();
            if let Some((kind, found)) = path
                .strip_prefix("/ran/")
                .and_then(|ran| ran.split_once('/'))
            {
                let mut seen = seen.lock().unwrap();
                seen.frames.insert(kind.into(), found.replace("%20", " "));
            }
            let (policy, body) = match path {
                "/view" => (policy, view.as_str()),
                "/" => ("default-src 'self' 'unsafe-inline'", shell),
                _ => ("default-src 'none'", ""),
            };
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Security-Policy: {policy}\r\n\
                 Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    url
}
