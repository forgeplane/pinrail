//! The desktop app starts the review server on loopback and shows the shell.
//! Closing the window hides it; the app lives in the menu bar until "Quit".

mod agent_skills;
#[cfg(test)]
mod agents_json;
#[cfg(debug_assertions)]
mod bench;
mod cli_install;
#[cfg(target_os = "macos")]
mod clipboard_mac;
#[cfg(windows)]
mod clipboard_windows;
mod headless;
mod native;
#[cfg(target_os = "linux")]
mod notify_linux;
#[cfg(target_os = "macos")]
mod notify_mac;
#[cfg(windows)]
mod notify_windows;
mod quit;
mod shell_profile;
mod startup;
mod uninstall;
mod updater;
pub mod view_network;
mod window_buttons;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use pinrail_core::Config;
use pinrail_core::{Pinrail, api};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_deep_link::DeepLinkExt;

use native::Native;
use updater::Updates;

/// The shell listens for this; the payload names the command.
const COMMAND_EVENT: &str = "pinrail:command";

/// Where the shell finds the server the app started, and the person token
/// it proves with that it acts for the person. Only the window gets the
/// token: the core keeps it in memory and never writes it down.
#[derive(Clone, serde::Serialize)]
struct ServerUrl {
    url: String,
    token: String,
}

/// The paths of the files copied to the clipboard, as Finder copies them,
/// for a terminal to paste: none when it holds no files.
#[cfg(target_os = "macos")]
#[tauri::command]
fn clipboard_files() -> Vec<String> {
    clipboard_mac::copied_files()
}

/// The paths of the files copied in Explorer, for a terminal to paste.
/// Async, as it can wait a moment for the clipboard.
#[cfg(windows)]
#[tauri::command]
async fn clipboard_files() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(clipboard_windows::copied_files)
        .await
        .unwrap_or_default()
}

/// On Linux, no files: a terminal reads a paste's URI list.
#[cfg(not(any(target_os = "macos", windows)))]
#[tauri::command]
fn clipboard_files() -> Vec<String> {
    Vec::new()
}

/// The paths of the files of the last drag, which a terminal pastes when
/// they are dropped on it: none when it carried no files.
#[cfg(target_os = "macos")]
#[tauri::command]
fn dragged_files() -> Vec<String> {
    clipboard_mac::dragged_files()
}

/// The paths of the files of the drop the page just posted. Async, so it
/// waits off the main thread, where WebView2 delivers the post.
#[cfg(windows)]
#[tauri::command]
async fn dragged_files(id: Option<u64>) -> Vec<String> {
    let Some(id) = id else {
        return Vec::new();
    };
    tauri::async_runtime::spawn_blocking(move || clipboard_windows::dragged_files(id))
        .await
        .unwrap_or_default()
}

/// On Linux, none: a terminal reads a drop's URI list.
#[cfg(not(any(target_os = "macos", windows)))]
#[tauri::command]
fn dragged_files() -> Vec<String> {
    Vec::new()
}

#[tauri::command]
fn server_url(server: State<'_, ServerUrl>) -> ServerUrl {
    server.inner().clone()
}

/// Where the window's buttons are, for the shell to place its title bar's
/// controls beside them: on macOS only, where they overlay the shell.
#[tauri::command]
async fn window_buttons(window: tauri::WebviewWindow) -> Option<window_buttons::WindowButtons> {
    #[cfg(target_os = "macos")]
    {
        let (send, receive) = std::sync::mpsc::channel();
        let measured = window.clone();
        window
            .run_on_main_thread(move || {
                let _ = send.send(window_buttons::measure(&measured));
            })
            .ok()?;
        receive.recv().ok().flatten()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        None
    }
}

/// The route the shell should show, sent before it was listening.
#[tauri::command]
fn take_pending_route(native: State<'_, Native>) -> Option<String> {
    native.take_pending_route()
}

/// The global shortcut as registered, with the error when it is not.
#[tauri::command]
fn shortcut_state(native: State<'_, Native>) -> native::ShortcutState {
    native.shortcut_state()
}

/// What macOS will do with a notification; `None` outside an app bundle,
/// where the plugin's notification is all there is.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn notification_status(app: AppHandle) -> Option<notify_mac::Status> {
    if !notify_mac::available() {
        return None;
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Mutex::new(Some(tx));
    app.run_on_main_thread(move || {
        notify_mac::status(move |status| {
            if let Some(tx) = tx.lock().unwrap().take() {
                let _ = tx.send(status);
            }
        })
    })
    .ok()?;
    rx.await.ok()
}

/// Asks macOS to let the app notify, then reports as `notification_status`;
/// the welcome screen's and Settings' *Turn on notifications*.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn request_notifications(app: AppHandle) -> Option<notify_mac::Status> {
    if !notify_mac::available() {
        return None;
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Mutex::new(Some(tx));
    app.run_on_main_thread(move || {
        notify_mac::request(move |_| {
            if let Some(tx) = tx.lock().unwrap().take() {
                let _ = tx.send(());
            }
        })
    })
    .ok()?;
    rx.await.ok()?;
    notification_status(app).await
}

/// What Windows will do with the app's toasts, in macOS's terms: allowed
/// or not, as banners. Windows asks no one, so there is nothing to request.
#[cfg(windows)]
#[derive(serde::Serialize)]
struct WindowsNotifications {
    authorization: &'static str,
    alert_style: &'static str,
    alerts: bool,
    sound: bool,
    badge: bool,
    shows: bool,
}

#[cfg(windows)]
#[tauri::command]
async fn notification_status(app: AppHandle) -> Option<WindowsNotifications> {
    let allowed = tauri::async_runtime::spawn_blocking(move || notify_windows::allowed(&app))
        .await
        .ok()??;
    Some(WindowsNotifications {
        authorization: if allowed { "authorized" } else { "denied" },
        alert_style: "banner",
        alerts: allowed,
        sound: true,
        badge: false,
        shows: allowed,
    })
}

#[cfg(windows)]
#[tauri::command]
async fn request_notifications(app: AppHandle) -> Option<WindowsNotifications> {
    notification_status(app).await
}

#[cfg(not(any(target_os = "macos", windows)))]
#[tauri::command]
async fn request_notifications() -> Option<()> {
    None
}

/// On Linux the system has no say the app can read: the desktop's
/// notification is all there is, and the shell shows no status row.
#[cfg(not(any(target_os = "macos", windows)))]
#[tauri::command]
async fn notification_status() -> Option<()> {
    None
}

/// System Settings, at the app's notification page.
#[cfg(target_os = "macos")]
#[tauri::command]
fn open_notification_settings(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(notify_mac::settings_url(), None::<&str>)
        .map_err(|error| error.to_string())
}

/// Windows' Settings, at the notifications page, where the app has its
/// switch.
#[cfg(windows)]
#[tauri::command]
fn open_notification_settings(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url("ms-settings:notifications", None::<&str>)
        .map_err(|error| error.to_string())
}

#[cfg(not(any(target_os = "macos", windows)))]
#[tauri::command]
fn open_notification_settings() -> Result<(), String> {
    Err("this system has no notification settings page for the app".into())
}

/// Where the bundled CLI is, whether `~/.local/bin/pinrail` links to it, and
/// what a new terminal would run. Asks the login shell, so it runs off the
/// main thread.
/// Sends the feedback dialog's form, as the bytes of a multipart body with
/// its content type in the `x-content-type` header, to the feedback service.
#[tauri::command]
async fn send_feedback(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("the feedback must be sent as bytes".into());
    };
    let content_type = request
        .headers()
        .get("x-content-type")
        .and_then(|value| value.to_str().ok())
        .ok_or("the feedback's content type is missing")?
        .to_string();
    let body = body.clone();
    tauri::async_runtime::spawn_blocking(move || {
        pinrail_core::feedback::send(&pinrail_core::feedback::endpoint(), &content_type, &body)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The error when neither `HOME` nor `USERPROFILE` names the home folder.
const NO_HOME: &str = "The home folder is not set. Set HOME, or USERPROFILE on Windows.";

fn home() -> Result<PathBuf, String> {
    pinrail_core::config::home_dir().ok_or_else(|| NO_HOME.to_string())
}

/// The installed plugins as the agents' skill names them: each usable one,
/// with its skill when the person allowed it to reach the agents. A linked
/// plugin's skill is read from its folder as it is now, so an edit reaches
/// the agents without a reinstall, and the others' from the bundle
/// installed.
fn installed_plugins(state: &Pinrail) -> Vec<agent_skills::InstalledPlugin> {
    let listing = state.plugins().listing(&serde_json::json!({}));
    let text = |v: &serde_json::Value| v.as_str().unwrap_or_default().to_string();
    listing["plugins"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["usable"] == true)
        .map(|p| {
            let install = &p["install"];
            let skill = if install["skill_allowed"] != true {
                None
            } else if install["link"] == true {
                let folder = PathBuf::from(text(&install["source"]));
                pinrail_core::skill::load(&folder)
                    .ok()
                    .flatten()
                    .map(|s| (folder.join(pinrail_core::skill::FOLDER), s.files))
            } else {
                p["skill"]["files"].as_array().map(|files| {
                    (
                        PathBuf::from(text(&p["path"])).join(pinrail_core::skill::FOLDER),
                        files.iter().map(text).collect(),
                    )
                })
            };
            agent_skills::InstalledPlugin {
                name: text(&p["name"]),
                title: text(&p["title"]),
                use_when: p["use_when"]
                    .as_str()
                    .or_else(|| p["description"].as_str())
                    .map(str::to_string),
                skill,
            }
        })
        .collect()
}

/// The `pinrail` skill as the app writes it now, with the plugins
/// installed now.
pub(crate) fn current_skill(state: &Pinrail) -> agent_skills::Skill {
    agent_skills::Skill::with(&installed_plugins(state))
}

/// The agents found on this computer, and whether each has the `pinrail`
/// skill.
#[tauri::command]
async fn agents_status(
    native: State<'_, Native>,
) -> Result<Vec<agent_skills::AgentStatus>, String> {
    let state = native.state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(agent_skills::status_with(
            &home()?,
            &current_skill(&state),
            &|id| state.settings().agent_args(id),
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The folder of an installed plugin's skill, to read before turning it
/// on: a linked plugin's in its folder, another's in its bundle.
fn skill_folder(state: &Pinrail, name: &str) -> Option<PathBuf> {
    let listing = state.plugins().listing(&serde_json::json!({}));
    let plugin = listing["plugins"]
        .as_array()?
        .iter()
        .find(|p| p["name"] == name && !p["skill"].is_null())?;
    let folder = if plugin["install"]["link"] == true {
        &plugin["install"]["source"]
    } else {
        &plugin["path"]
    };
    Some(PathBuf::from(folder.as_str()?).join(pinrail_core::skill::FOLDER))
}

/// Opens the folder of a plugin's skill in the system's file manager.
#[tauri::command]
fn open_plugin_skill(
    app: AppHandle,
    native: State<'_, Native>,
    name: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let folder = skill_folder(&native.state, &name)
        .ok_or_else(|| format!("the {name} plugin has no skill"))?;
    app.opener()
        .open_path(folder.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Opens the folder of the person's themes in the system's file manager.
#[tauri::command]
fn open_themes_folder(app: AppHandle, native: State<'_, Native>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let folder = native.state.config().themes_dir();
    app.opener()
        .open_path(folder.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Opens one of the person's themes in the system's editor for JSON.
#[tauri::command]
fn open_theme_file(app: AppHandle, native: State<'_, Native>, id: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if !pinrail_core::themes::valid_id(&id) {
        return Err(format!("{id} is not a theme's id"));
    }
    let file = native
        .state
        .config()
        .themes_dir()
        .join(format!("{id}.json"));
    app.opener()
        .open_path(file.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// The skill as the app writes it now, for an agent the app does not know.
#[tauri::command]
async fn agent_skill(native: State<'_, Native>) -> Result<String, String> {
    let state = native.state.clone();
    tauri::async_runtime::spawn_blocking(move || current_skill(&state).to_copy())
        .await
        .map_err(|e| e.to_string())
}

/// Connects an agent, or brings its connection up to date: the `pinrail`
/// skill and the hooks that report its status. Then reports as
/// `agents_status`.
#[tauri::command]
async fn connect_agent(
    native: State<'_, Native>,
    id: String,
) -> Result<Vec<agent_skills::AgentStatus>, String> {
    let state = native.state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let home = home()?;
        let skill = current_skill(&state);
        agent_skills::connect(&home, &id, &skill)?;
        Ok(agent_skills::status_with(&home, &skill, &|id| {
            state.settings().agent_args(id)
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Removes the app's `pinrail` skill and Pinrail's hooks from an agent,
/// then reports as `agents_status`.
#[tauri::command]
async fn disconnect_agent(
    native: State<'_, Native>,
    id: String,
) -> Result<Vec<agent_skills::AgentStatus>, String> {
    let state = native.state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let home = home()?;
        agent_skills::disconnect(&home, &id)?;
        Ok(agent_skills::status_with(
            &home,
            &current_skill(&state),
            &|id| state.settings().agent_args(id),
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The file the person's shell reads at start, and the line that puts
/// `~/.local/bin` on its PATH; none for a shell Pinrail does not know.
#[cfg(not(windows))]
fn shell_profile_of(home: &Path) -> Option<shell_profile::Profile> {
    shell_profile::profile(
        &cli_install::this_login_shell(),
        home,
        cfg!(target_os = "macos"),
        &|name| std::env::var(name).ok(),
    )
}

/// On Windows the PATH is in the registry, not in a file.
#[cfg(windows)]
fn shell_profile_of(_home: &Path) -> Option<shell_profile::Profile> {
    None
}

/// Where the CLI stands now: what is installed, what a new terminal runs,
/// and the file the PATH line can go in.
fn cli_status_now(home: &Path) -> cli_install::Status {
    let bundled = cli_install::bundled();
    let mode = bundled.as_deref().map_or(cli_install::Mode::Link, |b| {
        cli_install::mode(b, cli_install::in_appimage())
    });
    let shell = cli_install::ask_login_shell();
    let mut status = cli_install::with_warning(cli_install::status(
        mode,
        bundled.as_deref(),
        &cli_install::link_path(home),
        shell.as_ref(),
    ));
    if let Some(profile) = shell_profile_of(home) {
        status.profile = Some(profile.file);
        status.profile_line = Some(profile.line.to_string());
    }
    // the PATH is the user's registry value, which a PowerShell line sets
    #[cfg(windows)]
    if let Some(dir) = status.link.parent() {
        status.profile_line = Some(cli_install::powershell_path_line(dir));
    }
    status
}

#[tauri::command]
async fn cli_status() -> Result<cli_install::Status, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let home = pinrail_core::config::home_dir().ok_or(NO_HOME)?;
        Ok(cli_status_now(&home))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Puts the CLI's folder on the user's PATH, and records in the data folder
/// that Pinrail did when it was not there before, for the uninstaller, which
/// takes off the PATH only what Pinrail put on it.
#[cfg(windows)]
fn put_on_user_path(dir: &Path) -> Result<bool, String> {
    let added = cli_install::add_to_user_path(dir)?;
    if added && let Err(error) = cli_install::record_path_entry(&Config::from_env().data_dir, dir) {
        eprintln!("pinrail: cannot record the folder put on the PATH: {error}");
    }
    Ok(added)
}

/// Adds the line that puts `~/.local/bin` on the PATH to the file the
/// person's shell reads at start, then reports as `cli_status`.
#[tauri::command]
async fn add_cli_to_path() -> Result<cli_install::Status, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let home = pinrail_core::config::home_dir().ok_or(NO_HOME)?;
        #[cfg(windows)]
        {
            let link = cli_install::link_path(&home);
            if let Some(dir) = link.parent() {
                put_on_user_path(dir)?;
            }
        }
        #[cfg(not(windows))]
        {
            let profile = shell_profile_of(&home).ok_or(
                "Pinrail does not know where your shell keeps its PATH; add the line yourself",
            )?;
            shell_profile::add(&profile)?;
        }
        Ok(cli_status_now(&home))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Saves a file a review carries where the person chooses: the save dialog
/// from here, and the stored bytes copied straight to the path, so the
/// shell needs no file access of its own. None when the dialog is
/// cancelled; the path written otherwise.
#[tauri::command]
async fn save_attachment(
    app: AppHandle,
    native: State<'_, Native>,
    review: String,
    name: String,
) -> Result<Option<String>, String> {
    let state = native.state.clone();
    let carried = state
        .reviews()
        .get(&review)
        .map_err(|e| e.to_string())?
        .attachments
        .into_iter()
        .find(|a| a.name == name)
        .ok_or_else(|| format!("review {review} carries no attachment \"{name}\""))?;
    let from = state.attachments().path(&carried.sha256);
    save_as(app, from, name).await
}

/// Saves a copy of a file a note carries where the person chooses, as
/// [`save_attachment`] saves a review's.
#[tauri::command]
async fn save_note_attachment(
    app: AppHandle,
    native: State<'_, Native>,
    agent: String,
    session: String,
    status: i64,
    name: String,
) -> Result<Option<String>, String> {
    let state = native.state.clone();
    let carried = state
        .reviews()
        .statuses(&agent, &session)
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|s| s.id == status)
        .and_then(|s| s.attachments.into_iter().find(|a| a.name == name))
        .ok_or_else(|| format!("the note carries no attachment \"{name}\""))?;
    let from = state.attachments().path(&carried.sha256);
    save_as(app, from, name).await
}

/// Opens one of a work item's files, or a file of one of its comments, with
/// the system's default program for it. The program opens a copy, saved
/// under the file's own name in a folder for the item in the system's
/// temporary folder, the folder `pinrail items show` saves to.
#[tauri::command]
async fn open_item_file(
    app: AppHandle,
    native: State<'_, Native>,
    key: String,
    name: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let state = native.state.clone();
    let item = pinrail_core::items::ItemRef::parse(&key)?;
    let file = state
        .items()
        .file(&item, None, &name)
        .map_err(|e| e.to_string())?;
    let from = state.attachments().path(&file.sha256);
    let dir = item_files_dir(&key);
    let copy = tauri::async_runtime::spawn_blocking(move || {
        copy_to_open(&from, &dir, &name).map_err(|e| format!("copying {name}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    app.opener()
        .open_path(copy.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// The folder for the copies of an item's files, named by its key.
fn item_files_dir(key: &str) -> PathBuf {
    // a key is letters, digits and a hyphen
    let folder: String = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    std::env::temp_dir()
        .join("pinrail")
        .join("items")
        .join(folder)
}

/// Copies a stored file to `dir` under `name`, replacing an older copy, and
/// answers where the copy is.
fn copy_to_open(from: &Path, dir: &Path, name: &str) -> std::io::Result<PathBuf> {
    // a name is a file's name, never a path out of the folder
    if name.is_empty()
        || name.starts_with('.')
        || Path::new(name).file_name() != Some(name.as_ref())
    {
        return Err(std::io::Error::other(format!(
            "{name:?} is not a plain file name"
        )));
    }
    std::fs::create_dir_all(dir)?;
    let target = dir.join(name);
    // written beside it, then moved in place, so a program never reads half
    let part = dir.join(format!(".{name}.{}.part", std::process::id()));
    let copied = save_copy(from, &part).and_then(|()| std::fs::rename(&part, &target));
    if copied.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    copied.map(|()| target)
}

/// Asks where to save `name`, then saves a copy of the stored file there.
/// Answers where it went, or nothing when the person cancelled.
async fn save_as(app: AppHandle, from: PathBuf, name: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(to) = app
            .dialog()
            .file()
            .set_file_name(&name)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let to = to.into_path().map_err(|e| e.to_string())?;
        save_copy(&from, &to).map_err(|e| format!("saving {}: {e}", to.display()))?;
        Ok(Some(to.display().to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Copies a stored attachment to where the person chose. The store keeps
/// its files read-only; the copy is the person's own, a new file made as
/// any they save is, so their umask sets who else may read it.
fn save_copy(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut stored = std::fs::File::open(from)?;
    let mut saved = std::fs::File::create(to)?;
    std::io::copy(&mut stored, &mut saved)?;
    Ok(())
}

/// Links or copies the bundled CLI to `~/.local/bin/pinrail`, as the way the
/// app was installed calls for, then reports as `cli_status`.
#[tauri::command]
async fn install_cli() -> Result<cli_install::Status, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let home = pinrail_core::config::home_dir().ok_or(NO_HOME)?;
        let bundled = cli_install::bundled()
            .ok_or("this build of Pinrail carries no CLI; the packaged app does")?;
        let mode = cli_install::mode(&bundled, cli_install::in_appimage());
        let link = cli_install::link_path(&home);
        cli_install::install(mode, &bundled, &link)?;
        #[cfg(windows)]
        let warning = link.parent().and_then(|dir| put_on_user_path(dir).err());
        #[cfg(not(windows))]
        let warning = None;
        cli_install::remember_warning(warning);
        Ok(cli_status_now(&home))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens the third-party notices a release bundle carries, in the system's
/// text viewer. A development build has none, and says so.
#[tauri::command]
fn open_notices(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let file = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("THIRD_PARTY_NOTICES.txt");
    if !file.is_file() {
        return Err("the packaged app carries the notices; this development build does not".into());
    }
    app.opener()
        .open_path(file.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Where updating stands.
#[tauri::command]
fn update_status(updates: State<'_, Updates>) -> updater::Status {
    updates.status()
}

/// Looks for a new version now and downloads it; *Check for updates…*.
#[tauri::command]
async fn check_for_updates(app: AppHandle) -> updater::Status {
    updater::check(&app).await
}

/// Installs the downloaded version and starts it. Async, so the install
/// runs off the main thread, which would otherwise freeze the window.
#[tauri::command]
async fn restart_to_update(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || updater::restart(&app))
        .await
        .map_err(|error| error.to_string())?
}

// async so their file I/O runs off the main thread
#[tauri::command]
async fn autostart_enabled(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
async fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    let launch = app.autolaunch();
    if enabled {
        launch.enable()
    } else {
        launch.disable()
    }
    .map_err(|error| error.to_string())
}

/// Turns off macOS's press-and-hold accent menu for this app, so that a
/// held key repeats in a terminal; a `defaults write` the person makes for
/// the app still wins over it.
#[cfg(target_os = "macos")]
// Foundation is Objective-C, reached only through objc2's unsafe calls
#[allow(unsafe_code)]
fn repeat_held_keys() {
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSDictionary, NSNumber, NSString, NSUserDefaults};
    let key = NSString::from_str("ApplePressAndHoldEnabled");
    let off = NSNumber::new_bool(false);
    let value: &AnyObject = &off;
    let defaults = NSDictionary::from_slices(&[&*key], &[value]);
    unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&defaults) };
}

pub fn run() {
    #[cfg(target_os = "macos")]
    repeat_held_keys();
    let args: Vec<String> = std::env::args().collect();
    // the uninstaller's hook, before it removes the app
    #[cfg(windows)]
    if uninstall::asked(&args) {
        std::process::exit(uninstall::run());
    }
    match headless::parse(&args) {
        Ok(Some(options)) => std::process::exit(headless::run(options)),
        Ok(None) => {}
        Err(message) => {
            eprintln!("pinrail: {message}");
            std::process::exit(2);
        }
    }

    let config = Config::from_env();
    let server = ServerUrl {
        url: config.url(),
        token: config.person_token.clone(),
    };

    let app = tauri::Builder::default()
        // A second launch, with or without a URL, lands in the first one.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // a debug build opens the terminal benchmark's window on --bench
            #[cfg(debug_assertions)]
            if bench::open_from_args(app, args.iter().map(String::as_str)) {
                return;
            }
            open_urls(app, args.iter().map(String::as_str));
        }))
        .plugin(view_network::plugin())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        // the window's size and position come back on the next launch;
        // not its visibility, since closing hides it and it must reopen shown
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        - tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                // the terminal benchmark's window keeps nothing
                .with_denylist(&["bench"])
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(server)
        .manage(Updates::new())
        .manage(quit::Quitting::default())
        .setup(move |app| {
            let mut config = config;
            if config.sdk_dir.is_none() {
                config.sdk_dir = std::env::current_exe().ok().and_then(|exe| sdk_dir(&exe));
            }
            // What the app cannot do without, the port first: a server
            // already running on it keeps its data directory to itself.
            // Either failing is said in a dialog before the app quits.
            let listener = match api::bind(&config) {
                Ok(listener) => listener,
                Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
                    let running = pinrail_core::server_info::read(&config);
                    cannot_start(app, startup::port_in_use(config.port, running.as_ref()));
                    return Ok(());
                }
                Err(error) => {
                    cannot_start(app, format!("Pinrail cannot start its server: {error}."));
                    return Ok(());
                }
            };
            let data_dir = config.data_dir.clone();
            pinrail_core::log::init(&config.log_path());
            let state: Arc<Pinrail> = match Pinrail::open(config) {
                Ok(state) => Arc::new(state),
                Err(pinrail_core::Error::InUse(_)) => {
                    let holder = pinrail_core::app::locked_by(&data_dir);
                    cannot_start(app, startup::data_dir_in_use(&data_dir, holder));
                    return Ok(());
                }
                Err(error) => {
                    cannot_start(app, startup::data_dir(&data_dir, &error.to_string()));
                    return Ok(());
                }
            };
            let handle = app.handle().clone();
            let server = state.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = api::serve(server, listener, std::future::pending()).await {
                    eprintln!("pinrail: the server stopped: {error}");
                    handle.exit(1);
                }
            });
            app.manage(Native::new(state.clone()));
            // the paths of the files dropped on the window, which the page
            // cannot read on Windows
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                let listened = window.with_webview(|webview| {
                    if let Err(error) = clipboard_windows::listen_in(&webview) {
                        eprintln!("pinrail: dropped files cannot be read: {error}");
                    }
                });
                if let Err(error) = listened {
                    eprintln!("pinrail: dropped files cannot be read: {error}");
                }
            }
            #[cfg(target_os = "macos")]
            if notify_mac::available() {
                notify_mac::setup(app.handle());
            }
            // the menu and the tray are conveniences: without them the app
            // still does its work, so a failure is logged, not fatal
            if let Err(error) = app_menu(app.handle())
                .and_then(|menu| quit::replace_quit_item(app.handle(), &menu).map(|()| menu))
                .and_then(|menu| app.set_menu(menu))
            {
                eprintln!("pinrail: the menu could not be set up: {error}");
            }
            // Windows draws the menu as a bar under the title bar, above
            // the app's own bar, so it is hidden there. Its accelerators
            // never reach it while the web view has the keyboard, which
            // is nearly always: on Windows the shell's own key handler
            // runs the commands (ui/src/lib/commands.ts), and the web
            // view copies and pastes by itself.
            #[cfg(windows)]
            if let Err(error) = app.hide_menu() {
                eprintln!("pinrail: the menu bar could not be hidden: {error}");
            }
            if let Err(error) = native::build_tray(app.handle()) {
                eprintln!("pinrail: the menu bar icon could not be set up: {error}");
            }
            native::apply_menu_bar_icon(app.handle(), &state);
            native::apply_shortcut(app.handle(), &state);
            native::watch_pause_end(app.handle(), state.clone());
            native::watch(app.handle().clone());
            let settings = state.clone();
            updater::start(app.handle(), move || {
                settings
                    .settings()
                    .value("/updates/check")
                    .as_bool()
                    .unwrap_or(true)
            });

            // the agents on servers take the skill from the core
            pinrail_core::runtime::share_skill(&state, current_skill(&state).to_json());

            // the connected agents follow the app, unless the person turned
            // it off
            if state
                .settings()
                .value("/agents/auto_update")
                .as_bool()
                .unwrap_or(true)
            {
                let skills = state.clone();
                std::thread::spawn(move || {
                    if let Ok(home) = home() {
                        for name in agent_skills::update_outdated(&home, &current_skill(&skills)) {
                            eprintln!("pinrail: updated the connection of {name}");
                        }
                    }
                });
            }

            // an update replaces the app, not a copy of the CLI that Install
            // the CLI made from it (the AppImage's way): bring it up to date
            if let Some(bundled) = cli_install::bundled()
                && cli_install::mode(&bundled, cli_install::in_appimage())
                    == cli_install::Mode::Copy
            {
                std::thread::spawn(move || {
                    let Some(home) = pinrail_core::config::home_dir() else {
                        return;
                    };
                    let link = cli_install::link_path(&home);
                    match cli_install::refresh(&bundled, &link) {
                        Ok(true) => eprintln!("pinrail: updated the CLI at {}", link.display()),
                        Ok(false) => {}
                        Err(error) => eprintln!("pinrail: the CLI was not updated: {error}"),
                    }
                });
            }

            // pinrail:// links; a packaged app registers the scheme through
            // its bundle or package, a development build or an AppImage
            // here. Links not working is no reason not to start.
            #[cfg(any(windows, target_os = "linux"))]
            if (cfg!(debug_assertions) || std::env::var_os("APPIMAGE").is_some())
                && let Err(error) = app.deep_link().register_all()
            {
                eprintln!("pinrail: pinrail:// links could not be registered: {error}");
            }
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                open_urls(&handle, event.urls().iter().map(|url| url.as_str()));
            });
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                open_urls(app.handle(), urls.iter().map(|url| url.as_str()));
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            // the app menu's Quit and the tray menu's
            if id == "quit" {
                app.exit(0);
                return;
            }
            if let Some(url) = help_link(id) {
                use tauri_plugin_opener::OpenerExt;
                if let Err(error) = app.opener().open_url(url, None::<&str>) {
                    eprintln!("pinrail: could not open {url}: {error}");
                }
                return;
            }
            if matches!(
                id,
                "search"
                    | "go-session"
                    | "settings"
                    | "add-item"
                    | "start-agent"
                    | "go-inbox"
                    | "go-sessions"
                    | "go-items"
                    | "go-projects"
                    | "go-history"
                    | "go-plugins"
                    | "toggle-sidebar"
                    | "toggle-theme"
                    | "toggle-terminals"
                    | "new-terminal"
                    | "close-terminal"
                    | "maximize-view"
                    | "back"
                    | "forward"
                    | "feedback"
                    | "whats-new"
            ) {
                let _ = app.emit(COMMAND_EVENT, id.to_string());
            }
        })
        .on_window_event(|window, event| {
            // the tray icon follows the taskbar's colour on Windows
            #[cfg(windows)]
            if let WindowEvent::ThemeChanged(_) = event {
                native::refresh_tray(window.app_handle());
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                // the close button hides the window, unless settings say quit
                let quit = window
                    .app_handle()
                    .try_state::<Native>()
                    .is_some_and(|n| n.state.settings().value("/close_window") == "quit");
                if quit {
                    // the window stays until the app exits, as the quit
                    // dialog may keep it open to ask about the agents
                    api.prevent_close();
                    window.app_handle().exit(0);
                } else {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            server_url,
            open_plugin_skill,
            open_themes_folder,
            open_theme_file,
            send_feedback,
            take_pending_route,
            shortcut_state,
            notification_status,
            request_notifications,
            open_notification_settings,
            autostart_enabled,
            set_autostart,
            cli_status,
            install_cli,
            add_cli_to_path,
            agents_status,
            agent_skill,
            connect_agent,
            disconnect_agent,
            open_notices,
            save_attachment,
            save_note_attachment,
            open_item_file,
            update_status,
            check_for_updates,
            restart_to_update,
            window_buttons,
            close_window,
            clipboard_files,
            dragged_files,
            quit::quit
        ])
        .build(tauri::generate_context!())
        .expect("pinrail could not start its window");

    app.run(|app, event| {
        if let tauri::RunEvent::ExitRequested { code, api, .. } = &event {
            quit::on_exit_requested(app, *code, api);
        }
        if let tauri::RunEvent::Exit = event {
            quit::on_exit(app);
            // the server goes with the app: server.json must not advertise
            // it once it has. Shutting the server down gracefully would wait
            // on every open long poll, so the file is removed directly.
            if let Some(native) = app.try_state::<Native>() {
                pinrail_core::server_info::remove(native.state.config());
                pinrail_core::person_token::remove(native.state.config());
            }
            // A downloaded update is installed on the way out, so quitting
            // updates as well as restarting does, but for a package that
            // asks for a password.
            if let Err(error) = updater::install_on_quit(app) {
                eprintln!("pinrail: the update could not be installed: {error}");
            }
        }
        // The Dock icon brings the hidden window back.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            native::open(app, "");
        }
    });
}

/// The pages of the website the Help menu opens in the browser, by the
/// menu item's id.
fn help_link(id: &str) -> Option<&'static str> {
    match id {
        "help-docs" => Some("https://pinrail.dev/docs/"),
        "help-changelog" => Some("https://pinrail.dev/docs/changelog/"),
        "help-blog" => Some("https://pinrail.dev/blog/"),
        _ => None,
    }
}

/// The standard menus plus a Navigate menu, whose accelerators reach the
/// shell even while a plugin view has focus, and in the Help menu What's
/// New, Send Feedback, and links to the documentation, the changelog and
/// the blog.
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    let navigate = Submenu::with_items(
        app,
        "Navigate",
        true,
        &[
            &MenuItem::with_id(app, "search", "Search…", true, Some("CmdOrCtrl+K"))?,
            &MenuItem::with_id(
                app,
                "go-session",
                "Go to Session…",
                true,
                Some("CmdOrCtrl+P"),
            )?,
            &MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?,
            &MenuItem::with_id(app, "start-agent", "New Session", true, Some("CmdOrCtrl+N"))?,
            &MenuItem::with_id(
                app,
                "add-item",
                "Add Work Item…",
                true,
                Some("CmdOrCtrl+Shift+C"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "go-inbox", "Inbox", true, Some("CmdOrCtrl+I"))?,
            &MenuItem::with_id(app, "go-items", "Work Items", true, Some("CmdOrCtrl+2"))?,
            &MenuItem::with_id(app, "go-sessions", "Sessions", true, Some("CmdOrCtrl+3"))?,
            &MenuItem::with_id(
                app,
                "go-projects",
                "Manage Projects…",
                true,
                Some("CmdOrCtrl+4"),
            )?,
            &MenuItem::with_id(
                app,
                "go-history",
                "History",
                true,
                Some("CmdOrCtrl+Shift+H"),
            )?,
            &MenuItem::with_id(
                app,
                "go-plugins",
                "Plugins",
                true,
                Some("CmdOrCtrl+Shift+P"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                "maximize-view",
                "Maximize View",
                true,
                Some("CmdOrCtrl+Shift+M"),
            )?,
            &MenuItem::with_id(
                app,
                "toggle-sidebar",
                "Toggle Sidebar",
                true,
                Some("CmdOrCtrl+B"),
            )?,
            &MenuItem::with_id(
                app,
                "toggle-terminals",
                "Toggle Terminals",
                true,
                Some("CmdOrCtrl+J"),
            )?,
            // Ctrl+T is a key of the programs in a terminal
            &MenuItem::with_id(
                app,
                "new-terminal",
                "New Terminal",
                true,
                Some(if cfg!(target_os = "macos") {
                    "Cmd+T"
                } else {
                    "Ctrl+Shift+N"
                }),
            )?,
            &MenuItem::with_id(
                app,
                "toggle-theme",
                "Toggle Theme",
                true,
                Some("CmdOrCtrl+Shift+L"),
            )?,
            &MenuItem::with_id(app, "back", "Back", true, Some("CmdOrCtrl+["))?,
            &MenuItem::with_id(app, "forward", "Forward", true, Some("CmdOrCtrl+]"))?,
        ],
    )?;
    // before the Window menu, where macOS expects app-specific menus
    let at = menu
        .items()?
        .iter()
        .position(|item| item.as_submenu().and_then(|s| s.text().ok()).as_deref() == Some("Window"))
        .unwrap_or(0);
    menu.insert(&navigate, at)?;
    #[cfg(target_os = "macos")]
    replace_close_items(app, &menu)?;
    if let Some(help) = menu
        .get(tauri::menu::HELP_SUBMENU_ID)
        .and_then(|item| item.as_submenu().cloned())
    {
        // prepended, so in the reverse of the order they show in
        help.prepend(&MenuItem::with_id(
            app,
            "help-blog",
            "Pinrail Blog",
            true,
            None::<&str>,
        )?)?;
        help.prepend(&MenuItem::with_id(
            app,
            "help-changelog",
            "Pinrail Changelog",
            true,
            None::<&str>,
        )?)?;
        help.prepend(&MenuItem::with_id(
            app,
            "help-docs",
            "Pinrail Documentation",
            true,
            None::<&str>,
        )?)?;
        help.prepend(&PredefinedMenuItem::separator(app)?)?;
        help.prepend(&MenuItem::with_id(
            app,
            "feedback",
            "Send Feedback…",
            true,
            None::<&str>,
        )?)?;
        help.prepend(&MenuItem::with_id(
            app,
            "whats-new",
            "What's New in Pinrail",
            true,
            None::<&str>,
        )?)?;
    }
    Ok(menu)
}

/// Puts an item of the app's own in the place of the system's Close Window
/// in the File menu, and removes the second one from the Window menu. The
/// system's closes the window whatever has the keyboard; the app's lets the
/// page close a terminal first, and asks for `close_window` otherwise.
#[cfg(target_os = "macos")]
fn replace_close_items(app: &AppHandle, menu: &Menu<tauri::Wry>) -> tauri::Result<()> {
    let mut replaced = false;
    for item in menu.items()? {
        let Some(submenu) = item.as_submenu() else {
            continue;
        };
        for (at, entry) in submenu.items()?.iter().enumerate() {
            let Some(predefined) = entry.as_predefined_menuitem() else {
                continue;
            };
            if predefined.text()? != "Close Window" {
                continue;
            }
            submenu.remove(entry)?;
            if !replaced {
                let close =
                    MenuItem::with_id(app, "close-terminal", "Close", true, Some("CmdOrCtrl+W"))?;
                submenu.insert(&close, at)?;
                replaced = true;
            }
            break;
        }
    }
    Ok(())
}

/// Closes the window as its close button does: hides it, or quits, as the
/// settings say.
#[tauri::command]
fn close_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.close().map_err(|error| error.to_string())
}

/// Hides the window, tells the person why the app cannot start, and quits
/// once they have read it. Opened from the Dock or a launcher, stderr is
/// never seen.
fn cannot_start(app: &tauri::App, message: String) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    eprintln!("pinrail: {message}");
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    let handle = app.handle().clone();
    app.dialog()
        .message(message)
        .title("Pinrail cannot start")
        .kind(MessageDialogKind::Error)
        .show(move |_| handle.exit(1));
}

/// Opens the first URL that leads somewhere in the shell; with none, just
/// brings the window forward.
fn open_urls<'a>(app: &AppHandle, urls: impl Iterator<Item = &'a str>) {
    let route = urls.filter_map(native::route_for_url).next();
    native::open(app, route.as_deref().unwrap_or(""));
}

/// The SDK bundled with the app, found from the executable where Tauri
/// puts resources, or, in a development build, the one the UI build
/// produced next to the sources. The windowed app and `--headless` both
/// use it. Without one, plugin views cannot load, and the log says so.
pub(crate) fn sdk_dir(exe: &Path) -> Option<PathBuf> {
    // tauri.conf.json's productName: the Linux packages' resource folder
    const PRODUCT: &str = "Pinrail";
    let dir = exe.parent()?;
    let mut resources = Vec::new();
    if cfg!(target_os = "macos") {
        resources.push(dir.join("../Resources"));
    } else if cfg!(windows) {
        // the NSIS installer puts resources beside the executable
        resources.push(dir.to_path_buf());
    } else {
        resources.push(dir.join("../lib").join(PRODUCT));
        if let Some(appdir) = std::env::var_os("APPDIR") {
            resources.push(PathBuf::from(appdir).join("usr/lib").join(PRODUCT));
        }
        resources.push(PathBuf::from("/usr/lib").join(PRODUCT));
    }
    // a release looks only in its own bundle, so a packaging error shows
    let sources =
        cfg!(debug_assertions).then(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../sdk/v1"));
    let found = resources
        .into_iter()
        .map(|r| r.join("sdk/v1"))
        .chain(sources)
        .find(|dir| dir.join("pinrail-plugin.js").is_file());
    if found.is_none() {
        eprintln!(
            "pinrail: the plugin SDK is not in the app's bundle, so plugin views cannot load"
        );
    }
    found
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "macos")]
    #[test]
    fn held_keys_repeat_instead_of_opening_the_accent_menu() {
        use objc2_foundation::{NSString, NSUserDefaults};
        let defaults = NSUserDefaults::standardUserDefaults();
        let key = NSString::from_str("ApplePressAndHoldEnabled");
        super::repeat_held_keys();
        assert!(defaults.objectForKey(&key).is_some());
        assert!(!defaults.boolForKey(&key));
    }

    #[test]
    fn the_help_menu_links_to_the_docs_the_changelog_and_the_blog() {
        assert_eq!(
            super::help_link("help-docs"),
            Some("https://pinrail.dev/docs/")
        );
        assert_eq!(
            super::help_link("help-changelog"),
            Some("https://pinrail.dev/docs/changelog/")
        );
        assert_eq!(
            super::help_link("help-blog"),
            Some("https://pinrail.dev/blog/")
        );
        assert_eq!(super::help_link("feedback"), None);
    }

    #[test]
    fn an_item_file_is_copied_under_its_name_for_opening() {
        let tmp = tempfile::tempdir().unwrap();
        let stored = tmp.path().join("blob");
        std::fs::write(&stored, "echo one").unwrap();
        let dir = tmp.path().join("items").join("PIN-7");
        let copy = super::copy_to_open(&stored, &dir, "run.sh").unwrap();
        assert_eq!(copy, dir.join("run.sh"));
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "echo one");
        // a later copy replaces it
        std::fs::write(&stored, "echo two").unwrap();
        super::copy_to_open(&stored, &dir, "run.sh").unwrap();
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "echo two");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    }

    #[test]
    fn an_item_file_name_cannot_leave_its_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let stored = tmp.path().join("blob");
        std::fs::write(&stored, "x").unwrap();
        let dir = tmp.path().join("items");
        for name in ["../out", ".hidden", "", "a/b"] {
            assert!(super::copy_to_open(&stored, &dir, name).is_err(), "{name}");
        }
        assert!(!tmp.path().join("out").exists());
    }

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    /// A plugin folder with a skill, named `name`.
    fn plugin_with_skill(root: &std::path::Path, name: &str) -> std::path::PathBuf {
        let dir = root.join(name);
        for (path, text) in [
            (
                "manifest.json",
                format!(
                    r#"{{"name":"{name}","version":"1.0.0","title":"Mapper","use_when":"A change to map."}}"#
                ),
            ),
            ("view/index.html", "<html></html>".to_string()),
            ("schemas/payload.schema.json", "{}".to_string()),
            ("schemas/decision.schema.json", "{}".to_string()),
            (
                "skill/SKILL.md",
                "---\ndescription: Map a change\n---\n".to_string(),
            ),
        ] {
            let path = dir.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        dir
    }

    #[test]
    fn an_official_plugins_skill_reaches_the_agents_once_turned_on() {
        let root = tempfile::tempdir().unwrap();
        let catalog = root.path().join("catalog");
        plugin_with_skill(&catalog, "mapper");
        let mut config = pinrail_core::Config::new(root.path().join("data"), 0);
        config.catalog_dir = Some(catalog);
        let app = pinrail_core::Pinrail::open(config).unwrap();
        tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(app.plugins().install_offered("forgeplane/mapper"))
            .unwrap();

        let plugins = super::installed_plugins(&app);
        let mapper = plugins.iter().find(|p| p.name == "mapper").unwrap();
        assert!(mapper.skill.is_none(), "off until the person turns it on");
        app.plugins().allow_skill("mapper", true).unwrap();
        let plugins = super::installed_plugins(&app);
        let mapper = plugins.iter().find(|p| p.name == "mapper").unwrap();
        let (folder, files) = mapper.skill.clone().expect("the official plugin's skill");
        assert_eq!(files, ["SKILL.md"]);
        assert!(folder.join("SKILL.md").is_file(), "{}", folder.display());
    }

    #[test]
    fn a_linked_or_copied_plugins_skill_reaches_the_agents_once_turned_on() {
        let root = tempfile::tempdir().unwrap();
        let app =
            pinrail_core::Pinrail::open(pinrail_core::Config::new(root.path().join("data"), 0))
                .unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let install = |name: &str, link: bool| {
            let folder = plugin_with_skill(root.path(), name);
            runtime
                .block_on(app.plugins().install(
                    folder.to_str().unwrap(),
                    pinrail_core::plugins::InstallOptions { link },
                ))
                .unwrap();
        };
        install("linked", true);
        install("copied", false);

        // no plugin's skill reaches the agents until the person turns it on
        let plugins = super::installed_plugins(&app);
        assert!(plugins.iter().all(|p| p.skill.is_none()));
        app.plugins().allow_skill("linked", true).unwrap();
        let plugins = super::installed_plugins(&app);
        let linked = plugins.iter().find(|p| p.name == "linked").unwrap();
        let (folder, files) = linked.skill.clone().unwrap();
        assert_eq!(folder, root.path().join("linked/skill"));
        assert_eq!(files, ["SKILL.md"]);
        assert_eq!(linked.use_when.as_deref(), Some("A change to map."));
        let copied = plugins.iter().find(|p| p.name == "copied").unwrap();
        assert!(
            copied.skill.is_none(),
            "a copied plugin's skill waits to be allowed"
        );
        app.plugins().allow_skill("copied", true).unwrap();
        let plugins = super::installed_plugins(&app);
        let copied = plugins.iter().find(|p| p.name == "copied").unwrap();
        let (folder, _) = copied.skill.clone().expect("allowed, from its bundle");
        assert!(
            !folder.starts_with(root.path().join("copied")),
            "{}",
            folder.display()
        );
        assert!(folder.join("SKILL.md").is_file());

        // the folder to read before turning a skill on: a linked plugin's in
        // its folder, a copied one's in its bundle
        assert_eq!(
            super::skill_folder(&app, "linked"),
            Some(root.path().join("linked/skill"))
        );
        let copied = super::skill_folder(&app, "copied").unwrap();
        assert!(
            copied.join("SKILL.md").is_file() && !copied.starts_with(root.path().join("copied"))
        );
        assert_eq!(super::skill_folder(&app, "nope"), None);

        // an edit in the linked folder is read as it is now
        std::fs::write(root.path().join("linked/skill/notes.md"), "# Notes").unwrap();
        let plugins = super::installed_plugins(&app);
        let linked = plugins.iter().find(|p| p.name == "linked").unwrap();
        assert_eq!(linked.skill.as_ref().unwrap().1, ["SKILL.md", "notes.md"]);
    }

    #[test]
    fn a_saved_attachment_is_a_new_file_of_the_persons() {
        let dir = tempfile::tempdir().unwrap();
        let (stored, saved) = (dir.path().join("blob"), dir.path().join("pivot.glb"));
        std::fs::write(&stored, b"glTF").unwrap();
        // as the store keeps its files
        let mut read_only = std::fs::metadata(&stored).unwrap().permissions();
        read_only.set_readonly(true);
        std::fs::set_permissions(&stored, read_only).unwrap();

        super::save_copy(&stored, &saved).unwrap();
        assert_eq!(std::fs::read(&saved).unwrap(), b"glTF");
        assert!(
            !std::fs::metadata(&saved).unwrap().permissions().readonly(),
            "the person cannot write it"
        );
        // not the store's read-only mode: the one any file they make gets,
        // which their umask decides
        #[cfg(unix)]
        {
            let mode = |path: &std::path::Path| {
                std::fs::metadata(path).unwrap().permissions().mode() & 0o777
            };
            let fresh = dir.path().join("fresh");
            std::fs::File::create(&fresh).unwrap();
            assert_eq!(mode(&saved), mode(&fresh));
        }
    }
}
