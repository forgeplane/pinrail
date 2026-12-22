//! The environment an agent starts with: a base, without what would tie it
//! to another session or terminal, with the terminal's and Pinrail's
//! variables, the desktop session's variables the core sends, and the
//! request's own, which win.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The desktop session's variables. The host outlives logins, so it never
/// takes these from its own environment; the core sends them with each
/// spawn, and one it does not send is removed.
const SESSION_VARIABLES: &[&str] = &[
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "DBUS_SESSION_BUS_ADDRESS",
    "SSH_AUTH_SOCK",
];

fn is_session_variable(name: &str) -> bool {
    SESSION_VARIABLES.iter().any(|known| same_name(known, name))
        || name
            .get(..12)
            .is_some_and(|start| same_name(start, "XDG_SESSION_"))
}

/// The desktop session's variables among `vars`, which the core sends with
/// a spawn on its own computer.
pub fn session_variables(vars: impl Iterator<Item = (String, String)>) -> BTreeMap<String, String> {
    vars.filter(|(name, _)| is_session_variable(name)).collect()
}

/// What a spawn asks for.
pub struct Request<'a> {
    /// The base: the probed login environment, or the host's own.
    pub base: &'a [(String, String)],
    pub env: &'a BTreeMap<String, String>,
    pub session_env: &'a BTreeMap<String, String>,
    /// The folder as the request spells it, symbolic links unresolved.
    pub cwd: &'a str,
    pub terminal: &'a str,
}

/// Whether two variables' names are one: on Windows in any case.
fn same_name(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

/// The agent's environment.
pub fn build(request: &Request) -> BTreeMap<String, String> {
    let mut env: BTreeMap<String, String> = request
        .base
        .iter()
        .filter(|(name, _)| {
            !pinrail_runtime::scrub::is_scrubbed(name)
                && !is_session_variable(name)
                && !same_name(name, "OLDPWD")
        })
        .cloned()
        .collect();
    let mut set = |name: &str, value: &str| set_var(&mut env, name, value);
    set("TERM", "xterm-256color");
    set("COLORTERM", "truecolor");
    set("TERM_PROGRAM", "Pinrail");
    set("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    set("PINRAIL_TERMINAL_ID", request.terminal);
    set("PWD", request.cwd);
    if !env
        .keys()
        .any(|k| same_name(k, "LANG") || same_name(k, "LC_ALL"))
    {
        env.insert("LANG".to_string(), "en_US.UTF-8".to_string());
    }
    for (name, value) in request.session_env {
        if is_session_variable(name) {
            set_var(&mut env, name, value);
        }
    }
    // a run of another computer's app reaches it through this host, at the
    // address in PINRAIL_URL, and needs a pinrail as recent as the host:
    // the one on the PATH can be this computer's own, older app's
    if request.env.contains_key("PINRAIL_URL")
        && let Some(bin) = installed_bin(&env)
    {
        let path = var(&env, "PATH").unwrap_or_default();
        let folders = std::iter::once(bin.clone())
            .chain(std::env::split_paths(path).filter(|folder| *folder != bin));
        if let Ok(path) = std::env::join_paths(folders) {
            set_var(&mut env, "PATH", &path.to_string_lossy());
        }
    }
    if let Some(cli) = find_program("pinrail", var(&env, "PATH")) {
        set_var(&mut env, "PINRAIL_CLI", &cli.to_string_lossy());
    }
    for (name, value) in request.env {
        set_var(&mut env, name, value);
    }
    env
}

/// The folder where Pinrail on another computer installs `pinrail` with
/// the host, when there is one in it.
fn installed_bin(env: &BTreeMap<String, String>) -> Option<PathBuf> {
    let (root, folder) = if cfg!(windows) {
        ("LOCALAPPDATA", r"dev.pinrail.desktop\bin")
    } else {
        ("HOME", ".local/share/pinrail/bin")
    };
    let bin = Path::new(var(env, root)?).join(folder);
    find_program("pinrail", bin.to_str())?;
    Some(bin)
}

/// Sets a variable. Windows takes names without regard to case, so there
/// the one it replaces may be spelt otherwise, as `Path` for `PATH`.
fn set_var(env: &mut BTreeMap<String, String>, name: &str, value: &str) {
    if cfg!(windows) {
        env.retain(|key, _| !key.eq_ignore_ascii_case(name));
    }
    env.insert(name.to_string(), value.to_string());
}

/// A variable's value, its name spelt otherwise on Windows.
pub fn var<'a>(env: &'a BTreeMap<String, String>, name: &str) -> Option<&'a str> {
    if cfg!(windows) {
        return env
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str());
    }
    env.get(name).map(String::as_str)
}

/// A program's path, found as Windows finds it: a name with a folder in it
/// as it is, otherwise the first of that name on `path`, which separates
/// its folders with `;`, as it is or with an extension from `PATHEXT`.
#[cfg(windows)]
pub fn find_program(name: &str, path: Option<&str>) -> Option<PathBuf> {
    find_program_in(name, path, None, None)
}

/// [`find_program`] for a program a terminal starts: with the terminal's
/// own `PATHEXT`, and a relative path such as `.\tool.exe` from the
/// terminal's folder, not this process's.
#[cfg(windows)]
pub fn find_program_in(
    name: &str,
    path: Option<&str>,
    pathext: Option<&str>,
    cwd: Option<&Path>,
) -> Option<PathBuf> {
    if name.is_empty() {
        return None;
    }
    let exts = pathext
        .map(str::to_string)
        .or_else(|| std::env::var("PATHEXT").ok())
        .filter(|e| !e.is_empty())
        .unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".to_string());
    // what a terminal can start: a program, or a batch file through cmd;
    // PATHEXT also lists scripts, such as .JS, that only their own
    // program runs
    let exts: Vec<&str> = exts
        .split(';')
        .filter(|e| [".com", ".exe", ".bat", ".cmd"].contains(&e.to_ascii_lowercase().as_str()))
        .collect();
    let found = |base: PathBuf| -> Option<PathBuf> {
        if base.extension().is_some() && base.is_file() {
            return Some(base);
        }
        // in lower case, as programs' files are named: PATHEXT spells them
        // in capitals, and the file is found either way
        exts.iter()
            .map(|e| PathBuf::from(format!("{}{}", base.display(), e.to_lowercase())))
            .find(|p| p.is_file())
    };
    let program = Path::new(name);
    if program.components().count() > 1 || program.is_absolute() {
        let program = match cwd {
            Some(cwd) if program.is_relative() => cwd.join(program),
            _ => program.to_path_buf(),
        };
        return found(program);
    }
    path?
        .split(';')
        // a folder in quotes, as an installer can write one with spaces
        .map(|dir| dir.trim().trim_matches('"'))
        .filter(|dir| !dir.is_empty())
        .find_map(|dir| found(Path::new(dir).join(name)))
}

/// A program's path, found as a shell would: a name with a slash as it
/// is, otherwise the first executable file of that name on `path`.
#[cfg(unix)]
pub fn find_program(name: &str, path: Option<&str>) -> Option<PathBuf> {
    if name.is_empty() {
        return None;
    }
    if name.contains('/') {
        return Some(PathBuf::from(name));
    }
    path?
        .split(':')
        .filter(|dir| !dir.is_empty())
        .map(|dir| Path::new(dir).join(name))
        .find(|candidate| executable(candidate))
}

#[cfg(unix)]
fn executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(test)]
mod tests {

    /// A PATH entry in quotes, as an installer can write one with spaces.
    #[cfg(windows)]
    #[test]
    fn a_quoted_folder_on_the_path_is_searched() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("with space");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("tool.exe"), b"").unwrap();
        let path = format!("\"{}\"", folder.display());
        assert_eq!(
            find_program("tool", Some(&path)),
            Some(folder.join("tool.exe"))
        );
    }

    /// PATHEXT can name scripts that only their own program runs, such as
    /// .JS: a terminal can start none of them itself.
    #[cfg(windows)]
    #[test]
    fn only_a_program_windows_can_start_is_found() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("tool.js"), b"").unwrap();
        std::fs::write(dir.path().join("tool.exe"), b"").unwrap();
        let path = dir.path().display().to_string();
        let found = find_program_in("tool", Some(&path), Some(".JS;.EXE"), None);
        assert_eq!(found, Some(dir.path().join("tool.exe")));
    }
    use super::*;

    fn pairs(vars: &[(&str, &str)]) -> Vec<(String, String)> {
        vars.iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn map(vars: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs(vars).into_iter().collect()
    }

    fn build_with(
        base: &[(&str, &str)],
        env: &[(&str, &str)],
        session: &[(&str, &str)],
    ) -> BTreeMap<String, String> {
        build(&Request {
            base: &pairs(base),
            env: &map(env),
            session_env: &map(session),
            cwd: "/Users/p/code/link-to-app",
            terminal: "t_1",
        })
    }

    /// Windows gives a variable to the agent under any spelling of its
    /// name, so one is removed in any case.
    #[cfg(windows)]
    #[test]
    fn another_session_s_variables_are_removed_in_any_case_on_windows() {
        let env = build_with(
            &[
                ("Path", r"C:\Windows"),
                ("ClaudeCode", "1"),
                ("pinrail_run_token", "old"),
                ("Xdg_Session_Id", "3"),
                ("display", ":0"),
            ],
            &[],
            &[],
        );
        let names: Vec<&str> = env.keys().map(String::as_str).collect();
        for gone in [
            "claudecode",
            "pinrail_run_token",
            "xdg_session_id",
            "display",
        ] {
            assert!(
                !names.iter().any(|n| n.eq_ignore_ascii_case(gone)),
                "{gone} in {names:?}"
            );
        }
    }

    #[test]
    fn another_session_s_variables_are_removed_and_the_terminal_s_set() {
        let env = build_with(
            &[
                ("PATH", "/usr/bin"),
                ("CLAUDECODE", "1"),
                ("CODEX_THREAD_ID", "x"),
                ("TMUX", "/tmp/tmux"),
                ("PINRAIL_RUN_TOKEN", "old"),
                ("TERM", "screen"),
                ("PWD", "/somewhere/else"),
                ("OLDPWD", "/before"),
            ],
            &[],
            &[],
        );
        for gone in [
            "CLAUDECODE",
            "CODEX_THREAD_ID",
            "TMUX",
            "PINRAIL_RUN_TOKEN",
            "OLDPWD",
        ] {
            assert!(!env.contains_key(gone), "{gone}");
        }
        assert_eq!(env["TERM"], "xterm-256color");
        assert_eq!(env["COLORTERM"], "truecolor");
        assert_eq!(env["TERM_PROGRAM"], "Pinrail");
        assert_eq!(env["PINRAIL_TERMINAL_ID"], "t_1");
        // as the request spells it
        assert_eq!(env["PWD"], "/Users/p/code/link-to-app");
        assert_eq!(env["PATH"], "/usr/bin");
    }

    #[test]
    fn the_app_s_launchd_and_bundle_variables_are_removed() {
        // as macOS sets them for an app opened from Finder; with them,
        // Claude Code cannot read its login from the keychain
        let env = build_with(
            &[
                ("PATH", "/usr/bin"),
                ("XPC_FLAGS", "0x2"),
                ("XPC_SERVICE_NAME", "0"),
                ("__CFBundleIdentifier", "dev.pinrail.desktop"),
                ("__CF_USER_TEXT_ENCODING", "0x1F5:0x0:0x0"),
            ],
            &[],
            &[],
        );
        for gone in ["XPC_FLAGS", "XPC_SERVICE_NAME", "__CFBundleIdentifier"] {
            assert!(!env.contains_key(gone), "{gone}");
        }
        assert_eq!(env["__CF_USER_TEXT_ENCODING"], "0x1F5:0x0:0x0");
    }

    #[test]
    fn lang_is_set_only_when_no_locale_is() {
        assert_eq!(build_with(&[], &[], &[])["LANG"], "en_US.UTF-8");
        assert_eq!(
            build_with(&[("LANG", "el_GR.UTF-8")], &[], &[])["LANG"],
            "el_GR.UTF-8"
        );
        assert!(!build_with(&[("LC_ALL", "C")], &[], &[]).contains_key("LANG"));
    }

    #[test]
    fn session_variables_come_from_the_request_only() {
        let env = build_with(
            &[
                ("SSH_AUTH_SOCK", "/stale/agent"),
                ("DISPLAY", ":9"),
                ("XDG_SESSION_ID", "3"),
            ],
            &[],
            &[
                ("SSH_AUTH_SOCK", "/current/agent"),
                ("XDG_SESSION_TYPE", "wayland"),
                ("HOME", "/not/a/session/variable"),
            ],
        );
        assert_eq!(env["SSH_AUTH_SOCK"], "/current/agent");
        assert_eq!(env["XDG_SESSION_TYPE"], "wayland");
        assert!(!env.contains_key("DISPLAY"));
        assert!(!env.contains_key("XDG_SESSION_ID"));
        assert!(!env.contains_key("HOME"));
    }

    #[test]
    fn the_request_s_variables_win() {
        let env = build_with(
            &[("PATH", "/usr/bin")],
            &[("PINRAIL_RUN_ID", "run_1"), ("TERM", "dumb")],
            &[],
        );
        assert_eq!(env["PINRAIL_RUN_ID"], "run_1");
        assert_eq!(env["TERM"], "dumb");
    }

    #[cfg(windows)]
    #[test]
    fn the_pinrail_command_is_found_on_the_agent_s_path() {
        let dir = tempfile::tempdir().unwrap();
        let cli = dir.path().join("pinrail.exe");
        std::fs::write(&cli, "").unwrap();
        let path = format!(r"C:\nonexistent;{}", dir.path().display());
        // Windows' own spelling of the variable
        let env = build_with(&[("Path", &path)], &[], &[]);
        assert_eq!(env["PINRAIL_CLI"], cli.to_str().unwrap());
        assert!(!build_with(&[("Path", r"C:\nonexistent")], &[], &[]).contains_key("PINRAIL_CLI"));
        // a variable the request spells otherwise replaces it
        let env = build_with(&[("Path", &path)], &[("PATH", "C:\\x")], &[]);
        assert_eq!(var(&env, "path"), Some("C:\\x"));
        assert_eq!(
            env.keys()
                .filter(|k| k.eq_ignore_ascii_case("path"))
                .count(),
            1
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_pinrail_command_is_found_on_the_agent_s_path() {
        let dir = tempfile::tempdir().unwrap();
        let cli = dir.path().join("pinrail");
        std::fs::write(&cli, "#!/bin/sh\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = format!("/nonexistent:{}", dir.path().display());
        let env = build_with(&[("PATH", &path)], &[], &[]);
        assert_eq!(env["PINRAIL_CLI"], cli.to_str().unwrap());
        assert!(!build_with(&[("PATH", "/nonexistent")], &[], &[]).contains_key("PINRAIL_CLI"));
    }

    /// Writes a `pinrail` into the folder of each of `bins`.
    fn install(bins: &[&Path]) {
        let name = if cfg!(windows) {
            "pinrail.exe"
        } else {
            "pinrail"
        };
        for bin in bins {
            std::fs::create_dir_all(bin).unwrap();
            let cli = bin.join(name);
            std::fs::write(&cli, "").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
    }

    #[test]
    fn a_run_from_another_computer_uses_the_pinrail_installed_with_the_host() {
        let dir = tempfile::tempdir().unwrap();
        let own = dir.path().join("own");
        let (root, installed) = if cfg!(windows) {
            ("LOCALAPPDATA", r"dev.pinrail.desktop\bin")
        } else {
            ("HOME", ".local/share/pinrail/bin")
        };
        let installed = dir.path().join(installed);
        let (root, own_path) = ((root, dir.path().to_str().unwrap()), own.to_str().unwrap());
        let base = [root, ("PATH", own_path)];
        let remote = [("PINRAIL_URL", "http://127.0.0.1:4000")];

        // the only pinrail there is the one on the PATH
        install(&[&own]);
        let env = build_with(&base, &remote, &[]);
        assert_eq!(var(&env, "PATH"), Some(own_path));
        assert!(Path::new(&env["PINRAIL_CLI"]).starts_with(&own));

        install(&[&installed]);
        let env = build_with(&base, &remote, &[]);
        let folders: Vec<PathBuf> = std::env::split_paths(var(&env, "PATH").unwrap()).collect();
        assert_eq!(folders, [installed.clone(), own.clone()]);
        assert!(Path::new(&env["PINRAIL_CLI"]).starts_with(&installed));

        // a run of this computer's own app keeps the PATH
        let env = build_with(&base, &[], &[]);
        assert_eq!(var(&env, "PATH"), Some(own_path));
        assert!(Path::new(&env["PINRAIL_CLI"]).starts_with(&own));
    }
}
