//! The user service that starts the host for a machine reached without
//! SSH: nothing else starts its host after a restart. It is a systemd user
//! unit on Linux, which starts when the machine starts while lingering is
//! on, and a launchd agent on macOS, which starts when the person logs in,
//! at the screen or over SSH.
//!
//! The service runs `pinrail-host start` once, in the person's login shell,
//! so that the host and its agents get the environment an SSH login gives
//! them. The host it starts runs apart from the service, as one started over
//! SSH does. On Linux, a user's services stop when their last session ends
//! unless lingering is on, so installing the service also turns lingering
//! on, or says how to.

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// The systemd unit's name.
pub const UNIT: &str = "pinrail-host.service";

/// The launchd agent's label.
pub const LABEL: &str = "dev.pinrail.host-start";

/// What installing the service did, beyond the service itself.
#[derive(Debug, PartialEq, Eq)]
pub enum Lingering {
    /// Not a Linux machine, or lingering was already on.
    NotNeeded,
    /// Lingering is now on.
    TurnedOn,
    /// Lingering could not be turned on; the host stops when the person's
    /// last session ends, until someone runs the command given.
    Refused(String),
}

/// The command a login shell runs to start the host from `exe`.
fn start_line(exe: &Path, data_dir: &Path) -> io::Result<String> {
    let quoted = |path: &Path| -> io::Result<String> {
        let text = path.to_str().filter(|t| {
            !t.chars()
                .any(|c| matches!(c, '"' | '\'' | '\\' | '$' | '`' | '%') || c.is_control())
        });
        text.map(|t| format!("\"{t}\"")).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!(
                    "{} has a character a service command cannot hold",
                    path.display()
                ),
            )
        })
    };
    Ok(format!(
        "exec {} start --data-dir {}",
        quoted(exe)?,
        quoted(data_dir)?
    ))
}

/// The systemd user unit that starts the host from `exe` in `shell`.
pub fn unit(shell: &Path, exe: &Path, data_dir: &Path) -> io::Result<String> {
    let line = start_line(exe, data_dir)?;
    Ok(format!(
        "[Unit]
Description=Start the Pinrail host

[Service]
Type=oneshot
RemainAfterExit=yes
# the host runs apart from the unit: a restart of the unit leaves it
KillMode=process
ExecStart={} -l -c '{line}'

[Install]
WantedBy=default.target
",
        shell.display()
    ))
}

/// The launchd agent that starts the host from `exe` in `shell`.
pub fn job(shell: &Path, exe: &Path, data_dir: &Path) -> io::Result<String> {
    let line = start_line(exe, data_dir)?;
    let escape = |text: &str| {
        text.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{}</string>
    <string>-l</string>
    <string>-c</string>
    <string>{}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>AbandonProcessGroup</key>
  <true/>
</dict>
</plist>
"#,
        escape(&shell.to_string_lossy()),
        escape(&line)
    ))
}

/// The person's login shell: `$SHELL`, else `/bin/sh`.
fn shell() -> PathBuf {
    std::env::var_os("SHELL")
        .filter(|s| !s.is_empty())
        .map_or_else(|| PathBuf::from("/bin/sh"), PathBuf::from)
}

fn home() -> io::Result<PathBuf> {
    std::env::var_os("HOME")
        .filter(|h| !h.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| io::Error::other("HOME is not set"))
}

/// Where the unit or the agent is written.
fn file() -> io::Result<PathBuf> {
    if cfg!(target_os = "macos") {
        Ok(home()?
            .join("Library/LaunchAgents")
            .join(format!("{LABEL}.plist")))
    } else {
        let config = std::env::var_os("XDG_CONFIG_HOME")
            .filter(|c| !c.is_empty())
            .map_or_else(
                || home().map(|h| h.join(".config")),
                |c| Ok(PathBuf::from(c)),
            )?;
        Ok(config.join("systemd/user").join(UNIT))
    }
}

/// Runs `program` and fails with what it printed if it fails.
fn run(program: &str, args: &[&str]) -> io::Result<String> {
    let output = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| io::Error::other(format!("{program}: {e}")))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        Err(io::Error::other(format!(
            "{program} {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr).trim()
        )))
    }
}

/// Installs the service for the host binary `exe` and the data folder
/// `data_dir`, or updates it, and starts the host now.
pub fn install(exe: &Path, data_dir: &Path) -> io::Result<Lingering> {
    if cfg!(windows) {
        return Err(io::Error::other(
            "the service is for macOS and Linux; on Windows, the app starts the host",
        ));
    }
    let path = file()?;
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    if cfg!(target_os = "macos") {
        std::fs::write(&path, job(&shell(), exe, data_dir)?)?;
        let domain = launchd_domain()?;
        // the agent that was loaded before, if any, goes first; launchd
        // may take a moment to let it go
        let _ = run("/bin/launchctl", &["bootout", &format!("{domain}/{LABEL}")]);
        let mut tries = 0;
        loop {
            match run(
                "/bin/launchctl",
                &["bootstrap", &domain, &path.to_string_lossy()],
            ) {
                Ok(_) => break,
                Err(_) if tries < BOOTSTRAP_TRIES => {
                    tries += 1;
                    std::thread::sleep(std::time::Duration::from_millis(500));
                }
                Err(error) => return Err(error),
            }
        }
        Ok(Lingering::NotNeeded)
    } else {
        std::fs::write(&path, unit(&shell(), exe, data_dir)?)?;
        run("systemctl", &["--user", "daemon-reload"])?;
        run("systemctl", &["--user", "enable", UNIT])?;
        // runs `start` again, which starts a host of this build
        run("systemctl", &["--user", "restart", UNIT])?;
        Ok(linger())
    }
}

/// Removes the service. The host that runs keeps running.
pub fn remove() -> io::Result<()> {
    let path = file()?;
    if cfg!(target_os = "macos") {
        let _ = run(
            "/bin/launchctl",
            &["bootout", &format!("{}/{LABEL}", launchd_domain()?)],
        );
    } else if path.exists() {
        run("systemctl", &["--user", "disable", UNIT])?;
    }
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    if !cfg!(target_os = "macos") {
        let _ = run("systemctl", &["--user", "daemon-reload"]);
    }
    Ok(())
}

fn uid() -> io::Result<String> {
    run("id", &["-u"])
}

/// How many times installing the agent tries `bootstrap` again.
const BOOTSTRAP_TRIES: u32 = 5;

/// The launchd domain of this user's agents: the `gui` one of a person
/// logged in at the screen, else the `user` one, which exists while they
/// are logged in over SSH.
fn launchd_domain() -> io::Result<String> {
    let uid = uid()?;
    let gui = format!("gui/{uid}");
    Ok(if run("/bin/launchctl", &["print", &gui]).is_ok() {
        gui
    } else {
        format!("user/{uid}")
    })
}

/// Turns lingering on for this user, if it is off.
fn linger() -> Lingering {
    let user = run("id", &["-un"]).unwrap_or_default();
    let on = run(
        "loginctl",
        &["show-user", &user, "--property=Linger", "--value"],
    );
    if on.is_ok_and(|on| on == "yes") {
        return Lingering::NotNeeded;
    }
    match run("loginctl", &["enable-linger"]) {
        Ok(_) => Lingering::TurnedOn,
        Err(_) => Lingering::Refused(format!("sudo loginctl enable-linger {user}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_unit_starts_the_host_in_a_login_shell() {
        let unit = unit(
            Path::new("/bin/bash"),
            Path::new("/home/me/.local/share/pinrail/bin/pinrail-host"),
            Path::new("/home/me/.local/share/pinrail"),
        )
        .unwrap();
        assert!(unit.contains(
            "ExecStart=/bin/bash -l -c 'exec \"/home/me/.local/share/pinrail/bin/pinrail-host\" \
             start --data-dir \"/home/me/.local/share/pinrail\"'"
        ), "{unit}");
        assert!(unit.contains("Type=oneshot"));
        // a restart of the unit leaves the host it started
        assert!(unit.contains("KillMode=process"));
        assert!(unit.contains("WantedBy=default.target"));
    }

    #[test]
    fn the_agent_starts_the_host_in_a_login_shell_at_login() {
        let job = job(
            Path::new("/bin/zsh"),
            Path::new("/Users/me/Pinrail & Co/pinrail-host"),
            Path::new("/Users/me/.local/share/pinrail"),
        )
        .unwrap();
        assert!(job.contains(&format!("<string>{LABEL}</string>")));
        assert!(job.contains("<string>/bin/zsh</string>"));
        assert!(
            job.contains(
                "<string>exec \"/Users/me/Pinrail &amp; Co/pinrail-host\" start --data-dir \
             \"/Users/me/.local/share/pinrail\"</string>"
            ),
            "{job}"
        );
        assert!(job.contains("<key>RunAtLoad</key>\n  <true/>"));
        assert!(job.contains("<key>AbandonProcessGroup</key>\n  <true/>"));
    }

    #[test]
    fn a_path_that_a_service_command_cannot_hold_is_refused() {
        for bad in [
            "/opt/it's/pinrail-host",
            "/opt/$HOME/pinrail-host",
            "/opt/100%/pinrail-host",
        ] {
            assert!(
                unit(Path::new("/bin/sh"), Path::new(bad), Path::new("/data")).is_err(),
                "{bad}"
            );
        }
    }
}
