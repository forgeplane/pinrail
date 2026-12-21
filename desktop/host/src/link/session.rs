//! One connection's life: the hello, the subscription to the host's
//! events, and the reading and writing of its frames until it ends or a
//! better route replaces it.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::mpsc;

use super::connect::Established;
use super::supervisor::Failure::{self, Fatal, Retry};
use super::{HostError, HostEvent, HostLink, HostState, OnReply, Pending};
use crate::frame::{self, CONTROL_CHANNEL, Frame, kind};

/// Silence after which the connection counts as lost: the host pings every
/// 15 seconds.
const SILENCE: Duration = Duration::from_secs(45);
/// How long the hello may take.
pub(super) const HELLO_WITHIN: Duration = Duration::from_secs(10);
/// How long a move to a better route waits for the calls in flight.
const DRAIN_WITHIN: Duration = Duration::from_secs(2);

/// The frames waiting to be written: the usual ones, and the bulk ones of
/// uploads, written only while no usual frame waits, so that a keystroke
/// waits behind one bulk frame at most.
struct Queues {
    usual: mpsc::UnboundedSender<Frame>,
    bulk: mpsc::UnboundedSender<Frame>,
}

/// A connection that takes calls: the queues of its frames, and the calls
/// sent on it that wait for their replies, which end with it.
pub(super) struct Connection {
    queues: Queues,
    pending: Mutex<HashMap<u64, Pending>>,
}

impl Connection {
    /// Queues `frame`, as a bulk frame when `bulk` says so.
    pub(super) fn send(&self, frame: Frame, bulk: bool) -> Result<(), HostError> {
        let queue = if bulk {
            &self.queues.bulk
        } else {
            &self.queues.usual
        };
        queue.send(frame).map_err(|_| HostError::Offline)
    }

    /// Sends the call `id` in `frame`, to be answered through `pending`.
    /// Gives `pending` back when the connection has closed.
    pub(super) fn call(
        &self,
        id: u64,
        pending: Pending,
        frame: Frame,
        bulk: bool,
    ) -> Result<(), Pending> {
        // waiting before it is sent, so that its reply finds it
        self.pending().insert(id, pending);
        if self.send(frame, bulk).is_ok() {
            return Ok(());
        }
        Err(self.pending().remove(&id).expect("inserted above"))
    }

    /// Ends each call that waits for its reply as `Unknown`.
    pub(super) fn fail_pending(&self) {
        let pending: Vec<Pending> = self.pending().drain().map(|(_, p)| p).collect();
        for pending in pending {
            let _ = pending.reply.send(Err(HostError::Unknown));
        }
    }

    fn pending(&self) -> std::sync::MutexGuard<'_, HashMap<u64, Pending>> {
        self.pending.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Writes the frames of both queues to `writer`, each usual frame before
/// any bulk frame waiting with it, until the queues close or a write fails.
async fn write_frames<W: tokio::io::AsyncWrite + Unpin>(
    writer: &mut W,
    usual: &mut mpsc::UnboundedReceiver<Frame>,
    bulk: &mut mpsc::UnboundedReceiver<Frame>,
) {
    let (mut usual_open, mut bulk_open) = (true, true);
    while usual_open || bulk_open {
        let frame = tokio::select! {
            biased;
            frame = usual.recv(), if usual_open => frame.or_else(|| {
                usual_open = false;
                None
            }),
            frame = bulk.recv(), if bulk_open => frame.or_else(|| {
                bulk_open = false;
                None
            }),
        };
        let Some(frame) = frame else { continue };
        if tokio::io::AsyncWriteExt::write_all(writer, &frame.encode())
            .await
            .is_err()
        {
            break;
        }
        // flushed once no usual frame waits, which sends a compressed
        // link's batch, and a keystroke at once
        if usual.is_empty() && tokio::io::AsyncWriteExt::flush(writer).await.is_err() {
            break;
        }
    }
}

impl HostLink {
    /// Says hello on a connection, then serves it until it ends, or until
    /// a better route connects, which it leaves in `next`.
    pub(super) async fn serve(
        &self,
        established: Established,
        resume: &mut Option<(String, u64)>,
        next: &mut Option<Established>,
    ) -> Result<String, Failure> {
        let Established {
            mut reader,
            mut writer,
            secret,
            route,
            index,
            _child,
        } = established;

        let features: &[&str] = if self.inner.compress {
            &[crate::compress::FEATURE]
        } else {
            &[]
        };
        let hello = json!({"jsonrpc": "2.0", "id": 0, "method": "hello", "params": {
            "secret": secret,
            "client": self.inner.client,
            "generation": crate::GENERATION,
            "features": features,
        }});
        frame::write(&mut writer, &Frame::json(&hello))
            .await
            .map_err(|e| Retry(e.to_string()))?;
        let answer = tokio::time::timeout(HELLO_WITHIN, frame::read(&mut reader))
            .await
            .map_err(|_| Retry("the host did not answer hello".to_string()))?
            .map_err(|e| Retry(e.to_string()))?
            .ok_or_else(|| Retry("the host refused the hello".to_string()))?;
        let hello: Value =
            serde_json::from_slice(&answer.payload).map_err(|e| Retry(e.to_string()))?;
        let generation = hello["result"]["generation"].as_u64();
        if generation != Some(u64::from(crate::GENERATION)) {
            return Err(Fatal(format!(
                "the host speaks generation {generation:?}, this app {}",
                crate::GENERATION
            )));
        }
        let instance = hello["result"]["instance"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let (mut reader, mut writer): (crate::compress::Reader, crate::compress::Writer) =
            if self.inner.compress && crate::compress::listed(&hello["result"]) {
                (
                    crate::compress::reader(reader),
                    crate::compress::writer(writer),
                )
            } else {
                (Box::new(reader), Box::new(writer))
            };

        let (usual, mut outgoing) = mpsc::unbounded_channel::<Frame>();
        let (bulk, mut outgoing_bulk) = mpsc::unbounded_channel::<Frame>();
        let connection = Arc::new(Connection {
            queues: Queues { usual, bulk },
            pending: Mutex::default(),
        });
        *self
            .inner
            .connection
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(connection.clone());
        *self.inner.route.lock().unwrap_or_else(|e| e.into_inner()) = Some(route);
        self.moved();
        let write = tokio::spawn(async move {
            write_frames(&mut writer, &mut outgoing, &mut outgoing_bulk).await;
        });

        // subscribe, resuming when the host is the same instance
        let after = resume
            .as_ref()
            .filter(|(i, _)| *i == instance)
            .map(|(_, seq)| *seq);
        // announced by the reader as it reads the reply, so before the
        // events the host replays after it
        let link = self.clone();
        let ready_instance = instance.clone();
        let announce: OnReply = Box::new(move |snapshot: &Value| {
            link.inner.state.send_replace(HostState::Ready {
                instance: ready_instance.clone(),
            });
            let _ = link.inner.events.send(HostEvent::Connected {
                instance: ready_instance,
                terminals: snapshot["terminals"].clone(),
            });
        });
        let subscribe = self.request_with(
            "events.subscribe",
            json!({"after": after, "instance": instance}),
            None,
            Some(announce),
        );
        let link = self.clone();
        let instance_for_events = instance.clone();
        // the last event read, also for a move, which drops the reading
        let seen = Arc::new(AtomicU64::new(after.unwrap_or(0)));
        let seen_by_reader = seen.clone();
        let reading = connection.clone();
        let read = async move {
            let mut last_seq = after.unwrap_or(0);
            loop {
                let frame = match tokio::time::timeout(SILENCE, frame::read(&mut reader)).await {
                    Err(_) => return (last_seq, "the host went silent".to_string()),
                    Ok(Ok(Some(frame))) => frame,
                    Ok(Ok(None)) => {
                        return (last_seq, "the host closed the connection".to_string());
                    }
                    Ok(Err(error)) => return (last_seq, error.to_string()),
                };
                if frame.channel != CONTROL_CHANNEL {
                    link.channel_frame(frame);
                    continue;
                }
                if frame.kind == kind::CLOSE {
                    let reason = String::from_utf8_lossy(&frame.payload).into_owned();
                    return (
                        last_seq,
                        format!("the host closed the connection: {reason}"),
                    );
                }
                let Ok(message) = serde_json::from_slice::<Value>(&frame.payload) else {
                    continue;
                };
                if let Some(seq) = message["params"]["seq"].as_u64() {
                    last_seq = seq;
                    seen_by_reader.store(seq, Ordering::Relaxed);
                }
                link.control_message(&reading, message, &instance_for_events);
            }
        };
        let subscribed = async {
            let _ = subscribe.await;
            std::future::pending::<()>().await
        };
        let better = async {
            let better = self.better_route(index).await;
            // the calls in flight get their replies on this connection
            Self::drained(&connection, DRAIN_WITHIN).await;
            better
        };
        tokio::pin!(read);
        let (last_seq, reason) = tokio::select! {
            ended = &mut read => ended,
            () = subscribed => unreachable!(),
            better = better => {
                *next = Some(better);
                // what was read up to now; the rest of this connection is dropped
                let last_seq = seen.load(Ordering::Relaxed);
                (last_seq, "moving to a better route".to_string())
            }
        };
        write.abort();
        *resume = Some((instance, last_seq));
        if matches!(*self.inner.state.borrow(), HostState::Ready { .. }) {
            return Ok(reason);
        }
        Err(Retry(reason))
    }

    /// A reply or a notification on channel 0.
    fn control_message(&self, connection: &Connection, message: Value, instance: &str) {
        if let Some(id) = message["id"].as_u64() {
            let Some(pending) = connection.pending().remove(&id) else {
                return;
            };
            let outcome = match message.get("error") {
                Some(error) => Err(HostError::Refused {
                    code: error["data"]["code"].as_str().unwrap_or("").to_string(),
                    message: error["message"].as_str().unwrap_or("").to_string(),
                }),
                None => Ok(message["result"].clone()),
            };
            if let (Ok(result), Some(on_reply)) = (&outcome, pending.on_reply) {
                on_reply(result);
            }
            if let (Ok(result), Some(sink)) = (&outcome, pending.channel)
                && let Some(channel) = result["channel"].as_u64()
            {
                self.inner
                    .channels
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(channel as u32, sink);
            }
            let _ = pending.reply.send(outcome);
            return;
        }
        let method = message["method"].as_str().unwrap_or("").to_string();
        match method.as_str() {
            "ping" => {}
            // too many events went unread: subscribe again for a snapshot
            "missed" => {
                let link = self.clone();
                let instance = instance.to_string();
                tokio::spawn(async move {
                    if let Ok(snapshot) = link
                        .call("events.subscribe", json!({"instance": instance}))
                        .await
                    {
                        let _ = link.inner.events.send(HostEvent::Connected {
                            instance,
                            terminals: snapshot["terminals"].clone(),
                        });
                    }
                });
            }
            _ => {
                let _ = self.inner.events.send(HostEvent::Event {
                    method,
                    params: message["params"].clone(),
                });
            }
        }
    }

    fn channel_frame(&self, frame: Frame) {
        let mut channels = self
            .inner
            .channels
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let closing = frame.kind == kind::CLOSE;
        let channel = frame.channel;
        if let Some(sink) = channels.get(&channel)
            && (sink.send(frame).is_err() || closing)
        {
            channels.remove(&channel);
        }
    }

    /// Waits until no call on `connection` waits for its reply, for at
    /// most `within`.
    async fn drained(connection: &Connection, within: Duration) {
        let deadline = tokio::time::Instant::now() + within;
        while !connection.pending().is_empty() && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_usual_frame_is_written_before_the_bulk_frames_waiting_with_it() {
        let (usual, mut usual_rx) = mpsc::unbounded_channel();
        let (bulk, mut bulk_rx) = mpsc::unbounded_channel();
        let frame = |channel: u32| Frame {
            channel,
            kind: kind::DATA,
            payload: vec![0; 4096],
        };
        // an upload's pieces wait, then a keystroke comes
        for _ in 0..3 {
            bulk.send(frame(9)).unwrap();
        }
        usual.send(frame(1)).unwrap();
        drop((usual, bulk));
        let mut written = Vec::new();
        write_frames(&mut written, &mut usual_rx, &mut bulk_rx).await;
        let mut read = written.as_slice();
        let mut channels = Vec::new();
        while let Some(frame) = crate::frame::read_blocking(&mut read).unwrap() {
            channels.push(frame.channel);
        }
        assert_eq!(channels, [1, 9, 9, 9]);
    }
}
