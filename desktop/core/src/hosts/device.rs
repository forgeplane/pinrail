//! This computer's key pair, which pairs it with a server's host, and its
//! name, which the server lists it by.

use std::io;
use std::path::Path;

use pinrail_channel::Keys;
use pinrail_host_client::pairing;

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
        pinrail_host_client::output::output_once_exited(
            std::process::Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]),
        )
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
