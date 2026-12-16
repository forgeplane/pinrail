//! The host's events: notifications on channel 0 to the controller that
//! subscribed, each with a `seq` that increases within this host instance.

use std::collections::VecDeque;
use std::sync::Mutex;

use crate::frame::Frame;
use crate::log::Log;
use crate::outbox::Outbox;
use serde_json::{Value, json};

/// How many recent events a subscriber can resume from.
const RECENT: usize = 1024;

pub struct Events {
    inner: Mutex<Inner>,
    /// `host.log`, where a subscriber that falls behind is noted
    log: Option<Log>,
}

struct Inner {
    seq: u64,
    recent: VecDeque<(u64, Value)>,
    /// The subscribed connection's id and its outbox.
    subscriber: Option<(u64, Outbox)>,
}

impl Default for Events {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Inner {
                seq: 0,
                recent: VecDeque::new(),
                subscriber: None,
            }),
            log: None,
        }
    }
}

impl Events {
    /// The events, noting in `log` each subscriber that falls behind.
    pub fn logging_to(mut self, log: Log) -> Self {
        self.log = Some(log);
        self
    }

    /// Sends an event to the subscriber, if any, and keeps it for a
    /// subscriber that resumes.
    pub fn emit(&self, method: &str, mut params: Value) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.seq += 1;
        params["seq"] = json!(inner.seq);
        let message = json!({"jsonrpc": "2.0", "method": method, "params": params});
        if let Some((connection, out)) = &inner.subscriber
            && !out.event(&message)
        {
            // too many events wait unread: the subscriber is told, and
            // resubscribes for a new snapshot
            missed(out, inner.seq);
            if let Some(log) = &self.log {
                log.line(&format!("connection {connection} fell behind on events"));
            }
            inner.subscriber = None;
        }
        let seq = inner.seq;
        inner.recent.push_back((seq, message));
        if inner.recent.len() > RECENT {
            inner.recent.pop_front();
        }
    }

    /// Makes `out` the subscriber. Under the same lock as the events, so
    /// that none is lost or sent twice: queues the reply that `reply`
    /// builds from the current `seq`, then the kept events after `after`
    /// when the subscriber resumes this instance, or `missed` when some of
    /// them are no longer kept.
    pub fn subscribe(
        &self,
        connection: u64,
        out: &Outbox,
        after: Option<u64>,
        reply: impl FnOnce(u64) -> Value,
    ) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        out.reply(&reply(inner.seq));
        if let Some(after) = after {
            // events after `after` that are no longer kept: the subscriber
            // is told, and reconciles, rather than missing them silently
            let first = inner.recent.front().map_or(inner.seq + 1, |(seq, _)| *seq);
            if after < inner.seq && after.saturating_add(1) < first {
                missed(out, inner.seq);
                inner.subscriber = Some((connection, out.clone()));
                return;
            }
            for (_, message) in inner.recent.iter().filter(|(seq, _)| *seq > after) {
                if !out.event(message) {
                    missed(out, inner.seq);
                    return;
                }
            }
        }
        inner.subscriber = Some((connection, out.clone()));
    }

    /// Sends a notification to the subscriber, without a `seq` and
    /// without keeping it for one that resumes, as a request that must be
    /// answered once or not at all. Answers whether there was a subscriber
    /// to send it to.
    pub fn notify(&self, method: &str, params: Value) -> bool {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let message = json!({"jsonrpc": "2.0", "method": method, "params": params});
        let Some((_, out)) = &inner.subscriber else {
            return false;
        };
        out.reply(&message);
        true
    }

    /// Whether a connection is subscribed.
    pub fn subscribed(&self) -> bool {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .subscriber
            .is_some()
    }

    /// Ends the subscription of a connection that closed.
    pub fn unsubscribe(&self, connection: u64) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner
            .subscriber
            .as_ref()
            .is_some_and(|(id, _)| *id == connection)
        {
            inner.subscriber = None;
        }
    }
}

/// Tells a subscriber that it missed events, so it reconciles.
fn missed(out: &Outbox, seq: u64) {
    out.frame(Frame::json(
        &json!({"jsonrpc": "2.0", "method": "missed", "params": {"seq": seq}}),
    ));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The methods of what a subscription that resumes after `after` gets.
    async fn resumed(events: &Events, after: u64) -> Vec<String> {
        let (ours, mut theirs) = tokio::io::duplex(1 << 20);
        let (out, _writer) = Outbox::new(ours);
        events.subscribe(
            1,
            &out,
            Some(after),
            |seq| json!({"id": 1, "result": {"seq": seq}}),
        );
        drop(out);
        events.unsubscribe(1);
        let mut methods = Vec::new();
        while let Ok(Some(frame)) = crate::frame::read(&mut theirs).await {
            let message: Value = serde_json::from_slice(&frame.payload).unwrap();
            methods.push(message["method"].as_str().unwrap_or("reply").to_string());
        }
        methods
    }

    #[tokio::test]
    async fn a_subscriber_that_resumes_within_the_kept_events_gets_them() {
        let events = Events::default();
        for _ in 0..3 {
            events.emit("bell", json!({"terminal": "t"}));
        }
        assert_eq!(resumed(&events, 1).await, ["reply", "bell", "bell"]);
    }

    #[tokio::test]
    async fn a_subscriber_that_resumes_from_before_the_kept_events_is_told_it_missed_some() {
        let events = Events::default();
        for _ in 0..RECENT + 10 {
            events.emit("bell", json!({"terminal": "t"}));
        }
        assert_eq!(resumed(&events, 3).await, ["reply", "missed"]);
    }
}
