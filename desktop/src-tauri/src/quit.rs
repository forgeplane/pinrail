//! Quitting while agents, or programs in the person's terminals, run in
//! Pinrail. The setting `/runtime/on_quit` decides: `ask` opens a dialog in
//! the window, `keep` quits and leaves everything running, and `stop` stops
//! the agents and closes the terminals first. Terminals in which only the
//! shell runs are no reason to ask. Restarting to install an update never
//! asks, because the agents and the terminals survive an update.
//!
//! Every way to quit that Pinrail controls requests an exit, which comes
//! here: Quit in the app menu and in the tray menu, and closing the window
//! when it quits. macOS also quits the app without asking it, from the
//! Dock or at logout; then only `stop` is applied, on the way out.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::menu::{Menu, MenuItem, MenuItemKind};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::native::Native;

/// The event that asks the window to open the quit dialog, with the
/// running agents, each one's agent, session title and folder, and the
/// terminals in which a program runs, as the API lists them.
const ASK_EVENT: &str = "pinrail:quit-asked";

/// What to do with an exit request.
#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    /// Quit at once.
    Quit,
    /// Stop every agent and close every terminal, then quit.
    StopAndQuit,
    /// Stay open and ask, if an agent or a program in a terminal runs.
    Ask,
}

/// The decision for an exit request, from the setting. `confirmed` is set
/// once the person has answered the dialog.
pub fn decide(on_quit: &str, confirmed: bool, restart: bool) -> Decision {
    if confirmed || restart {
        return Decision::Quit;
    }
    match on_quit {
        "keep" => Decision::Quit,
        "stop" => Decision::StopAndQuit,
        _ => Decision::Ask,
    }
}

/// Whether the person has answered the quit dialog, or what ran was
/// stopped on the way out already.
#[derive(Default)]
pub struct Quitting {
    confirmed: AtomicBool,
}

/// How long quitting waits for the hosts to take the requests to stop.
const STOP_WITHIN: Duration = Duration::from_secs(5);

/// How long quitting waits for each host to list its terminals.
const LIST_WITHIN: Duration = Duration::from_secs(2);

/// Stops every agent and closes every terminal, waiting at most
/// [`STOP_WITHIN`]: a host that does not answer must not keep the app from
/// quitting.
async fn stop_running(state: &pinrail_core::Pinrail) -> Result<(), String> {
    let runtime = state.runtime();
    let stop = async { tokio::join!(runtime.stop_all(), runtime.close_shells()) };
    match tokio::time::timeout(STOP_WITHIN, stop).await {
        Ok((agents, shells)) => agents.and(shells).map_err(|error| error.to_string()),
        Err(_) => {
            eprintln!("pinrail: stopping the agents and the terminals took too long");
            Ok(())
        }
    }
}

/// Notes that the agents and the terminals were stopped, so that the exit
/// does not stop them again while they end.
fn mark_stopped(app: &AppHandle) {
    if let Some(quitting) = app.try_state::<Quitting>() {
        quitting.confirmed.store(true, Ordering::SeqCst);
    }
}

/// The decision for an exit request now, or none before the core runs.
fn decision(app: &AppHandle, restart: bool) -> Option<Decision> {
    let native = app.try_state::<Native>()?;
    let confirmed = app
        .try_state::<Quitting>()
        .is_some_and(|q| q.confirmed.load(Ordering::SeqCst));
    let on_quit = native.state.settings().value("/runtime/on_quit");
    Some(decide(
        on_quit.as_str().unwrap_or("ask"),
        confirmed,
        restart,
    ))
}

/// The terminals in which a program runs, of those the hosts listed.
fn busy(shells: Vec<Value>) -> Vec<Value> {
    shells.into_iter().filter(|s| s["busy"] == true).collect()
}

/// What the dialog lists: the running agents and the terminals in which a
/// program runs. None when there are neither.
fn running(app: &AppHandle) -> Option<Value> {
    let state = app.try_state::<Native>()?.state.clone();
    let agents: Vec<Value> = state
        .runtime()
        .live()
        .unwrap_or_default()
        .into_iter()
        .map(|(run, title)| json!({"agent": run.agent, "title": title, "folder": run.folder}))
        .collect();
    let terminals = busy(tauri::async_runtime::block_on(async move {
        state.runtime().shells_within(LIST_WITHIN).await
    }));
    (!agents.is_empty() || !terminals.is_empty())
        .then(|| json!({ "running": agents, "terminals": terminals }))
}

/// Stops every agent and closes every terminal, waiting at most a few
/// seconds for the hosts to take the requests.
fn stop_all(app: &AppHandle) {
    let Some(native) = app.try_state::<Native>() else {
        return;
    };
    let state = native.state.clone();
    let stopped = tauri::async_runtime::block_on(async move { stop_running(&state).await });
    if let Err(error) = stopped {
        eprintln!("pinrail: the agents and the terminals could not all be stopped: {error}");
    }
    mark_stopped(app);
}

/// Handles an exit request: lets it through, stops what runs first, or
/// keeps the app open and asks in the window.
pub fn on_exit_requested(app: &AppHandle, code: Option<i32>, api: &tauri::ExitRequestApi) {
    match decision(app, code == Some(tauri::RESTART_EXIT_CODE)) {
        None | Some(Decision::Quit) => {}
        Some(Decision::StopAndQuit) => stop_all(app),
        Some(Decision::Ask) => {
            let Some(running) = running(app) else {
                return;
            };
            api.prevent_exit();
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            let _ = app.emit(ASK_EVENT, running);
        }
    }
}

/// On the way out, when macOS quit the app without an exit request:
/// applies `stop`, which must not be skipped.
pub fn on_exit(app: &AppHandle) {
    if decision(app, false) == Some(Decision::StopAndQuit) {
        stop_all(app);
    }
}

/// The quit dialog's answer: quit, after stopping the agents and
/// closing the terminals with `stop`.
/// With `remember`, the choice becomes `/runtime/on_quit`, so that the
/// next quit does not ask.
#[tauri::command]
pub async fn quit(app: AppHandle, stop: bool, remember: bool) -> Result<(), String> {
    let native = app.state::<Native>();
    if remember {
        let choice = if stop { "stop" } else { "keep" };
        native
            .state
            .settings()
            .change(&json!({"runtime": {"on_quit": choice}}))
            .map_err(|error| error.to_string())?;
    }
    if stop {
        stop_running(&native.state).await?;
    }
    mark_stopped(&app);
    app.exit(0);
    Ok(())
}

/// Replaces the menu's standard Quit item, which on macOS ends the app
/// without an exit request, with one that requests it.
pub fn replace_quit_item<R: Runtime>(app: &AppHandle<R>, menu: &Menu<R>) -> tauri::Result<()> {
    for item in menu.items()? {
        let MenuItemKind::Submenu(submenu) = item else {
            continue;
        };
        for (at, entry) in submenu.items()?.iter().enumerate() {
            let MenuItemKind::Predefined(predefined) = entry else {
                continue;
            };
            let text = predefined.text()?;
            if !text.starts_with("Quit") {
                continue;
            }
            submenu.remove(entry)?;
            submenu.insert(
                &MenuItem::with_id(app, "quit", text, true, Some("CmdOrCtrl+Q"))?,
                at,
            )?;
            return Ok(());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_setting_decides_until_the_person_has_answered() {
        assert_eq!(decide("ask", false, false), Decision::Ask);
        assert_eq!(decide("keep", false, false), Decision::Quit);
        assert_eq!(decide("stop", false, false), Decision::StopAndQuit);
        assert_eq!(decide("ask", true, false), Decision::Quit);
        assert_eq!(decide("stop", true, false), Decision::Quit);
    }

    #[test]
    fn restarting_to_update_never_asks_or_stops() {
        assert_eq!(decide("ask", false, true), Decision::Quit);
        assert_eq!(decide("stop", false, true), Decision::Quit);
    }

    #[test]
    fn only_terminals_that_run_a_program_are_asked_about() {
        let shells = vec![
            json!({"terminal": "local:t_1", "busy": false}),
            json!({"terminal": "local:t_2", "busy": true}),
        ];
        assert_eq!(
            busy(shells),
            [json!({"terminal": "local:t_2", "busy": true})]
        );
    }
}
