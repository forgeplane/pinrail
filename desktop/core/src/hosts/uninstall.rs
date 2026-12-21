//! Uninstalling Pinrail from a server: stopping the host there, and
//! deleting what [`crate::hosts::install`] and the host wrote.
//!
//! The agents are disconnected and their runs ended through the link
//! before this, while the host still answers. The scripts here run in the
//! person's login shell, as the host does, so that they find the same data
//! folder.

use std::path::Path;

use super::ssh::{DATA, run};

/// Prints whether the Pinrail app keeps its data on the server. The app
/// then uses the same host, data folder and agents' settings.
fn app_script() -> String {
    format!(
        r#"{{
{DATA}
if [ -e "$d/pinrail.db" ]; then echo app=yes; else echo app=no; fi
}} </dev/null
"#
    )
}

/// Stops the host, then deletes its files, the programs, and the link
/// `~/.local/bin/pinrail` when it leads to them. A folder goes only once
/// nothing else is in it.
fn remove_script() -> String {
    format!(
        r#"{{
set -e
{DATA}
b="$HOME/{bin}"
if [ -x "$b/pinrail-host" ]; then
  # the service that starts the host at login, if one was installed
  if [ -e "${{XDG_CONFIG_HOME:-$HOME/.config}}/systemd/user/pinrail-host.service" ] ||
     [ -e "$HOME/Library/LaunchAgents/dev.pinrail.host-start.plist" ]; then
    "$b/pinrail-host" service remove --data-dir "$d" >&2 || true
  fi
  "$b/pinrail-host" stop --data-dir "$d" >&2
fi
s=$(cat "$d/host/socket_dir" 2>/dev/null || true)
if [ -n "$s" ] && [ -d "$s" ]; then
  rm -f "$s/host.sock" "$s"/holder.*.sock
  rmdir "$s" 2>/dev/null || true
fi
l="$HOME/.local/bin/pinrail"
if [ -L "$l" ] && [ "$(readlink "$l")" = "$b/pinrail" ]; then rm -f "$l"; fi
if grep -q "\"forwarder\":true" "$d/server.json" 2>/dev/null; then rm -f "$d/server.json"; fi
rm -rf "$d/host" "$d/sessions"
rm -rf "$b/Pinrail Host.app" "$b/.previous.app" "$b"/.install.*
rm -f "$b/pinrail" "$b/pinrail-host"
rmdir "$b" 2>/dev/null || true
rmdir "$d" "$HOME/.local/share/pinrail" 2>/dev/null || true
echo removed=1
}} </dev/null
"#,
        bin = crate::hosts::ssh::BIN_DIR
    )
}

/// Whether the Pinrail app keeps its data on the server at `target`.
pub async fn has_app(ssh: &Path, shared: Vec<String>, target: &str) -> Result<bool, String> {
    let out = run(ssh, shared, target, &app_script(), "app=").await?;
    Ok(out == "yes")
}

/// Stops the host on the server at `target` and deletes Pinrail there.
pub async fn remove(ssh: &Path, shared: Vec<String>, target: &str) -> Result<(), String> {
    run(ssh, shared, target, &remove_script(), "removed=")
        .await
        .map(|_| ())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// Runs the removal script in `home`, with a stand-in `pinrail-host`
    /// that records its arguments, and gives what it recorded.
    fn removed_in(home: &Path) -> String {
        use std::os::unix::fs::PermissionsExt;
        let bin = home.join(crate::hosts::ssh::BIN_DIR);
        std::fs::create_dir_all(&bin).unwrap();
        let host = bin.join("pinrail-host");
        let record = home.join("asked");
        std::fs::write(
            &host,
            format!("#!/bin/sh\necho \"$1 $2\" >> '{}'\n", record.display()),
        )
        .unwrap();
        std::fs::set_permissions(&host, std::fs::Permissions::from_mode(0o755)).unwrap();
        let out = std::process::Command::new("sh")
            .args(["-c", &remove_script()])
            .env("HOME", home)
            .env_remove("XDG_CONFIG_HOME")
            .env_remove("XDG_DATA_HOME")
            .env_remove("PINRAIL_DATA_DIR")
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        std::fs::read_to_string(record).unwrap_or_default()
    }

    #[test]
    fn uninstalling_removes_the_service_that_starts_the_host_when_there_is_one() {
        let home = tempfile::tempdir().unwrap();
        assert_eq!(removed_in(home.path()), "stop --data-dir\n");

        let home = tempfile::tempdir().unwrap();
        let units = home.path().join(".config/systemd/user");
        std::fs::create_dir_all(&units).unwrap();
        std::fs::write(units.join("pinrail-host.service"), "").unwrap();
        assert_eq!(removed_in(home.path()), "service remove\nstop --data-dir\n");
    }
}
