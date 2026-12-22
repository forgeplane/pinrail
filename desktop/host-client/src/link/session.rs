//! One connection's life: the hello, the subscription to the host's
//! events, and the reading and writing of its frames until it ends or a
//! better route replaces it.

use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::mpsc;

use super::connect::Established;
use super::supervisor::Failure::{self, Fatal, Retry};
use super::{Holder, HostError, HostEvent, HostLink, HostState, OnReply, Pending};
use crate::frame::{self, CONTROL_CHANNEL, Frame, kind};

/// Silence after which the connection counts as lost: the host pings every
/// 15 seconds.
const SILENCE: Duration = Duration::from_secs(45);
/// How long the hello may take.
pub(super) const HELLO_WITHIN: Duration = Duration::from_secs(10);
/// How long one write may take before the connection counts as stuck, as
/// when the host stops reading while it still pings.
const WRITE_WITHIN: Duration = Duration::from_secs(45);
/// How long the old connection of a move to a better route stays open for
/// the calls sent on it, until the host closes it for the new one.
const DRAIN_WITHIN: Duration = Duration::from_secs(15);

/// The frames waiting to be written: the usual ones, and the bulk ones of
/// uploads, written only while no usual frame waits, so that a keystroke
/// waits behind one bulk frame at most.
struct Queues {
    usual: mpsc::UnboundedSender<Frame>,
    bulk: mpsc::UnboundedSender<Frame>,
}

/// A connection that takes calls: the queues of its frames, the calls sent
/// on it that wait for their replies, and the terminal channels opened on
/// it, which all end with it.
pub(super) struct Connection {
    queues: Queues,
    pending: Mutex<HashMap<u64, Pending>>,
    channels: Mutex<HashMap<u32, mpsc::UnboundedSender<Frame>>>,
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

    /// Stops waiting for the reply to the call `id`, as when its caller
    /// went away.
    pub(super) fn forget(&self, id: u64) {
        self.pending().remove(&id);
    }

    /// Ends what is in flight on the connection: each call that waits for
    /// its reply ends as `Unknown`, and each channel closes.
    pub(super) fn close(&self) {
        let pending: Vec<Pending> = self.pending().drain().map(|(_, p)| p).collect();
        for pending in pending {
            let _ = pending.reply.send(Err(HostError::Unknown));
        }
        self.channels().clear();
    }

    /// Closes the channel `channel` opened on this connection.
    pub(super) fn close_channel(&self, channel: u32) {
        let _ = self.send(
            Frame {
                channel,
                kind: kind::CLOSE,
                payload: b"{}".to_vec(),
            },
            false,
        );
        self.channels().remove(&channel);
    }

    /// Passes a frame of a terminal channel on to where it goes.
    fn channel_frame(&self, frame: Frame) {
        let mut channels = self.channels();
        let closing = frame.kind == kind::CLOSE;
        let channel = frame.channel;
        if let Some(sink) = channels.get(&channel)
            && (sink.send(frame).is_err() || closing)
        {
            channels.remove(&channel);
        }
    }

    fn pending(&self) -> std::sync::MutexGuard<'_, HashMap<u64, Pending>> {
        self.pending.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn channels(&self) -> std::sync::MutexGuard<'_, HashMap<u32, mpsc::UnboundedSender<Frame>>> {
        self.channels.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// The events a connection's reader passes on, and the last it passed on.
/// The old connection of a move stops passing them on, and the new one
/// subscribes from the last.
struct Events {
    passing: bool,
    seen: u64,
}

/// Why the host closed a connection in a way that ends the link's tries.
#[derive(Clone)]
enum Held {
    TakenOver(Holder),
    Unpaired,
}

/// How a connection's serving ended.
enum Ending {
    /// The reader stopped, at the last event it read, for this reason.
    Read(String),
    /// The host refused the subscription to its events.
    Refused(HostError),
    /// A frame could not be written.
    Unwritable,
    /// A better route connected.
    Moved(Box<Established>),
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
        let written = tokio::time::timeout(WRITE_WITHIN, async {
            tokio::io::AsyncWriteExt::write_all(writer, &frame.encode()).await?;
            // flushed once no usual frame waits, which sends a compressed
            // link's batch, and a keystroke at once
            if usual.is_empty() {
                tokio::io::AsyncWriteExt::flush(writer).await?;
            }
            std::io::Result::Ok(())
        })
        .await;
        if !matches!(written, Ok(Ok(()))) {
            break;
        }
    }
}

/// Marks, while it lives, that a hello which takes the host over waits for
/// its answer.
struct Asking<'a>(Option<&'a std::sync::atomic::AtomicBool>);

impl<'a> Asking<'a> {
    fn new(flag: &'a std::sync::atomic::AtomicBool, take_over: bool) -> Self {
        Self(take_over.then(|| {
            flag.store(true, Ordering::SeqCst);
            flag
        }))
    }
}

impl Drop for Asking<'_> {
    fn drop(&mut self) {
        if let Some(flag) = self.0 {
            flag.store(false, Ordering::SeqCst);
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
        // asked for in this hello only, whether or not it goes through: a
        // later attempt leaves a computer that started using the host since
        let take_over = self.inner.take_over.swap(false, Ordering::SeqCst);
        let asking = Asking::new(&self.inner.asking, take_over);
        let hello = json!({"jsonrpc": "2.0", "id": 0, "method": "hello", "params": {
            "secret": secret,
            "client": self.inner.client,
            "link": self.inner.id,
            "generation": crate::GENERATION,
            "features": features,
            "name": self.inner.name,
            "take_over": take_over,
        }});
        frame::write(&mut writer, &Frame::json(&hello))
            .await
            .map_err(|e| Retry(e.to_string()))?;
        let answer = tokio::time::timeout(HELLO_WITHIN, frame::read(&mut reader))
            .await
            .map_err(|_| Retry("the host did not answer hello".to_string()))?
            .map_err(|e| Retry(e.to_string()))?
            .ok_or_else(|| Retry("the host refused the hello".to_string()))?;
        drop(asking);
        let hello: Value =
            serde_json::from_slice(&answer.payload).map_err(|e| Retry(e.to_string()))?;
        if hello["error"]["data"]["code"] == crate::IN_USE {
            return Err(Failure::TakenOver {
                reason: "another computer uses the host".to_string(),
                by: Holder::from_json(&hello["error"]["data"]["by"]),
                lost: false,
            });
        }
        let generation = hello["result"]["generation"].as_u64();
        if generation != Some(u64::from(crate::GENERATION)) {
            let reason = match generation {
                Some(theirs) => format!(
                    "the host speaks generation {theirs}, this app {}",
                    crate::GENERATION
                ),
                None => "the host did not say which generation it speaks".to_string(),
            };
            let newer = generation.map(|theirs| theirs > u64::from(crate::GENERATION));
            return Err(Fatal { reason, newer });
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
            channels: Mutex::default(),
        });
        *self
            .inner
            .connection
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(connection.clone());
        *self.inner.route.lock().unwrap_or_else(|e| e.into_inner()) = Some(route);
        self.moved();
        let mut write = tokio::spawn(async move {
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
            // numbered before it is ready, so that a ready link has its number
            let generation = link.inner.generation.fetch_add(1, Ordering::SeqCst) + 1;
            link.inner.state.send_replace(HostState::Ready {
                instance: ready_instance.clone(),
            });
            let _ = link.inner.events.send(HostEvent::Connected {
                instance: ready_instance,
                terminals: snapshot["terminals"].clone(),
                generation,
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
        let events = Arc::new(Mutex::new(Events {
            passing: true,
            seen: after.unwrap_or(0),
        }));
        let passing = events.clone();
        let reading = connection.clone();
        // why the host closed it, when that ends the link's tries
        let held = Arc::new(Mutex::new(None::<Held>));
        let holding = held.clone();
        let read = Box::pin(async move {
            loop {
                let frame = match tokio::time::timeout(SILENCE, frame::read(&mut reader)).await {
                    Err(_) => return "the host went silent".to_string(),
                    Ok(Ok(Some(frame))) => frame,
                    Ok(Ok(None)) => return "the host closed the connection".to_string(),
                    Ok(Err(error)) => return error.to_string(),
                };
                if frame.channel != CONTROL_CHANNEL {
                    reading.channel_frame(frame);
                    continue;
                }
                if frame.kind == kind::CLOSE {
                    let close = serde_json::from_slice::<Value>(&frame.payload).unwrap_or_default();
                    if close["reason"] == crate::TAKEN_OVER {
                        *holding.lock().unwrap_or_else(|e| e.into_inner()) =
                            Some(Held::TakenOver(Holder::from_json(&close["by"])));
                        return "another computer took over the host".to_string();
                    }
                    if close["reason"] == crate::UNPAIRED {
                        *holding.lock().unwrap_or_else(|e| e.into_inner()) = Some(Held::Unpaired);
                        return "the host no longer lists this computer as paired".to_string();
                    }
                    let reason = String::from_utf8_lossy(&frame.payload).into_owned();
                    return format!("the host closed the connection: {reason}");
                }
                let Ok(message) = serde_json::from_slice::<Value>(&frame.payload) else {
                    continue;
                };
                if message.get("id").is_some() {
                    link.reply(&reading, &message);
                    continue;
                }
                // passed on under the lock, so that a move takes the last
                // event passed on
                let mut events = passing.lock().unwrap_or_else(|e| e.into_inner());
                if !events.passing {
                    continue;
                }
                if let Some(seq) = message["params"]["seq"].as_u64() {
                    events.seen = seq;
                }
                link.notification(message, &instance_for_events);
            }
        });
        let subscribed = async {
            match subscribe.await {
                Ok(_) => std::future::pending().await,
                Err(error) => error,
            }
        };
        let mut read = read;
        let ending = tokio::select! {
            reason = &mut read => Ending::Read(reason),
            error = subscribed => Ending::Refused(error),
            _ = &mut write => Ending::Unwritable,
            better = self.better_route(index) => Ending::Moved(Box::new(better)),
        };
        let reason = match ending {
            Ending::Moved(better) => {
                // the new connection takes the calls from now on, and the
                // events from the last one passed on
                self.inner.moving.store(true, Ordering::SeqCst);
                self.release(&connection);
                let seen = {
                    let mut events = events.lock().unwrap_or_else(|e| e.into_inner());
                    events.passing = false;
                    events.seen
                };
                *resume = Some((instance, seen));
                *next = Some(*better);
                // this one answers the calls sent on it, and stays open
                // until the host closes it for the new one, so that the
                // host never sees this link gone in between and fails the
                // requests it forwarded to it
                tokio::spawn(async move {
                    let _child = _child;
                    let _ = tokio::time::timeout(DRAIN_WITHIN, read).await;
                    write.abort();
                    connection.close();
                });
                return Ok("moving to a better route".to_string());
            }
            Ending::Read(reason) => reason,
            Ending::Refused(error) => format!("events.subscribe failed: {error}"),
            Ending::Unwritable => "the connection to the host could not be written to".to_string(),
        };
        write.abort();
        self.release(&connection);
        connection.close();
        let seen = events.lock().unwrap_or_else(|e| e.into_inner()).seen;
        *resume = Some((instance, seen));
        match held.lock().unwrap_or_else(|e| e.into_inner()).take() {
            Some(Held::TakenOver(by)) => {
                return Err(Failure::TakenOver {
                    reason,
                    by,
                    lost: true,
                });
            }
            Some(Held::Unpaired) => return Err(Failure::Unpaired(reason)),
            None => {}
        }
        if matches!(*self.inner.state.borrow(), HostState::Ready { .. }) {
            return Ok(reason);
        }
        Err(Retry(reason))
    }

    /// Stops taking calls on `connection`, if it still takes them.
    fn release(&self, connection: &Arc<Connection>) {
        let mut current = self
            .inner
            .connection
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if current.as_ref().is_some_and(|c| Arc::ptr_eq(c, connection)) {
            *current = None;
        }
    }

    /// A reply on channel 0, to a call sent on `connection`.
    fn reply(&self, connection: &Connection, message: &Value) {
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
                connection.channels().insert(channel as u32, sink);
            }
            let _ = pending.reply.send(outcome);
        }
    }

    /// A notification on channel 0, such as an event.
    fn notification(&self, message: Value, instance: &str) {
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
                            generation: link.generation(),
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
