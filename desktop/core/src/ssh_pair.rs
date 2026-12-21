//! Pairing this computer with a server over SSH: the server's host learns
//! this computer's public key, and the core the host's. SSH has proved who
//! the person is, so there is no code to compare.

use std::io;
use std::path::Path;

use pinrail_channel::{Keys, PublicKey};
use pinrail_host::pairing;

use crate::ssh_uninstall::{DATA, run};

/// This computer's key pair, in `<data dir>/device-key`, and whether it
/// was made now.
pub fn device_keys(data_dir: &Path) -> io::Result<(Keys, bool)> {
    pairing::keys(&data_dir.join("device-key"))
}

/// Held while the key pair is read or made, and the servers paired with
/// an earlier one forgotten.
static MAKING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// This computer's key pair for pairing with a server, made the first time
/// it is needed. Making it forgets the keys of the servers, which were
/// paired with none or with another, before anyone pairs with it.
pub(crate) fn pairing_keys(db: &crate::db::Db, data_dir: &Path) -> Result<Keys, String> {
    let _making = MAKING.lock().unwrap_or_else(|e| e.into_inner());
    let (keys, new) =
        device_keys(data_dir).map_err(|e| format!("this computer's key could not be read: {e}"))?;
    if new {
        db.forget_host_keys().map_err(|e| e.to_string())?;
    }
    Ok(keys)
}

/// This computer's public key, in hex, if it has one yet.
pub fn device_key(data_dir: &Path) -> Option<String> {
    // read only: a key made here would not undo the old one's pairings
    data_dir.join("device-key").exists().then(|| {
        device_keys(data_dir)
            .ok()
            .map(|(keys, _)| pairing::key_text(keys.public()))
    })?
}

/// What this computer is called, for the server's list of devices.
pub(crate) fn device_name() -> String {
    let name = if cfg!(target_os = "macos") {
        std::process::Command::new("/usr/sbin/scutil")
            .args(["--get", "ComputerName"])
            .output()
            .ok()
            .and_then(|out| String::from_utf8(out.stdout).ok())
    } else if cfg!(windows) {
        std::env::var("COMPUTERNAME").ok()
    } else {
        std::fs::read_to_string("/proc/sys/kernel/hostname").ok()
    };
    let name: String = name
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(100)
        .collect();
    if name.is_empty() {
        "Unnamed computer".into()
    } else {
        name
    }
}

/// Prints `paired=` and what `pinrail-host pair` answers.
fn script(device: &PublicKey, name: &str) -> String {
    format!(
        r#"{{
set -e
{DATA}
p=$("$HOME/{bin}/pinrail-host" pair --data-dir "$d" --device {device} --name '{name}')
echo "paired=$p"
}} </dev/null
"#,
        bin = crate::ssh_probe::BIN_DIR,
        device = pairing::key_text(device),
        name = name.replace('\'', r"'\''"),
    )
}

/// Pairs the device whose key is `device` with the host on the server at
/// `target`, and gives the host's public key, in hex.
pub async fn pair(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    device: &PublicKey,
) -> Result<String, String> {
    let script = script(device, &device_name());
    let answer = run(ssh, shared, target, &script, "paired=").await?;
    serde_json::from_str::<serde_json::Value>(&answer)
        .ok()
        .and_then(|answer| pairing::parse_key(answer["key"].as_str()?))
        .map(|key| pairing::key_text(&key))
        .ok_or_else(|| "The server's host gave no key.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn the_name_reaches_the_host_as_it_is() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join(crate::ssh_probe::BIN_DIR);
        std::fs::create_dir_all(&bin).unwrap();
        let host = bin.join("pinrail-host");
        // prints the argument after --name
        std::fs::write(&host, "#!/bin/sh\nprintf %s \"$7\"\n").unwrap();
        std::fs::set_permissions(&host, std::fs::Permissions::from_mode(0o755)).unwrap();
        let name = r#"Ann's "Mac" $HOME `id`; \ é"#;
        let out = std::process::Command::new("sh")
            .args(["-c", &script(&[1; 32], name)])
            .env("HOME", home.path())
            .output()
            .unwrap();
        assert_eq!(
            String::from_utf8_lossy(&out.stdout),
            format!("paired={name}\n")
        );
    }
}
