//! Finding and starting the server.
//!
//! The running server writes `<data dir>/server.json`; that file, after
//! `PINRAIL_URL` and `--url`, is how the CLI finds it, and `PINRAIL_PORT`
//! decides the default when nothing is advertised. Starting one needs a
//! command, `PINRAIL_SERVER_CMD`, run through `sh -c`, or `cmd /C` on
//! Windows: usually the desktop app's binary with `--headless`.

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};

use crate::api::Client;

pub const DEFAULT_PORT: &str = "4747";

/// The URL to try when nothing is advertised: the loopback address on
/// `PINRAIL_PORT`, the same variable the server reads, else 4747.
pub fn default_url() -> String {
    let port = std::env::var("PINRAIL_PORT").unwrap_or_else(|_| DEFAULT_PORT.to_string());
    format!("http://127.0.0.1:{port}")
}

/// The home folder from the values of `HOME` and `USERPROFILE`: `HOME`, or
/// `USERPROFILE` where Windows sets only that.
fn home_from(home: Option<OsString>, profile: Option<OsString>) -> Option<PathBuf> {
    let set = |v: Option<OsString>| v.filter(|v| !v.is_empty());
    set(home).or_else(|| set(profile)).map(PathBuf::from)
}

/// The person's home folder.
pub fn home_dir() -> Option<PathBuf> {
    home_from(std::env::var_os("HOME"), std::env::var_os("USERPROFILE"))
}

/// Where the app keeps its data, as the core decides it:
/// `PINRAIL_DATA_DIR`, else `%LOCALAPPDATA%\dev.pinrail.desktop` on
/// Windows, else `$XDG_DATA_HOME/pinrail`, else `~/.local/share/pinrail`.
pub fn data_dir() -> PathBuf {
    data_dir_from(&|name| std::env::var_os(name), cfg!(windows))
}

/// [`data_dir`] from the variables `var` gives, on Windows or not.
fn data_dir_from(var: &dyn Fn(&str) -> Option<OsString>, windows: bool) -> PathBuf {
    let set = |name: &str| var(name).filter(|v| !v.is_empty());
    if let Some(dir) = set("PINRAIL_DATA_DIR") {
        return PathBuf::from(dir);
    }
    if windows && let Some(local) = set("LOCALAPPDATA") {
        return PathBuf::from(local).join("dev.pinrail.desktop");
    }
    let base = set("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| home_from(var("HOME"), var("USERPROFILE")).map(|h| h.join(".local/share")))
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("pinrail")
}

pub fn info_path() -> PathBuf {
    data_dir().join("server.json")
}

/// Where the address the CLI talks to came from, set once it is chosen.
static SOURCE: OnceLock<Source> = OnceLock::new();

#[derive(Clone, Copy, PartialEq)]
enum Source {
    Given,
    Advertised,
    Default,
}

/// What to say when nothing answers at `url`: the address, where it came
/// from, and how to get a server there.
pub fn not_answering(url: &str) -> String {
    match SOURCE.get().copied().unwrap_or(Source::Default) {
        Source::Given => format!(
            "the server is not answering at {url} (from --url or PINRAIL_URL); \
             open the Pinrail app there, or correct the address, and retry"
        ),
        source => format!(
            "the server is not answering at {url} ({}); open the Pinrail app, or set \
             PINRAIL_SERVER_CMD to a command that starts it (the app's binary with \
             --headless), and retry",
            if source == Source::Advertised {
                format!("from {}", info_path().display())
            } else {
                "the default".to_string()
            }
        ),
    }
}

/// What the running server advertised, if anything.
pub fn advertised() -> Option<Value> {
    let text = std::fs::read_to_string(info_path()).ok()?;
    serde_json::from_str(&text).ok()
}

/// The base URL to talk to. With `auto_start`, a server that is not
/// answering is started first, when PINRAIL_SERVER_CMD says how. `submit`,
/// `plugins`, `plugins describe` and `plugins new --link` ask for it;
/// `plugins check` reads the folder alone and needs no server.
pub fn resolve_url(explicit: Option<&str>, auto_start: bool) -> Result<String> {
    if let Some(url) = explicit {
        let _ = SOURCE.set(Source::Given);
        return Ok(url.trim_end_matches('/').to_string());
    }
    let (url, source) = match advertised().and_then(|v| v["url"].as_str().map(str::to_string)) {
        Some(url) => (url, Source::Advertised),
        None => (default_url(), Source::Default),
    };
    let _ = SOURCE.set(source);

    if auto_start && !Client::new(&url).reachable() {
        crate::out::note(format_args!("server not running at {url}, starting it"));
        let info = start(&url)?;
        return Ok(info["url"].as_str().unwrap_or(&url).to_string());
    }
    Ok(url)
}

/// `pinrail serve`: the running server's info, starting one if needed.
pub fn ensure_running(explicit: Option<&str>) -> Result<Value> {
    let url = resolve_url(explicit, false)?;
    if Client::new(&url).reachable() {
        // what server.json says, when it is about this server
        return Ok(advertised()
            .filter(|info| {
                info["url"].as_str().map(|u| u.trim_end_matches('/')) == Some(url.as_str())
            })
            .unwrap_or_else(|| json!({ "url": url })));
    }
    start(&url)
}

/// `command` run by the system's shell: `sh -c` on Unix, `cmd /C` on Windows.
fn shell(command: &str) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // /S, and the command in quotes of its own: cmd then removes exactly
        // those, and the quotes the command has, around a path with spaces,
        // stay as they are
        let mut cmd = Command::new("cmd");
        cmd.raw_arg(format!("/S /C \"{command}\""));
        cmd
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", command]);
        cmd
    }
}

fn start(url: &str) -> Result<Value> {
    let Ok(command) = std::env::var("PINRAIL_SERVER_CMD") else {
        bail!("{}", not_answering(url));
    };

    let dir = data_dir();
    std::fs::create_dir_all(&dir).with_context(|| format!("creating {}", dir.display()))?;
    let log_path = dir.join("server.log");
    // appended to, and server.json left alone: another agent may have just
    // started a server that is writing to both
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .context("opening server.log")?;

    let mut cmd = shell(&command);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::from(log.try_clone()?))
        .stderr(Stdio::from(log))
        .env("PINRAIL_DATA_DIR", &dir);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // its own process group: it outlives this CLI invocation
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // its own process group, so Ctrl+C in the terminal leaves it running,
        // and no console window of its own
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    #[cfg(windows)]
    keep_own_output_from_children();
    let mut child = cmd
        .spawn()
        .with_context(|| format!("starting the server with {command}"))?;
    crate::out::note(format_args!(
        "started server (pid {}), log at {}",
        child.id(),
        log_path.display()
    ));

    // Any server that answers counts, this one or one another start brought
    // up at the same moment: then this start's own server, which cannot
    // take the port, simply exits.
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        if let Some(info) = advertised()
            && let Some(advertised) = info["url"].as_str()
            && Client::new(advertised).reachable()
        {
            return Ok(info);
        }
        if Client::new(url).reachable() {
            return Ok(json!({ "url": url }));
        }
        if let Ok(Some(status)) = child.try_wait() {
            bail!(
                "the server command exited ({status}) and no server is answering; see {}",
                log_path.display()
            );
        }
        if Instant::now() > deadline {
            bail!(
                "the server did not come up within 60s; see {}",
                log_path.display()
            );
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Marks this process's stdin, stdout and stderr as not inheritable.
///
/// Windows hands a new process every inheritable handle of its parent, not
/// only the ones given to it as its own input and output. The server would
/// otherwise hold the CLI's output open for as long as it runs, and a
/// program reading `pinrail serve` through a pipe, as an agent's shell tool
/// does, would wait until the server exits. A command the CLI runs later
/// with `Stdio::inherit()` still gets them: Rust passes it a fresh copy.
///
/// Two Windows calls, which Rust has no safe API for. They take no pointers
/// and only change a flag on handles this process owns; a missing or
/// invalid handle makes the call fail, which is harmless here.
#[cfg(windows)]
#[allow(unsafe_code)]
fn keep_own_output_from_children() {
    use windows_sys::Win32::Foundation::{
        HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, SetHandleInformation,
    };
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    for which in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        // SAFETY: see above
        unsafe {
            let handle = GetStdHandle(which);
            if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);
            }
        }
    }
}

/// Opens `url` in the default browser: on Windows through the shell, which
/// takes the URL as it is, with no command line to quote it on.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn open_browser(url: &str) -> Result<()> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let (verb, target) = (wide("open"), wide(url));
    // SAFETY: both strings are NUL-terminated and outlive the call.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    // a value above 32 is success; below, an error code
    if result as usize <= 32 {
        bail!("Windows could not open {url} (error {})", result as usize);
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn open_browser(url: &str) -> Result<()> {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    let status = Command::new(program)
        .arg(url)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .with_context(|| format!("running {program}"))?;
    if !status.success() {
        bail!("{program} exited with {status}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_data_folder_is_the_app_s_on_each_system() {
        let vars = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| {
                pairs
                    .iter()
                    .find(|(k, _)| *k == name)
                    .map(|(_, v)| OsString::from(v))
            }
        };
        let windows = vars(&[
            ("LOCALAPPDATA", r"C:\Users\me\AppData\Local"),
            ("HOME", "/home/me"),
        ]);
        assert_eq!(
            data_dir_from(&windows, true),
            PathBuf::from(r"C:\Users\me\AppData\Local").join("dev.pinrail.desktop")
        );
        // LOCALAPPDATA means nothing elsewhere
        assert_eq!(
            data_dir_from(&windows, false),
            PathBuf::from("/home/me/.local/share/pinrail")
        );
        // PINRAIL_DATA_DIR wins everywhere
        let given = vars(&[("PINRAIL_DATA_DIR", "/data"), ("LOCALAPPDATA", r"C:\x")]);
        assert_eq!(data_dir_from(&given, true), PathBuf::from("/data"));
    }

    #[test]
    fn home_is_home_then_userprofile_and_an_empty_one_counts_as_not_set() {
        let home =
            |h: Option<&str>, p: Option<&str>| home_from(h.map(Into::into), p.map(Into::into));
        assert_eq!(
            home(Some("/home/u"), Some(r"C:\Users\u")),
            Some("/home/u".into())
        );
        assert_eq!(home(None, Some(r"C:\Users\u")), Some(r"C:\Users\u".into()));
        assert_eq!(
            home(Some(""), Some(r"C:\Users\u")),
            Some(r"C:\Users\u".into())
        );
        assert_eq!(home(Some(""), Some("")), None);
        assert_eq!(home(None, None), None);
    }
}
