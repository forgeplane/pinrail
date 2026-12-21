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
/// error, and is left as it is. Of callers that find no key at once, one
/// makes it and the others read it.
pub fn keys(path: &Path) -> io::Result<(Keys, bool)> {
    match fs::read_to_string(path) {
        Ok(text) => parse_key(text.trim())
            .map(|private| (Keys::from_private(private), false))
            .ok_or_else(|| invalid(path, "holds no key")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let keys = Keys::generate()?;
            if crate::create_private(path, key_text(keys.private()).as_bytes())? {
                Ok((keys, true))
            } else {
                self::keys(path)
            }
        }
        Err(error) => Err(error),
    }
}

/// The host's public key at `path`, in hex, or `None` while it has none.
/// Unlike [`keys`], it makes no key.
pub fn public_key(path: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(text) => parse_key(text.trim())
            .map(|private| Some(key_text(Keys::from_private(private).public())))
            .ok_or_else(|| invalid(path, "holds no key")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// What a device needs to pair with a host by code: where the host
/// listens, its key, and the code's one-time secret. The host prints it as
/// `pinrail://pair?address=…&port=…&host=…&secret=…`, with the key and the
/// secret in unpadded URL-safe base64.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    pub address: std::net::SocketAddr,
    pub host: PublicKey,
    pub secret: pinrail_channel::PairingSecret,
}

const LINK_START: &str = "pinrail://pair?";

impl std::fmt::Display for Link {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        write!(
            f,
            "{LINK_START}address={}&port={}&host={}&secret={}",
            self.address.ip(),
            self.address.port(),
            b64.encode(self.host),
            b64.encode(self.secret)
        )
    }
}

impl std::str::FromStr for Link {
    type Err = String;

    /// Reads a link that [`Link`]'s `Display` wrote, with spaces around it
    /// and the fields in any order.
    fn from_str(text: &str) -> Result<Self, String> {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let invalid = || "this is not a Pinrail pairing link".to_string();
        let query = text.trim().strip_prefix(LINK_START).ok_or_else(invalid)?;
        let (mut ip, mut port, mut host, mut secret) = (None, None, None, None);
        for field in query.split('&') {
            let (name, value) = field.split_once('=').ok_or_else(invalid)?;
            let key = || -> Option<[u8; 32]> { b64.decode(value).ok()?.try_into().ok() };
            match name {
                "address" => ip = value.parse::<std::net::IpAddr>().ok(),
                "port" => port = value.parse::<u16>().ok(),
                "host" => host = key(),
                "secret" => secret = key(),
                _ => {}
            }
        }
        match (ip, port, host, secret) {
            (Some(ip), Some(port), Some(host), Some(secret)) => Ok(Link {
                address: std::net::SocketAddr::new(ip, port),
                host,
                secret,
            }),
            _ => Err("the pairing link is incomplete: copy all of it".to_string()),
        }
    }
}

/// Whether `name`, without the spaces around it, may name a device: 1 to
/// 100 characters, on one line.
pub fn valid_name(name: &str) -> bool {
    let name = name.trim();
    !name.is_empty() && name.chars().count() <= MAX_NAME && !name.chars().any(char::is_control)
}

/// Adds the device whose key is `device` to those paired with the host, or
/// renames it, and gives the host's public key, made if there is none.
pub fn pair(paths: &Paths, device: &PublicKey, name: &str) -> io::Result<PublicKey> {
    let name = name.trim();
    if !valid_name(name) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("a device's name has 1 to {MAX_NAME} characters, on one line"),
        ));
    }
    let _lock = lock(paths)?;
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
    write(paths, &devices)?;
    Ok(*host.public())
}

/// Removes the device whose key is `device` from those paired with the
/// host, if it is one of them, and gives the devices left. The host takes
/// no more connections from it.
pub fn unpair(paths: &Paths, device: &PublicKey) -> io::Result<Vec<Device>> {
    let _lock = lock(paths)?;
    let mut devices = devices(paths)?;
    let before = devices.len();
    devices.retain(|d| d.key != *device);
    if devices.len() != before {
        write(paths, &devices)?;
    }
    Ok(devices)
}

/// Holds the list of devices until the file is dropped, so that of two
/// changes at once neither is lost.
fn lock(paths: &Paths) -> io::Result<fs::File> {
    paths.create_host_dir()?;
    let lock = crate::private(
        OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false),
    )
    .open(paths.devices_lock())?;
    lock.lock()?;
    Ok(lock)
}

fn write(paths: &Paths, devices: &[Device]) -> io::Result<()> {
    let file = serde_json::to_vec_pretty(&to_json(devices))?;
    crate::write_private(&paths.devices(), &file)
}

/// The devices as the file and the host's methods give them.
pub fn to_json(devices: &[Device]) -> Value {
    let devices: Vec<Value> = devices
        .iter()
        .map(|d| json!({"key": key_text(&d.key), "name": d.name, "paired_at": d.paired_at}))
        .collect();
    json!({ "devices": devices })
}

/// Reads what [`to_json`] gives.
pub fn from_json(value: &Value) -> Option<Vec<Device>> {
    let device = |d: &Value| {
        Some(Device {
            key: parse_key(d["key"].as_str()?)?,
            name: d["name"].as_str()?.to_string(),
            paired_at: d["paired_at"].as_str()?.to_string(),
        })
    };
    value["devices"].as_array()?.iter().map(device).collect()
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
    from_json(&file).ok_or_else(|| invalid(&path, "does not list devices"))
}

fn invalid(path: &Path, what: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!("{} {what}", path.display()),
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn keys_made_at_once_are_one_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("device-key");
        let made: Vec<(String, bool)> = std::thread::scope(|scope| {
            let tries: Vec<_> = (0..16)
                .map(|_| {
                    scope.spawn(|| {
                        let (keys, new) = super::keys(&path).unwrap();
                        (super::key_text(keys.public()), new)
                    })
                })
                .collect();
            tries.into_iter().map(|t| t.join().unwrap()).collect()
        });
        assert!(made.iter().all(|(key, _)| *key == made[0].0), "{made:?}");
        assert_eq!(made.iter().filter(|(_, new)| *new).count(), 1, "{made:?}");
    }

    #[test]
    fn private_files_written_at_once_are_each_written_whole() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::thread::scope(|scope| {
            let writes: Vec<_> = (0..16)
                .map(|i| {
                    let path = &path;
                    scope
                        .spawn(move || crate::write_private(path, format!("{i:0>1000}").as_bytes()))
                })
                .collect();
            for write in writes {
                write.join().unwrap().unwrap();
            }
        });
        assert_eq!(std::fs::read_to_string(&path).unwrap().len(), 1000);
        let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().collect();
        assert_eq!(left.len(), 1, "{left:?}");
    }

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
    fn a_device_is_removed_and_the_others_stay() {
        let (_dir, paths) = paths();
        assert_eq!(unpair(&paths, &[1; 32]).unwrap(), []);
        let host = pair(&paths, &[1; 32], "MacBook").unwrap();
        pair(&paths, &[2; 32], "Studio").unwrap();
        let left = unpair(&paths, &[1; 32]).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].name, "Studio");
        assert_eq!(devices(&paths).unwrap(), left);
        // the host keeps its key, which the others know it by
        assert_eq!(pair(&paths, &[2; 32], "Studio").unwrap(), host);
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
    fn a_pairing_link_reads_back_as_it_was_written() {
        for address in ["100.90.142.95:47620", "[fd7a:115c:a1e0::1]:50000"] {
            let link = Link {
                address: address.parse().unwrap(),
                host: [171; 32],
                secret: [7; 32],
            };
            let text = link.to_string();
            assert!(text.starts_with("pinrail://pair?address="), "{text}");
            assert_eq!(format!("  {text}\n").parse::<Link>(), Ok(link));
        }
        assert!("https://pinrail.dev".parse::<Link>().is_err());
        let cut = "pinrail://pair?address=10.0.0.2&port=47620&host=q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s";
        assert!(cut.parse::<Link>().unwrap_err().contains("incomplete"));
    }

    #[test]
    fn only_64_hexadecimal_digits_are_a_key() {
        assert_eq!(parse_key(&key_text(&[171; 32])), Some([171; 32]));
        for text in ["", "ab", &"g".repeat(64), &"é".repeat(32)] {
            assert_eq!(parse_key(text), None, "{text}");
        }
    }
}
