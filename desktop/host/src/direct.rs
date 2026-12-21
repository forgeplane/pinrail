//! Direct connections: the host listens on the addresses the person chose,
//! such as its Tailscale address, and takes connections from the devices
//! paired with it, through the encrypted channel. A device is checked
//! against the list of paired devices as it connects, and its connection
//! closes once it is no longer on the list.
//!
//! The host never listens on every address (`0.0.0.0` or `::`), and reads
//! nothing from a connection but its handshake until the handshake ends. Each source
//! address may start [`crate::budget::PER_SOURCE_PER_SECOND`] handshakes a
//! second, all of them together [`crate::budget::TOTAL_PER_SECOND`], and a
//! limited number may be in progress at once.
//!
//! A device pairs by code on the same listener: while a code waits, the
//! host also takes the one device that proves the code's one-time secret.
//! That device sends its name, both sides show the six digits of
//! [`pinrail_channel::pairing_code`], and the device is paired only once
//! the person at the host has checked them and said yes, as
//! [`crate::code_pairing`] keeps track of.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pinrail_channel::PublicKey;
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tokio::sync::Notify;

use crate::frame::{Frame, FrameReader};

use crate::paths::Paths;

/// The port the host listens on unless the person chooses another.
pub const DEFAULT_PORT: u16 = 47620;

/// How long a device that proved the code has to send its name.
const NAME_WITHIN: Duration = Duration::from_secs(10);

/// What the host listens on, as `host/direct.json` keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    pub addresses: Vec<IpAddr>,
    pub port: u16,
}

impl Settings {
    /// The settings in a `host.direct` call or `direct.json`. Each address
    /// is a specific one, not `0.0.0.0` or `::`, and is listed once.
    pub fn from_json(value: &Value) -> Result<Self, String> {
        let addresses = value["addresses"]
            .as_array()
            .ok_or("addresses must be a list")?
            .iter()
            .map(|a| {
                let ip: IpAddr = a
                    .as_str()
                    .and_then(|a| a.parse().ok())
                    .ok_or_else(|| format!("{a} is not an IP address"))?;
                if ip.is_unspecified() {
                    return Err(format!("{ip} would listen on every address"));
                }
                Ok(ip)
            })
            .collect::<Result<Vec<_>, String>>()?;
        if let Some(ip) = addresses
            .iter()
            .enumerate()
            .find_map(|(i, ip)| addresses[..i].contains(ip).then_some(ip))
        {
            return Err(format!("{ip} is listed twice"));
        }
        let port = match &value["port"] {
            Value::Null => DEFAULT_PORT,
            port => port
                .as_u64()
                .and_then(|p| u16::try_from(p).ok())
                .filter(|p| *p >= 1024)
                .ok_or("port must be a number from 1024 to 65535")?,
        };
        Ok(Self { addresses, port })
    }

    pub fn to_json(&self) -> Value {
        json!({"addresses": self.addresses, "port": self.port})
    }
}

/// An address to listen on, with its new listener, or none when it is
/// listened on already.
type Bound = (SocketAddr, Option<tokio::net::TcpListener>);

/// The host's listeners and the direct connections they took.
pub struct Direct {
    paths: Paths,
    listeners: Mutex<Vec<(SocketAddr, tokio::task::JoinHandle<()>)>>,
    /// The kept addresses that could not be listened on, and why, until a
    /// retry succeeds.
    unavailable: Mutex<Vec<(SocketAddr, String)>>,
    /// Held while the listeners change, so that changes run one at a time.
    changing: tokio::sync::Mutex<()>,
    /// Each open direct connection's device, and how to close it.
    open: Mutex<HashMap<u64, (PublicKey, Arc<Notify>)>>,
    budget: crate::budget::Budget,
    /// The host's key pair, read once.
    keys: std::sync::OnceLock<pinrail_channel::Keys>,
    /// The paired devices, and the state of their file when it was read.
    devices: Mutex<Option<ReadDevices>>,
    /// The pairing by code, which a device that proves the code joins.
    pairing: Arc<crate::code_pairing::CodePairing>,
}

/// How long the listener waits after an error accepting a connection.
const ACCEPT_ERROR_WAIT: std::time::Duration = std::time::Duration::from_millis(100);

/// When a file was last changed, and its length: a file written again
/// differs in one of them.
type FileState = (std::time::SystemTime, u64);

/// The paired devices as read, with the state of their file then.
type ReadDevices = (Option<FileState>, Arc<Vec<crate::pairing::Device>>);

fn file_state(path: &std::path::Path) -> Option<FileState> {
    let metadata = std::fs::metadata(path).ok()?;
    Some((metadata.modified().ok()?, metadata.len()))
}

/// A direct connection that passed its handshake, for the host to serve.
pub struct Accepted {
    pub reader: pinrail_channel::Reader<tokio::net::tcp::OwnedReadHalf>,
    pub writer: pinrail_channel::Writer<tokio::net::tcp::OwnedWriteHalf>,
    /// Notified when the device is removed, to close the connection.
    pub closing: Arc<Notify>,
    /// Takes the connection off the list of open ones when dropped.
    pub open: Open,
}

/// An open direct connection, while it is held.
pub struct Open {
    direct: Arc<Direct>,
    id: u64,
}

impl Drop for Open {
    fn drop(&mut self) {
        self.direct.open().remove(&self.id);
    }
}

impl Direct {
    pub fn new(paths: Paths, pairing: Arc<crate::code_pairing::CodePairing>) -> Arc<Self> {
        Arc::new(Self {
            paths,
            listeners: Mutex::default(),
            unavailable: Mutex::default(),
            changing: tokio::sync::Mutex::new(()),
            open: Mutex::default(),
            budget: crate::budget::Budget::new(),
            keys: std::sync::OnceLock::new(),
            devices: Mutex::default(),
            pairing,
        })
    }

    fn open(&self) -> std::sync::MutexGuard<'_, HashMap<u64, (PublicKey, Arc<Notify>)>> {
        self.open.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn file(&self) -> std::path::PathBuf {
        self.paths.host_dir.join("direct.json")
    }

    /// The settings kept from the last time they were changed, if any.
    pub fn kept(&self) -> Option<Settings> {
        let text = std::fs::read(self.file()).ok()?;
        Settings::from_json(&serde_json::from_slice(&text).ok()?).ok()
    }

    /// Listens on the addresses `settings` names, stops listening on the
    /// others, and keeps `settings` for the next start. Connections already
    /// open stay open, so that the one that asked gets its answer. An
    /// address listed for the first time must be listened on now, or
    /// nothing changes. An address kept from before that cannot be listened
    /// on, such as one whose interface is not up yet, is retried by
    /// [`Direct::retry`]. `accepted` serves each connection that passes its
    /// handshake. Gives the addresses listened on.
    pub async fn listen(
        self: &Arc<Self>,
        settings: &Settings,
        accepted: Arc<dyn Fn(Accepted) + Send + Sync>,
    ) -> Result<Vec<SocketAddr>, String> {
        let _changing = self.changing.lock().await;
        let before = self.kept();
        let kept = |address: &SocketAddr| {
            before
                .as_ref()
                .is_some_and(|b| b.port == address.port() && b.addresses.contains(&address.ip()))
        };
        let (bound, unavailable) = self.bind(settings).await;
        if let Some((address, error)) = unavailable.iter().find(|(a, _)| !kept(a)) {
            return Err(format!("{address}: {error}"));
        }
        // kept first, so that a restart listens as the host does now
        if settings.addresses.is_empty() {
            match std::fs::remove_file(self.file()) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
                _ => {}
            }
        } else {
            let text = settings.to_json().to_string();
            crate::write_private(&self.file(), text.as_bytes()).map_err(|e| e.to_string())?;
        }
        Ok(self.replace(bound, unavailable, &accepted))
    }

    /// Listens on the addresses `settings` names as well as on those
    /// listened on, without keeping them: for a computer to check that it
    /// can reach them before they replace the others. Each must be listened
    /// on now, or nothing changes. Gives the addresses listened on.
    pub async fn add(
        self: &Arc<Self>,
        settings: &Settings,
        accepted: Arc<dyn Fn(Accepted) + Send + Sync>,
    ) -> Result<Vec<SocketAddr>, String> {
        let _changing = self.changing.lock().await;
        let (bound, unavailable) = self.bind(settings).await;
        if let Some((address, error)) = unavailable.first() {
            return Err(format!("{address}: {error}"));
        }
        let mut listeners = self.listeners.lock().unwrap_or_else(|e| e.into_inner());
        for (address, listener) in bound {
            if let Some(listener) = listener {
                let task = tokio::spawn(self.clone().accept(listener, accepted.clone()));
                listeners.push((address, task));
            }
        }
        Ok(listeners.iter().map(|(a, _)| *a).collect())
    }

    /// Listens on the kept addresses that could not be listened on before,
    /// if they can be now.
    pub async fn retry(self: &Arc<Self>, accepted: Arc<dyn Fn(Accepted) + Send + Sync>) {
        let _changing = self.changing.lock().await;
        if self.unavailable().is_empty() {
            return;
        }
        let Some(settings) = self.kept() else {
            return;
        };
        // adds them, and leaves the others, such as a pairing code's
        let (bound, unavailable) = self.bind(&settings).await;
        let mut listeners = self.listeners.lock().unwrap_or_else(|e| e.into_inner());
        for (address, listener) in bound {
            if let Some(listener) = listener {
                let task = tokio::spawn(self.clone().accept(listener, accepted.clone()));
                listeners.push((address, task));
            }
        }
        *self.unavailable.lock().unwrap_or_else(|e| e.into_inner()) = unavailable;
    }

    /// Binds each address of `settings` that is not listened on yet. Gives
    /// each address with its new listener, or none when it listens
    /// already, and the addresses that could not be bound, with why.
    async fn bind(&self, settings: &Settings) -> (Vec<Bound>, Vec<(SocketAddr, String)>) {
        let listening = self.listening();
        let mut bound = Vec::new();
        let mut unavailable = Vec::new();
        for ip in &settings.addresses {
            let address = SocketAddr::new(*ip, settings.port);
            if listening.contains(&address) {
                bound.push((address, None));
                continue;
            }
            match tokio::net::TcpListener::bind(address).await {
                Ok(listener) => bound.push((address, Some(listener))),
                Err(error) => unavailable.push((address, error.to_string())),
            }
        }
        (bound, unavailable)
    }

    /// Serves the new listeners of `bound`, keeps its old ones, and stops
    /// every other listener. Gives the addresses listened on.
    fn replace(
        self: &Arc<Self>,
        bound: Vec<Bound>,
        unavailable: Vec<(SocketAddr, String)>,
        accepted: &Arc<dyn Fn(Accepted) + Send + Sync>,
    ) -> Vec<SocketAddr> {
        let mut listeners = self.listeners.lock().unwrap_or_else(|e| e.into_inner());
        let mut old = std::mem::take(&mut *listeners);
        for (address, listener) in bound {
            match listener {
                Some(listener) => {
                    let task = tokio::spawn(self.clone().accept(listener, accepted.clone()));
                    listeners.push((address, task));
                }
                // changes run one at a time, so the listener is still there
                None => {
                    if let Some(i) = old.iter().position(|(a, _)| *a == address) {
                        listeners.push(old.remove(i));
                    }
                }
            }
        }
        for (_, task) in old {
            task.abort();
        }
        *self.unavailable.lock().unwrap_or_else(|e| e.into_inner()) = unavailable;
        listeners.iter().map(|(a, _)| *a).collect()
    }

    /// The kept addresses that could not be listened on, and why.
    pub fn unavailable(&self) -> Vec<(SocketAddr, String)> {
        self.unavailable
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Whether the person chose addresses to listen on, whether or not
    /// they can be listened on now.
    pub fn wanted(&self) -> bool {
        self.kept().is_some_and(|k| !k.addresses.is_empty())
    }

    /// The addresses listened on.
    pub fn listening(&self) -> Vec<SocketAddr> {
        let listeners = self.listeners.lock().unwrap_or_else(|e| e.into_inner());
        listeners.iter().map(|(a, _)| *a).collect()
    }

    /// Closes the direct connections of the devices no longer paired.
    pub fn sweep(&self) {
        let Ok(devices) = crate::pairing::devices(&self.paths) else {
            return;
        };
        for (device, closing) in self.open().values() {
            if !devices.iter().any(|d| d.key == *device) {
                closing.notify_one();
            }
        }
    }

    /// The host's key pair, read the first time it is needed.
    fn host_keys(&self) -> Option<pinrail_channel::Keys> {
        if let Some(keys) = self.keys.get() {
            return Some(keys.clone());
        }
        let (keys, _) = crate::pairing::keys(&self.paths.host_key()).ok()?;
        Some(self.keys.get_or_init(|| keys).clone())
    }

    /// The paired devices, read again when their file changed, as when
    /// `pinrail-host pair` or `unpair` wrote it.
    fn paired(&self) -> Arc<Vec<crate::pairing::Device>> {
        let now = file_state(&self.paths.devices());
        let mut devices = self.devices.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((state, devices)) = devices.as_ref()
            && *state == now
            && now.is_some()
        {
            return devices.clone();
        }
        let read = Arc::new(crate::pairing::devices(&self.paths).unwrap_or_default());
        *devices = Some((now, read.clone()));
        read
    }

    async fn accept(
        self: Arc<Self>,
        listener: tokio::net::TcpListener,
        accepted: Arc<dyn Fn(Accepted) + Send + Sync>,
    ) {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        loop {
            let (stream, source) = match listener.accept().await {
                Ok(accepted) => accepted,
                // such as too many open files: waits, rather than spin
                Err(_) => {
                    tokio::time::sleep(ACCEPT_ERROR_WAIT).await;
                    continue;
                }
            };
            let Some(permit) = self.budget.take(source.ip(), Instant::now()) else {
                continue;
            };
            let _ = stream.set_nodelay(true);
            let (direct, accepted) = (self.clone(), accepted.clone());
            tokio::spawn(async move {
                let Some(keys) = direct.host_keys() else {
                    return;
                };
                let paired = direct.paired();
                let secret = direct.pairing.secret();
                let (reader, writer) = stream.into_split();
                let shaken = pinrail_channel::accept_or_pair(
                    reader,
                    writer,
                    &keys,
                    |key| paired.iter().any(|d| d.key == *key),
                    secret.as_ref(),
                )
                .await;
                drop(permit);
                let channel = match shaken {
                    Ok(pinrail_channel::Accepted::Paired(channel)) => channel,
                    Ok(pinrail_channel::Accepted::Pairing(channel)) => {
                        if let Some(claim) = secret.and_then(|s| direct.pairing.claim(&s)) {
                            pair(channel, claim).await;
                        }
                        return;
                    }
                    Err(_) => return,
                };
                let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let closing = Arc::new(Notify::new());
                direct.open().insert(id, (channel.peer, closing.clone()));
                // removed while it shook hands
                direct.sweep();
                accepted(Accepted {
                    reader: channel.reader,
                    writer: channel.writer,
                    closing,
                    open: Open { direct, id },
                });
            });
        }
    }
}

/// Pairs the device on `channel`, which proved the code, if the person at
/// the host says yes: it sends its name as `{"name": …}`, and is answered
/// `{"paired": true}` or `{"paired": false}`.
async fn pair(
    channel: pinrail_channel::Channel<
        tokio::net::tcp::OwnedReadHalf,
        tokio::net::tcp::OwnedWriteHalf,
    >,
    claim: crate::code_pairing::Claim,
) {
    let pinrail_channel::Channel {
        reader,
        mut writer,
        peer,
        handshake_hash,
    } = channel;
    let mut reader = FrameReader::new(reader);
    let Ok(Ok(Some(first))) = tokio::time::timeout(NAME_WITHIN, reader.next()).await else {
        return;
    };
    let name = serde_json::from_slice::<Value>(&first.payload)
        .ok()
        .and_then(|hello| hello["name"].as_str().map(str::to_string))
        .filter(|name| crate::pairing::valid_name(name));
    let Some(name) = name else {
        let _ = crate::frame::write(&mut writer, &Frame::json(&json!({ "paired": false }))).await;
        return;
    };
    let asked = claim.ask(crate::code_pairing::Request {
        device: peer,
        name: name.trim().to_string(),
        code: pinrail_channel::pairing_code(&handshake_hash),
    });
    // the device sends nothing more, so its connection ending means it
    // left: the pairing then ends, and a later yes pairs nothing
    let left = async { while let Ok(Some(_)) = reader.next().await {} };
    let paired = tokio::select! {
        paired = asked => paired,
        () = left => return,
    };
    let _ = crate::frame::write(&mut writer, &Frame::json(&json!({ "paired": paired }))).await;
    let _ = writer.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_list_each_address_once() {
        let twice = json!({"addresses": ["100.90.1.2", "10.0.0.2", "100.90.1.2"]});
        assert_eq!(
            Settings::from_json(&twice),
            Err("100.90.1.2 is listed twice".to_string())
        );
    }

    #[test]
    fn settings_never_listen_on_every_address() {
        let ok = Settings::from_json(&json!({"addresses": ["100.90.142.95", "fd7a::1"]})).unwrap();
        assert_eq!(ok.port, DEFAULT_PORT);
        assert_eq!(Settings::from_json(&ok.to_json()).unwrap(), ok);
        for bad in [
            json!({"addresses": ["0.0.0.0"]}),
            json!({"addresses": ["::"]}),
            json!({"addresses": ["box.tail1234.ts.net"]}),
            json!({"addresses": ["127.0.0.1"], "port": 80}),
            json!({}),
        ] {
            assert!(Settings::from_json(&bad).is_err(), "{bad}");
        }
    }
}
