//! The keys of this machine's host and of the devices paired with it. A
//! paired device may connect without SSH, through the encrypted channel of
//! `pinrail-channel`, with the authority that SSH access has.

use std::fs::{self, OpenOptions};
use std::io;
use std::path::Path;

use pinrail_channel::{Keys, PublicKey};
use serde_json::{Value, json};

use crate::paths::Paths;

/// The longest name of a device.
const MAX_NAME: usize = 100;

/// A device paired with the host.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Device {
    pub key: PublicKey,
    pub name: String,
    pub paired_at: String,
}

/// A key as files and the command line write it: 64 hexadecimal digits.
pub fn key_text(key: &[u8; 32]) -> String {
    key.iter().map(|b| format!("{b:02x}")).collect()
}

/// The key `text` writes, if it is one.
pub fn parse_key(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut key = [0; 32];
    for (byte, at) in key.iter_mut().zip((0..).step_by(2)) {
        *byte = u8::from_str_radix(&text[at..at + 2], 16).ok()?;
    }
    Some(key)
}

/// The key pair kept at `path`, readable by its owner only, and whether it
/// was made now because there was none. A file that holds no key is an
/// error, and is left as it is.
pub fn keys(path: &Path) -> io::Result<(Keys, bool)> {
    match fs::read_to_string(path) {
        Ok(text) => parse_key(text.trim())
            .map(|private| (Keys::from_private(private), false))
            .ok_or_else(|| invalid(path, "holds no key")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let keys = Keys::generate()?;
            crate::write_private(path, key_text(keys.private()).as_bytes())?;
            Ok((keys, true))
        }
        Err(error) => Err(error),
    }
}

/// Adds the device whose key is `device` to those paired with the host, or
/// renames it, and gives the host's public key, made if there is none.
pub fn pair(paths: &Paths, device: &PublicKey, name: &str) -> io::Result<PublicKey> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME || name.chars().any(char::is_control) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("a device's name has 1 to {MAX_NAME} characters, on one line"),
        ));
    }
    paths.create_host_dir()?;
    // two devices that pair at once are both kept
    let lock = crate::private(
        OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false),
    )
    .open(paths.devices_lock())?;
    lock.lock()?;
    let (host, _) = keys(&paths.host_key())?;
    let mut devices = devices(paths)?;
    match devices.iter_mut().find(|d| d.key == *device) {
        Some(known) => known.name = name.to_string(),
        None => devices.push(Device {
            key: *device,
            name: name.to_string(),
            paired_at: crate::now(),
        }),
    }
    let devices: Vec<Value> = devices
        .iter()
        .map(|d| json!({"key": key_text(&d.key), "name": d.name, "paired_at": d.paired_at}))
        .collect();
    let file = serde_json::to_vec_pretty(&json!({ "devices": devices }))?;
    crate::write_private(&paths.devices(), &file)?;
    Ok(*host.public())
}

/// The devices paired with the host, in the order they were paired.
pub fn devices(paths: &Paths) -> io::Result<Vec<Device>> {
    let path = paths.devices();
    let text = match fs::read(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let file: Value = serde_json::from_slice(&text)?;
    let device = |d: &Value| {
        Some(Device {
            key: parse_key(d["key"].as_str()?)?,
            name: d["name"].as_str()?.to_string(),
            paired_at: d["paired_at"].as_str()?.to_string(),
        })
    };
    file["devices"]
        .as_array()
        .and_then(|devices| devices.iter().map(device).collect())
        .ok_or_else(|| invalid(&path, "does not list devices"))
}

fn invalid(path: &Path, what: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!("{} {what}", path.display()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths() -> (tempfile::TempDir, Paths) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        (dir, paths)
    }

    #[test]
    fn a_key_is_made_once_and_kept_privately() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("key");
        let (made, new) = keys(&path).unwrap();
        assert!(new);
        let (read, new) = keys(&path).unwrap();
        assert!(!new);
        assert_eq!(read.private(), made.private());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        // a damaged key is not replaced, which would undo every pairing
        fs::write(&path, "damaged").unwrap();
        assert!(keys(&path).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "damaged");
    }

    #[test]
    fn devices_are_added_once_and_renamed() {
        let (_dir, paths) = paths();
        assert_eq!(devices(&paths).unwrap(), []);
        let host = pair(&paths, &[1; 32], "MacBook").unwrap();
        assert_eq!(pair(&paths, &[2; 32], "Studio").unwrap(), host);
        assert_eq!(pair(&paths, &[1; 32], " Laptop ").unwrap(), host);
        let found: Vec<_> = devices(&paths)
            .unwrap()
            .into_iter()
            .map(|d| (d.key, d.name))
            .collect();
        assert_eq!(
            found,
            [([1; 32], "Laptop".into()), ([2; 32], "Studio".into())]
        );
        assert!(pair(&paths, &[3; 32], "two\nlines").is_err());
    }

    #[test]
    fn devices_that_pair_at_once_are_all_kept() {
        let (_dir, paths) = paths();
        let hosts: Vec<PublicKey> = std::thread::scope(|scope| {
            let pairing: Vec<_> = (0..8)
                .map(|i| {
                    let paths = &paths;
                    scope.spawn(move || pair(paths, &[i; 32], "device").unwrap())
                })
                .collect();
            pairing.into_iter().map(|p| p.join().unwrap()).collect()
        });
        assert!(hosts.iter().all(|h| *h == hosts[0]));
        assert_eq!(devices(&paths).unwrap().len(), 8);
    }

    #[test]
    fn only_64_hexadecimal_digits_are_a_key() {
        assert_eq!(parse_key(&key_text(&[171; 32])), Some([171; 32]));
        for text in ["", "ab", &"g".repeat(64), &"é".repeat(32)] {
            assert_eq!(parse_key(text), None, "{text}");
        }
    }
}
