//! Pairing this computer with a server by code, without SSH. The person
//! runs `pinrail-host pair-code` on the server and pastes the link it
//! prints. This computer connects to the address in the link, proves the
//! link's one-time secret and sends its name. Both sides then show the same
//! six digits, and the server adds this computer to its paired devices
//! once the person there confirms them.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pinrail_channel::{Keys, Reader, Writer};
use pinrail_protocol::frame::{Frame, FrameReader};
use pinrail_protocol::pairing::Link;
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::watch;

/// How long reaching the server may take.
const CONNECT_WITHIN: Duration = Duration::from_secs(5);

/// How long the server's answer may take: the person there has
/// [`pinrail_protocol::pairing::ANSWER_WITHIN`], and the answer travels after.
const ANSWER_WITHIN: Duration =
    Duration::from_secs(pinrail_protocol::pairing::ANSWER_WITHIN.as_secs() + 15);

/// A pairing that waits for the person at the server to confirm the code.
pub struct Asking {
    /// The six digits this computer shows, as `123 456`.
    pub code: String,
    reader: FrameReader<Reader<OwnedReadHalf>>,
    /// Held open until the server answers.
    _writer: Writer<OwnedWriteHalf>,
}

/// What the server answers a pairing.
#[derive(Debug, PartialEq, Eq)]
pub struct Answer {
    pub paired: bool,
    /// The machine's name, which an older host does not send.
    pub hostname: Option<String>,
}

impl std::fmt::Debug for Asking {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Asking")
            .field("code", &self.code)
            .finish_non_exhaustive()
    }
}

/// Asks the server of `link` to pair this computer, `device`, named `name`.
pub async fn ask(link: &Link, device: &Keys, name: &str) -> Result<Asking, String> {
    let address = link.address;
    let stream = match tokio::time::timeout(CONNECT_WITHIN, TcpStream::connect(address)).await {
        Ok(Ok(stream)) => stream,
        Ok(Err(error)) => return Err(unreachable(&address, &error.to_string())),
        Err(_) => return Err(unreachable(&address, "it did not answer")),
    };
    let _ = stream.set_nodelay(true);
    let (reader, writer) = stream.into_split();
    let mut channel =
        pinrail_channel::connect_to_pair(reader, writer, device, &link.host, &link.secret)
            .await
            // the server answered, so a handshake cut short is a refusal:
            // a server closes the connection of a link it no longer takes
            .map_err(|error| match error {
                pinrail_channel::Error::TimedOut => unreachable(&address, "it did not answer"),
                _ => "The server refused the link. It works once, for 5 minutes: run \
                      pinrail-host pair-code there again for a new one."
                    .to_string(),
            })?;
    pinrail_protocol::frame::write(&mut channel.writer, &Frame::json(&json!({ "name": name })))
        .await
        .map_err(|error| unreachable(&address, &error.to_string()))?;
    Ok(Asking {
        code: pinrail_channel::pairing_code(&channel.handshake_hash),
        reader: FrameReader::new(channel.reader),
        _writer: channel.writer,
    })
}

impl Asking {
    /// Waits for the server's answer: whether the person there confirmed
    /// the code, and what the machine is called.
    pub async fn answer(mut self) -> Result<Answer, String> {
        let frame = match tokio::time::timeout(ANSWER_WITHIN, self.reader.next()).await {
            Ok(Ok(Some(frame))) => frame,
            Ok(_) => return Err("The server closed the connection before it answered.".into()),
            Err(_) => return Err("The server did not answer in time.".into()),
        };
        serde_json::from_slice::<Value>(&frame.payload)
            .ok()
            .and_then(|answer| {
                Some(Answer {
                    paired: answer["paired"].as_bool()?,
                    hostname: answer["name"].as_str().map(str::to_string),
                })
            })
            .ok_or_else(|| "The server's answer could not be read.".into())
    }
}

fn unreachable(address: &std::net::SocketAddr, why: &str) -> String {
    format!(
        "Pinrail could not reach the server at {address}: {why}. Check that the server is on \
         and that this computer can reach that address."
    )
}

/// How long an ended pairing is kept for the person to read.
const PAIRING_KEPT: Duration = Duration::from_secs(10 * 60);

/// Where a pairing by code stands.
#[derive(Debug, Clone)]
pub enum PairingState {
    /// Waiting for the person at the server, who sees the same code.
    Waiting { code: String },
    /// The person confirmed the code, and the server was added.
    Paired(crate::db::HostRow),
    /// The person at the server did not confirm the code.
    Refused,
    /// The pairing failed, as the message says.
    Failed(String),
}

/// A pairing by code under way.
struct Pairing {
    state: watch::Receiver<PairingState>,
    task: tokio::task::AbortHandle,
    /// Held while the server is added, and set once cancelled.
    deciding: Arc<Mutex<bool>>,
}

/// The pairings by code under way, by id.
#[derive(Default)]
pub(crate) struct Pairings(Mutex<HashMap<String, Pairing>>);

impl Pairings {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Pairing>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The state of the pairing `id`.
    pub fn state(&self, id: &str) -> Option<watch::Receiver<PairingState>> {
        self.lock().get(id).map(|p| p.state.clone())
    }

    /// Forgets the pairing `id`, and stops waiting for the server's answer
    /// if it has not come.
    pub fn forget(&self, id: &str) {
        if let Some(pairing) = self.lock().remove(id) {
            pairing.task.abort();
        }
    }

    /// Cancels the pairing `id`, unless it has ended, as when the server
    /// was added meanwhile. Gives whether it was cancelled, or none when
    /// there is no such pairing.
    pub fn cancel(&self, id: &str) -> Option<bool> {
        let pairing = self.lock().remove(id)?;
        let mut cancelled = pairing.deciding.lock().unwrap_or_else(|e| e.into_inner());
        if !matches!(*pairing.state.borrow(), PairingState::Waiting { .. }) {
            return Some(false);
        }
        *cancelled = true;
        pairing.task.abort();
        Some(true)
    }
}

/// A pairing that started: its id, the code this computer shows, and the
/// server's address.
pub(crate) struct Started {
    pub id: String,
    pub code: String,
    pub address: std::net::SocketAddr,
}

/// Why a pairing did not start.
pub(crate) enum StartError {
    /// The server cannot be added, as with a name or a key already taken.
    Host(crate::db::HostError),
    /// The server or this computer's key could not be reached.
    Unavailable(String),
}

/// Starts pairing with the server that `link` names, to add it as `name`,
/// the server's address by default. A server already added pairs again in
/// place, with its id and history. The server is added once the person
/// there confirms the code; follow it with [`Pairings::state`].
pub(crate) async fn start(
    app: &Arc<crate::Pinrail>,
    link: &Link,
    name: Option<String>,
) -> Result<Started, StartError> {
    use crate::db::HostError;
    let hosts = app.runtime().hosts();
    let key = pinrail_protocol::pairing::key_text(&link.host);
    let again = hosts
        .direct_host_with_key(&key)
        .map_err(|e| StartError::Host(HostError::Database(e)))?;
    let name = match &again {
        Some(host) => host.name.clone(),
        None => {
            let name = name.unwrap_or_else(|| link.address.ip().to_string());
            hosts
                .may_add_direct_host(&name, &key)
                .map_err(StartError::Host)?
        }
    };
    let device = super::device::pairing_keys(hosts, &app.config().data_dir)
        .map_err(StartError::Unavailable)?;
    let asking = ask(link, &device, &super::device::device_name())
        .await
        .map_err(StartError::Unavailable)?;
    let code = asking.code.clone();
    let id = crate::id::next_host_pairing();
    let (done, state) = watch::channel(PairingState::Waiting { code: code.clone() });
    let settings = pinrail_protocol::direct::Settings {
        addresses: vec![link.address.ip()],
        port: link.address.port(),
    };
    let deciding = Arc::new(Mutex::new(false));
    let (decided, ended_id, app_) = (deciding.clone(), id.clone(), app.clone());
    let task = tokio::spawn(async move {
        let app = app_;
        let answer = asking.answer().await;
        {
            // a cancel waits until the server is added, or not
            let cancelled = decided.lock().unwrap_or_else(|e| e.into_inner());
            if *cancelled {
                return;
            }
            let hosts = app.runtime().hosts();
            let add = || match &again {
                Some(host) => {
                    let paired = hosts.pair_direct_again(&host.id, &settings);
                    // the link starts again at the new address
                    app.runtime().unlink(&host.id);
                    paired.map_err(HostError::Database)
                }
                None => {
                    let added = hosts.add_direct_host(&name, &key, &settings);
                    if let Ok(host) = &added {
                        app.runtime().set_up_later(&host.id);
                    }
                    added
                }
            };
            // a server added by its address is named after its machine
            let named = |host: crate::db::HostRow, hostname: Option<String>| {
                let hostname = hostname?;
                hosts.name_host_after_machine(&host.id, &hostname).ok()?;
                hosts.host(&host.id).ok()?
            };
            let finished = match answer {
                Ok(Answer {
                    paired: true,
                    hostname,
                }) => match add() {
                    Ok(host) => PairingState::Paired(named(host.clone(), hostname).unwrap_or(host)),
                    Err(HostError::NameTaken(m) | HostError::KeyTaken(m)) => {
                        PairingState::Failed(m)
                    }
                    Err(other) => PairingState::Failed(format!("{other:?}")),
                },
                Ok(_) => PairingState::Refused,
                Err(message) => PairingState::Failed(message),
            };
            let _ = done.send(finished);
        }
        // an ended pairing that is never read is forgotten after a while
        tokio::time::sleep(PAIRING_KEPT).await;
        app.runtime().pairings().forget(&ended_id);
    });
    app.runtime().pairings().lock().insert(
        id.clone(),
        Pairing {
            state,
            task: task.abort_handle(),
            deciding,
        },
    );
    Ok(Started {
        id,
        code,
        address: link.address,
    })
}
