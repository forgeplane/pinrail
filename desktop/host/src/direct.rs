//! Direct connections: the host listens on the addresses the person chose,
//! such as its Tailscale address, and takes connections from the devices
//! paired with it, through the encrypted channel. A device is checked
//! against the list of paired devices as it connects, and its connection
//! closes once it is no longer on the list.
//!
//! The host never listens on every address (`0.0.0.0` or `::`), reads
//! nothing from a connection before its handshake ends, and starts at most
//! [`crate::budget::HANDSHAKES_PER_SECOND`] handshakes a second.
//!
//! A device pairs by code on the same listener: while a code waits, the
//! host also takes the one device that proves the code's one-time secret.
//! That device sends its name, both sides show the six digits of
//! [`pinrail_channel::pairing_code`], and the device is paired only once
//! the person at the host has checked them and said yes.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pinrail_channel::{PairingSecret, PublicKey};
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tokio::sync::{Notify, oneshot};

use crate::frame::{Frame, FrameReader};

use crate::paths::Paths;

/// The port the host listens on unless the person chooses another.
pub const DEFAULT_PORT: u16 = 47620;

/// How long a pairing code works.
pub const PAIRING_FOR: Duration = Duration::from_secs(5 * 60);

/// How long the person at the host has to answer once a device has
/// presented the code.
pub const ANSWER_WITHIN: Duration = Duration::from_secs(2 * 60);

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
    /// is a single interface's, listed once.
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
    budget: Mutex<crate::budget::Budget>,
    /// The pairing code that waits for a device, if any.
    pairing: Mutex<Option<Pending>>,
}

/// A pairing code that no device has used yet.
struct Pending {
    secret: PairingSecret,
    until: Instant,
    found: oneshot::Sender<Request>,
}

/// A pairing code, from [`Direct::start_pairing`].
pub struct Pairing {
    pub secret: PairingSecret,
    /// When the code stops working.
    pub until: Instant,
    /// The device that used the code.
    pub found: oneshot::Receiver<Request>,
}

/// A device that proved a pairing code and asks to be paired.
#[derive(Debug)]
pub struct Request {
    pub device: PublicKey,
    pub name: String,
    /// The six digits the device shows too.
    pub code: String,
    answer: oneshot::Sender<bool>,
}

impl Request {
    /// Tells the device whether it was paired; pair it first.
    pub fn answer(self, paired: bool) {
        let _ = self.answer.send(paired);
    }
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
    pub fn new(paths: Paths) -> Arc<Self> {
        Arc::new(Self {
            paths,
            listeners: Mutex::default(),
            unavailable: Mutex::default(),
            changing: tokio::sync::Mutex::new(()),
            open: Mutex::default(),
            budget: Mutex::new(crate::budget::Budget::new()),
            pairing: Mutex::default(),
        })
    }

    fn pending(&self) -> std::sync::MutexGuard<'_, Option<Pending>> {
        self.pairing.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Makes a new pairing code, which replaces the one that waited, if
    /// any.
    pub fn start_pairing(&self) -> std::io::Result<Pairing> {
        let mut secret = [0u8; 32];
        getrandom::fill(&mut secret).map_err(|e| std::io::Error::other(e.to_string()))?;
        let until = Instant::now() + PAIRING_FOR;
        let (found, found_rx) = oneshot::channel();
        *self.pending() = Some(Pending {
            secret,
            until,
            found,
        });
        Ok(Pairing {
            secret,
            until,
            found: found_rx,
        })
    }

    /// The secret of the code that waits, while it works.
    fn pairing_secret(&self) -> Option<PairingSecret> {
        let pending = self.pending();
        pending
            .as_ref()
            .filter(|p| Instant::now() < p.until)
            .map(|p| p.secret)
    }

    /// Takes the code whose secret a device proved, so that no other
    /// device can use it.
    fn use_pairing(&self, secret: &PairingSecret) -> Option<oneshot::Sender<Request>> {
        let mut pending = self.pending();
        if pending
            .as_ref()
            .is_some_and(|p| p.secret == *secret && Instant::now() < p.until)
        {
            pending.take().map(|p| p.found)
        } else {
            None
        }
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
        let listening = self.replace(bound, unavailable, &accepted);
        if settings.addresses.is_empty() {
            let _ = std::fs::remove_file(self.file());
        } else {
            let text = settings.to_json().to_string();
            crate::write_private(&self.file(), text.as_bytes()).map_err(|e| e.to_string())?;
        }
        Ok(listening)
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
        let (bound, unavailable) = self.bind(&settings).await;
        self.replace(bound, unavailable, &accepted);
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

    async fn accept(
        self: Arc<Self>,
        listener: tokio::net::TcpListener,
        accepted: Arc<dyn Fn(Accepted) + Send + Sync>,
    ) {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            let allowed = self
                .budget
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take(Instant::now());
            if !allowed {
                continue;
            }
            let _ = stream.set_nodelay(true);
            let (direct, accepted) = (self.clone(), accepted.clone());
            tokio::spawn(async move {
                let Ok((keys, _)) = crate::pairing::keys(&direct.paths.host_key()) else {
                    return;
                };
                let paired = crate::pairing::devices(&direct.paths).unwrap_or_default();
                let secret = direct.pairing_secret();
                let (reader, writer) = stream.into_split();
                let channel = match pinrail_channel::accept_or_pair(
                    reader,
                    writer,
                    &keys,
                    |key| paired.iter().any(|d| d.key == *key),
                    secret.as_ref(),
                )
                .await
                {
                    Ok(pinrail_channel::Accepted::Paired(channel)) => channel,
                    Ok(pinrail_channel::Accepted::Pairing(channel)) => {
                        if let Some(found) = secret.and_then(|s| direct.use_pairing(&s)) {
                            pair(channel, found).await;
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
    found: oneshot::Sender<Request>,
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
    let paired = match name {
        Some(name) => {
            let (answer, answered) = oneshot::channel();
            let request = Request {
                device: peer,
                name: name.trim().to_string(),
                code: pinrail_channel::pairing_code(&handshake_hash),
                answer,
            };
            found.send(request).is_ok()
                && matches!(
                    tokio::time::timeout(ANSWER_WITHIN, answered).await,
                    Ok(Ok(true))
                )
        }
        None => false,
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
