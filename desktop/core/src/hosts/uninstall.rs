//! Uninstalling Pinrail from a server: stopping the host there, and
//! deleting what [`crate::hosts::install`] and the host wrote.
//!
//! The agents are disconnected and their runs ended through the link
//! before this, while the host still answers. The scripts here run in the
//! person's login shell, as the host does, so that they find the same data
//! folder.

use std::path::Path;
use std::sync::Arc;

use pinrail_host_client::link::HostLink;
use serde_json::json;

use super::ssh::{DATA, run, run_powershell};
use crate::Pinrail;
use crate::error::Error;

/// Uninstalls Pinrail from the server `id` at `target`, connected through
/// `link`: disconnects its agents, stops its host, deletes Pinrail there,
/// and forgets the server's key, direct connection and devices. The server
/// and the sessions that ran on it stay listed. It goes on in a task of its
/// own, so that closing the window does not stop it halfway.
pub(crate) async fn uninstall(
    app: &Arc<Pinrail>,
    id: &str,
    target: &str,
    link: HostLink,
) -> Result<(), Error> {
    let (app, id, target) = (app.clone(), id.to_string(), target.to_string());
    tokio::spawn(async move {
        let stop = async {
            let sha = app.runtime().skill_sha();
            let agents = link
                .call("machine.agents", json!({ "sha": sha }))
                .await
                .map_err(|e| e.to_string())?;
            for agent in agents.as_array().into_iter().flatten() {
                if agent["found"] == true {
                    let params = json!({ "agent": agent["id"], "sha": sha });
                    link.call("machine.disconnect", params)
                        .await
                        .map_err(|e| format!("{}: {e}", agent["name"].as_str().unwrap_or("")))?;
                }
            }
            app.runtime().stop_host(&id).await?;
            // or it would start the host again
            app.runtime().unlink(&id);
            Ok(())
        };
        app.logins().uninstall(&id, &target, stop).await?;
        // the server's key went with its files
        let hosts = app.runtime().hosts();
        hosts.set_host_key(&id, None).map_err(Error::Database)?;
        hosts.set_host_direct(&id, None).map_err(Error::Database)?;
        hosts.set_host_devices(&id, &[]).map_err(Error::Database)
    })
    .await
    .map_err(|e| Error::Internal(e.to_string()))?
}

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
/// nothing else is in it, and a chat's stays when it is not empty: what an
/// agent made there is the person's.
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
rm -rf "$d/sessions"
if [ -d "$d/host" ]; then
  find "$d/host" -mindepth 1 -maxdepth 1 ! -name chats -exec rm -rf {{}} +
  if [ -d "$d/host/chats" ]; then
    find "$d/host/chats" -mindepth 1 -maxdepth 1 -type d -exec rmdir {{}} \; 2>/dev/null || true
    rmdir "$d/host/chats" 2>/dev/null || true
  fi
  rmdir "$d/host" 2>/dev/null || true
fi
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

/// The host's data folder on a Windows server, as `pinrail-host` finds
/// it, in `$d`.
pub(crate) const WINDOWS_DATA: &str = "$d = if ($env:PINRAIL_DATA_DIR) { $env:PINRAIL_DATA_DIR } \
     else { Join-Path $env:LOCALAPPDATA 'dev.pinrail.desktop' }";

/// [`app_script`], for a Windows server.
fn windows_app_script() -> String {
    format!(
        "{WINDOWS_DATA}\n\
         if (Test-Path -LiteralPath (Join-Path $d 'pinrail.db')) {{ 'app=yes' }} else {{ 'app=no' }}\n"
    )
}

/// [`remove_script`], for a Windows server: stops the host, then deletes
/// its files, the programs, and the copy of `pinrail.exe` in `~\.local\bin`
/// when it is the installed one. The folder stays on the user's `PATH`, as
/// `~/.local/bin` does on Linux. The task that starts the host and the
/// host's firewall rules go too, when an administrator uninstalls. The
/// host's processes can take a moment to let go of their files once it
/// stopped, so a folder still in use is deleted again for up to 15
/// seconds. The folders of chats that are not empty stay.
fn windows_remove_script() -> String {
    format!(
        r#"$ErrorActionPreference = 'Stop'
{WINDOWS_DATA}
$b = Join-Path $env:LOCALAPPDATA '{bin}'
$h = Join-Path $b 'pinrail-host.exe'
if (Test-Path -LiteralPath $h) {{
  # the task that starts the host when Windows starts, if one was installed
  if (Get-ScheduledTask -TaskName 'Pinrail host' -ErrorAction SilentlyContinue) {{
    & $h service remove --data-dir $d | ForEach-Object {{ [Console]::Error.WriteLine($_) }}
  }}
  & $h stop --data-dir $d | ForEach-Object {{ [Console]::Error.WriteLine($_) }}
  if ($LASTEXITCODE) {{ exit 1 }}
}}
$c = Join-Path $env:USERPROFILE '.local\bin\pinrail.exe'
$cli = Join-Path $b 'pinrail.exe'
if ((Test-Path -LiteralPath $c) -and (Test-Path -LiteralPath $cli) -and
    (Get-FileHash -LiteralPath $c).Hash -eq (Get-FileHash -LiteralPath $cli).Hash) {{
  Remove-Item -LiteralPath $c
}}
$s = Join-Path $d 'server.json'
if ((Test-Path -LiteralPath $s) -and (Select-String -LiteralPath $s -SimpleMatch '"forwarder":true' -Quiet)) {{
  Remove-Item -LiteralPath $s
}}
$o = Join-Path $d 'host'
$chats = Join-Path $o 'chats'
$gone = @(Get-ChildItem -LiteralPath $o -Force -ErrorAction SilentlyContinue |
  Where-Object {{ $_.Name -ne 'chats' }} | ForEach-Object {{ $_.FullName }})
foreach ($p in $gone + (Join-Path $d 'sessions') + $b) {{
  for ($i = 0; Test-Path -LiteralPath $p; $i++) {{
    try {{ Remove-Item -LiteralPath $p -Recurse -Force }}
    catch {{ if ($i -ge 15) {{ throw }}; Start-Sleep -Seconds 1 }}
  }}
}}
$empty = @(Get-ChildItem -LiteralPath $chats -Directory -Force -ErrorAction SilentlyContinue |
  ForEach-Object {{ $_.FullName }})
foreach ($p in $empty + $chats + $o + $d) {{
  if ((Test-Path -LiteralPath $p) -and -not (Get-ChildItem -LiteralPath $p -Force)) {{
    Remove-Item -LiteralPath $p
  }}
}}
Get-NetFirewallRule -DisplayName 'Pinrail host (TCP *)' -ErrorAction SilentlyContinue |
  Remove-NetFirewallRule -ErrorAction SilentlyContinue
'removed=1'
"#,
        bin = crate::hosts::ssh::WINDOWS_BIN_DIR
    )
}

/// Whether the Pinrail app keeps its data on the server at `target`, a
/// Windows one when `windows`.
pub async fn has_app(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    windows: bool,
) -> Result<bool, String> {
    let out = if windows {
        run_powershell(ssh, shared, target, &windows_app_script(), "app=").await?
    } else {
        run(ssh, shared, target, &app_script(), "app=").await?
    };
    Ok(out == "yes")
}

/// Stops the host on the server at `target`, a Windows one when `windows`,
/// and deletes Pinrail there.
pub async fn remove(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    windows: bool,
) -> Result<(), String> {
    let removed = if windows {
        run_powershell(ssh, shared, target, &windows_remove_script(), "removed=").await
    } else {
        run(ssh, shared, target, &remove_script(), "removed=").await
    };
    removed.map(|_| ())
}

#[cfg(test)]
mod windows_tests {
    use super::*;

    #[test]
    fn the_windows_scripts_have_no_control_characters_but_newlines() {
        for script in [windows_app_script(), windows_remove_script()] {
            let found: Vec<_> = script
                .lines()
                .filter(|line| line.chars().any(char::is_control))
                .collect();
            assert!(found.is_empty(), "{found:?}");
        }
        assert!(windows_remove_script().contains(r"'.local\bin\pinrail.exe'"));
    }

    #[cfg(windows)]
    #[test]
    fn uninstalling_from_windows_keeps_the_files_agents_made_in_chats() {
        let home = tempfile::tempdir().unwrap();
        let data = home.path().join("dev.pinrail.desktop");
        let host = data.join("host");
        std::fs::create_dir_all(host.join("chats/ses_1")).unwrap();
        std::fs::create_dir_all(host.join("chats/ses_2")).unwrap();
        std::fs::create_dir_all(host.join("bin")).unwrap();
        std::fs::write(host.join("host.json"), "{}").unwrap();
        let made = host.join("chats/ses_1/plan.md");
        std::fs::write(&made, "plan").unwrap();
        // all but the firewall, which is the computer's own
        let whole = windows_remove_script();
        let files = whole.split("Get-NetFirewallRule").next().unwrap();
        let script = home.path().join("remove.ps1");
        std::fs::write(&script, files).unwrap();
        let remove = || {
            let out = std::process::Command::new("powershell")
                .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
                .arg(&script)
                .env("LOCALAPPDATA", home.path())
                .env("USERPROFILE", home.path())
                .env_remove("PINRAIL_DATA_DIR")
                .output()
                .unwrap();
            assert!(out.status.success(), "{out:?}");
        };
        remove();
        assert_eq!(std::fs::read_to_string(&made).unwrap(), "plan");
        assert!(!host.join("chats/ses_2").exists());
        assert!(!host.join("bin").exists() && !host.join("host.json").exists());

        // with no file in a chat, nothing stays
        std::fs::remove_file(&made).unwrap();
        remove();
        assert!(!data.exists());
    }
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

    #[test]
    fn uninstalling_keeps_the_files_agents_made_in_chats() {
        let home = tempfile::tempdir().unwrap();
        let data = home.path().join(".local/share/pinrail");
        let made = data.join("host/chats/ses_1/notes/plan.md");
        std::fs::create_dir_all(made.parent().unwrap()).unwrap();
        std::fs::write(&made, "plan").unwrap();
        std::fs::create_dir_all(data.join("host/chats/ses_2")).unwrap();
        std::fs::create_dir_all(data.join("host/bin")).unwrap();
        std::fs::write(data.join("host/host.json"), "{}").unwrap();
        removed_in(home.path());
        assert_eq!(std::fs::read_to_string(&made).unwrap(), "plan");
        let left = |folder: &str| -> Vec<_> {
            let inside = std::fs::read_dir(data.join(folder)).unwrap();
            inside.map(|e| e.unwrap().file_name()).collect()
        };
        assert_eq!(left("host"), ["chats"]);
        assert_eq!(left("host/chats"), ["ses_1"]);

        // with no file in a chat, nothing stays
        std::fs::remove_dir_all(data.join("host/chats/ses_1/notes")).unwrap();
        removed_in(home.path());
        assert!(!data.exists());
    }
}
