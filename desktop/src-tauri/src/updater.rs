//! Updates from the project's releases. The app looks at start and every few
//! hours, while `updates.check` is on, and downloads a newer version in the
//! background; the download is checked against the key in the app's config
//! and installed when the person restarts Pinrail, or when it quits. A
//! restart never happens on its own: an agent waiting on a review retries
//! until the server is back, but the person chooses when.
//!
//! A `.deb` or `.rpm` install updates itself too, with the system's
//! password prompt, which only a restart the person asks for brings up:
//! quitting leaves it for the next time. A build that does not know how it
//! was installed, or a package on a machine with no program to ask for the
//! password, only says a version is out and where to get it. A
//! development build never looks.

use std::sync::Mutex;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The shell listens for this; the payload is the `Status`.
const EVENT: &str = "pinrail:update";

/// Where a version the app cannot install by itself is downloaded.
const RELEASES: &str = "https://github.com/forgeplane/pinrail/releases/latest";

/// How long after start the first look waits, so it stays out of the way.
const FIRST_LOOK: Duration = Duration::from_secs(20);
/// How often the app looks again while it runs.
const EVERY: chrono::TimeDelta = chrono::TimeDelta::hours(6);
/// How often it asks itself whether it is time: a sleeping laptop stops a
/// timer, so the interval is measured on the wall clock instead.
const TICK: Duration = Duration::from_secs(15 * 60);

/// Where updating stands, as the shell shows it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Status {
    /// a development build, which never updates
    Unavailable,
    /// not looked yet
    Idle,
    Checking,
    UpToDate {
        checked_at: DateTime<Utc>,
    },
    Downloading {
        version: String,
        percent: Option<u8>,
    },
    /// downloaded and checked; installed at the next restart
    Ready {
        version: String,
        notes: Option<String>,
    },
    /// out, but for the package manager to install
    Available {
        version: String,
        url: String,
    },
    Failed {
        message: String,
        checked_at: DateTime<Utc>,
    },
}

pub struct Updates {
    status: Mutex<Status>,
    /// the downloaded update, waiting for a restart
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    /// one look at a time
    busy: tokio::sync::Mutex<()>,
    last_look: Mutex<Option<DateTime<Utc>>>,
}

impl Updates {
    pub fn new() -> Self {
        let status = if cfg!(debug_assertions) {
            dev_status().unwrap_or(Status::Unavailable)
        } else {
            Status::Idle
        };
        Self {
            status: Mutex::new(status),
            ready: Mutex::new(None),
            busy: tokio::sync::Mutex::new(()),
            last_look: Mutex::new(None),
        }
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    fn set(&self, app: &AppHandle, status: Status) {
        *self.status.lock().unwrap() = status.clone();
        let offers = matches!(status, Status::Ready { .. } | Status::Available { .. });
        let _ = app.emit(EVENT, status);
        // the tray's menu offers the restart, or the download
        if offers {
            crate::native::refresh_tray(app);
        }
    }
}

/// A development build shows a found update when told to, so the notice,
/// the tray's item and About can be seen without a release:
/// `PINRAIL_DEV_UPDATE=0.2.0` for one ready to install, `available:0.2.0`
/// for one a package manager installs. Restarting then says nothing is
/// downloaded.
fn dev_status() -> Option<Status> {
    let wanted = std::env::var("PINRAIL_DEV_UPDATE").ok()?;
    Some(match wanted.strip_prefix("available:") {
        Some(version) => Status::Available {
            version: version.into(),
            url: RELEASES.into(),
        },
        None => Status::Ready {
            version: wanted,
            notes: None,
        },
    })
}

/// Looks now and downloads what it finds; what `check_for_updates` runs,
/// and the timer too. A downloaded update stands until the restart.
pub async fn check(app: &AppHandle) -> Status {
    let updates = app.state::<Updates>();
    if cfg!(debug_assertions) {
        return Status::Unavailable;
    }
    let _one = updates.busy.lock().await;
    *updates.last_look.lock().unwrap() = Some(Utc::now());
    if matches!(updates.status(), Status::Ready { .. }) {
        return updates.status();
    }
    updates.set(app, Status::Checking);
    let status = match look(app, &updates).await {
        Ok(status) => status,
        Err(message) => Status::Failed {
            message,
            checked_at: Utc::now(),
        },
    };
    updates.set(app, status.clone());
    status
}

async fn look(app: &AppHandle, updates: &Updates) -> Result<Status, String> {
    let found = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let Some(update) = found else {
        return Ok(Status::UpToDate {
            checked_at: Utc::now(),
        });
    };
    if Installs::here() == Installs::ByHand {
        return Ok(Status::Available {
            version: update.version.clone(),
            url: RELEASES.into(),
        });
    }
    let version = update.version.clone();
    updates.set(
        app,
        Status::Downloading {
            version: version.clone(),
            percent: Some(0),
        },
    );
    let mut received = 0usize;
    let mut shown = 0u8;
    let bytes = update
        .download(
            |chunk, total| {
                received += chunk;
                let percent = total
                    .filter(|t| *t > 0)
                    .map(|t| (received as u64 * 100 / t).min(100) as u8);
                // a step of five is plenty for a progress line
                if let Some(p) = percent.filter(|p| *p >= shown + 5) {
                    shown = p;
                    updates.set(
                        app,
                        Status::Downloading {
                            version: version.clone(),
                            percent: Some(p),
                        },
                    );
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    let notes = update.body.clone().filter(|n| !n.trim().is_empty());
    *updates.ready.lock().unwrap() = Some((update, bytes));
    Ok(Status::Ready { version, notes })
}

/// How this copy installs an update.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Installs {
    /// it replaces itself: the macOS and Windows apps and the AppImage
    Itself,
    /// a `.deb` or `.rpm`, through the package tool, with the system's
    /// password prompt
    WithPassword,
    /// a Linux build that does not know its package, or a package on a
    /// machine with nothing to ask for the password: the person downloads
    /// the new version
    ByHand,
}

/// The programs the updater asks for the password with, in its order;
/// without one, it runs `sudo` with no terminal to ask in.
const PROMPTS: [&str; 3] = ["pkexec", "zenity", "kdialog"];

/// Whether one of `PROMPTS` is a program on `path`.
fn prompt_on(path: &std::ffi::OsStr) -> bool {
    std::env::split_paths(path).any(|dir| {
        PROMPTS.iter().any(|name| {
            let file = dir.join(name);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                file.metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            }
            #[cfg(not(unix))]
            file.is_file()
        })
    })
}

impl Installs {
    fn here() -> Self {
        Self::of(
            cfg!(target_os = "linux"),
            tauri::utils::platform::bundle_type(),
            std::env::var_os("PATH").is_some_and(|path| prompt_on(&path)),
        )
    }

    fn of(linux: bool, bundle: Option<tauri::utils::config::BundleType>, prompt: bool) -> Self {
        use tauri::utils::config::BundleType;
        if !linux {
            return Self::Itself;
        }
        match bundle {
            Some(BundleType::AppImage) => Self::Itself,
            Some(BundleType::Deb | BundleType::Rpm) if prompt => Self::WithPassword,
            _ => Self::ByHand,
        }
    }
}

/// Installs the downloaded update, if there is one; true when it did. The
/// new version runs from the next start.
fn install(app: &AppHandle) -> Result<bool, String> {
    install_ready(&app.state::<Updates>().ready, |(update, bytes)| {
        update.install(bytes).map_err(|e| e.to_string())
    })
}

/// Installs the downloaded update as the app quits, unless installing it
/// asks for a password: a prompt the person did not ask for is not shown
/// on the way out, and the update is downloaded again at the next start.
pub fn install_on_quit(app: &AppHandle) -> Result<bool, String> {
    if Installs::here() == Installs::WithPassword {
        return Ok(false);
    }
    install(app)
}

/// Installs what `ready` holds with `install`, and lets it go only once
/// it is installed: an install that fails, such as from a read-only
/// volume, can be tried again.
fn install_ready<U>(
    ready: &Mutex<Option<U>>,
    install: impl FnOnce(&U) -> Result<(), String>,
) -> Result<bool, String> {
    let mut ready = ready.lock().unwrap();
    let Some(update) = ready.as_ref() else {
        return Ok(false);
    };
    install(update)?;
    ready.take();
    Ok(true)
}

/// Installs the downloaded update and starts the new version; from the
/// window's *Restart to update* and the tray's.
pub fn restart(app: &AppHandle) -> Result<(), String> {
    if !install(app)? {
        return Err("no update is downloaded".into());
    }
    app.restart()
}

/// Looks shortly after start, then every few hours, while `updates.check`
/// is on. A development build does not.
pub fn start(app: &AppHandle, enabled: impl Fn() -> bool + Send + 'static) {
    if cfg!(debug_assertions) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_LOOK).await;
        loop {
            let due = app
                .state::<Updates>()
                .last_look
                .lock()
                .unwrap()
                .is_none_or(|at| Utc::now() - at >= EVERY);
            if due && enabled() {
                check(&app).await;
            }
            tokio::time::sleep(TICK).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_install_keeps_the_update_for_another_attempt() {
        let ready = Mutex::new(Some("1.2.0"));
        let failed = install_ready(&ready, |_| Err("read-only volume".to_string()));
        assert_eq!(failed, Err("read-only volume".to_string()));
        assert_eq!(*ready.lock().unwrap(), Some("1.2.0"));

        assert_eq!(install_ready(&ready, |_| Ok(())), Ok(true));
        assert_eq!(*ready.lock().unwrap(), None);
        // nothing left to install
        assert_eq!(install_ready(&ready, |_| Ok(())), Ok(false));
    }

    #[test]
    fn a_linux_package_updates_itself_and_asks_for_a_password_only_on_restart() {
        use tauri::utils::config::BundleType;
        let how = |linux, bundle| Installs::of(linux, bundle, true);
        // the AppImage replaces itself, also when the app quits
        assert_eq!(how(true, Some(BundleType::AppImage)), Installs::Itself);
        // a package installs with the system's password prompt, which only
        // a restart the person asked for brings up
        assert_eq!(how(true, Some(BundleType::Deb)), Installs::WithPassword);
        assert_eq!(how(true, Some(BundleType::Rpm)), Installs::WithPassword);
        // a build that does not know its package sends the person to the
        // releases page
        assert_eq!(how(true, None), Installs::ByHand);
        assert_eq!(how(false, Some(BundleType::Nsis)), Installs::Itself);
        assert_eq!(how(false, Some(BundleType::App)), Installs::Itself);
    }

    #[test]
    fn a_linux_package_with_no_password_prompt_is_installed_by_hand() {
        use tauri::utils::config::BundleType;
        // without pkexec, zenity or kdialog, nothing can ask for the
        // password, and sudo has no terminal to ask in
        let how = |bundle| Installs::of(true, Some(bundle), false);
        assert_eq!(how(BundleType::Deb), Installs::ByHand);
        assert_eq!(how(BundleType::Rpm), Installs::ByHand);
        // the AppImage needs no password
        assert_eq!(how(BundleType::AppImage), Installs::Itself);
    }

    #[test]
    fn a_password_prompt_is_found_on_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let path = std::env::join_paths([dir.path()]).unwrap();
        assert!(!prompt_on(&path));
        let zenity = dir.path().join("zenity");
        std::fs::write(&zenity, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // a file that cannot run does not count
            assert!(!prompt_on(&path));
            std::fs::set_permissions(&zenity, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert!(prompt_on(&path));
    }
}
