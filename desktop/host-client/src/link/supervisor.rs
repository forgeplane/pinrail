//! The link's supervisor: it finds the host, serves each connection until
//! it ends or a better route replaces it, and reconnects with backoff,
//! until the link is stopped.

use std::sync::atomic::Ordering;
use std::time::Duration;

use super::connect::{Established, Unreached, establish};
use super::{Connector, Holder, HostEvent, HostLink, HostState};

/// The delays between attempts to reconnect, each with up to 20 % jitter;
/// the last repeats.
const BACKOFF: [u64; 7] = [1, 2, 4, 8, 16, 30, 60];
/// How many attempts in a row a host closes the handshake of before the
/// link says it may no longer list this computer as paired: one can also
/// be its limit on handshakes.
const REFUSED_IN_A_ROW: u32 = 3;

/// Why a connection ended.
pub(super) enum Failure {
    /// Try again after a while.
    Retry(String),
    /// The host speaks another generation of the protocol, a newer one
    /// when `newer`: trying again helps only once one side is upgraded.
    Fatal { reason: String, newer: Option<bool> },
    /// Another computer's link took the host over, or uses it: try again
    /// now and then, or when told to take it over. `lost` when it took the
    /// host from this link's connection.
    TakenOver {
        reason: String,
        by: Holder,
        lost: bool,
    },
    /// The host no longer lists this computer as paired: wait until told
    /// to reconnect.
    Unpaired(String),
}
use Failure::{Fatal, Retry, TakenOver, Unpaired};

/// What the link does next.
enum Phase {
    /// Find the host by the link's connector.
    Connect,
    /// Say hello on a connection and serve it: a new one, or one on a
    /// better route that connected while the last one still ran.
    Serve(Box<Established>),
    /// Wait before connecting again, after the connection ended for this
    /// reason.
    Wait(String),
    /// Wait until told to reconnect, or until the time given: the host
    /// speaks another generation of the protocol, another computer uses
    /// it, or it no longer lists this computer as paired.
    Held(Option<std::time::Duration>),
}

impl HostLink {
    /// Connects, serves each connection until it ends or a better route
    /// replaces it, and reconnects with backoff, until stopped.
    pub(super) async fn run(self) {
        let mut attempt = 0u32;
        // the attempts in a row whose handshake the host closed
        let mut refused = 0u32;
        let mut resume: Option<(String, u64)> = None;
        // the network, followed from the first wait until the host is
        // reached, so that a change during a try is not missed
        let mut network: Option<tokio::sync::watch::Receiver<Option<String>>> = None;
        let mut phase = Phase::Connect;
        'supervise: loop {
            phase = match phase {
                Phase::Connect => {
                    // an incompatible host, or one another computer uses,
                    // tried again stays so until it answers otherwise
                    let held = match *self.inner.state.borrow() {
                        HostState::Incompatible { .. } => true,
                        HostState::TakenOver { .. } => !self.inner.take_over.load(Ordering::SeqCst),
                        _ => false,
                    };
                    if !held {
                        self.inner.state.send_replace(HostState::Connecting);
                    }
                    tokio::select! {
                        () = self.inner.stop.notified() => break,
                        () = self.inner.reconnect.notified() => {
                            attempt = 0;
                            self.ended("the link starts again")
                        }
                        found = self.connect() => match found {
                            Ok(established) => {
                                refused = 0;
                                Phase::Serve(Box::new(established))
                            }
                            Err(unreached) => {
                                // a take-over asked for while the host
                                // could not be reached is not kept for later
                                self.inner.take_over.store(false, Ordering::SeqCst);
                                refused = if unreached.refused { refused + 1 } else { 0 };
                                self.ended(&unreached.reason)
                            }
                        },
                    }
                }
                Phase::Serve(established) => {
                    network = None;
                    let mut next = None;
                    let outcome = {
                        let serving = self.serve(*established, &mut resume, &mut next);
                        tokio::pin!(serving);
                        loop {
                            tokio::select! {
                                () = self.inner.stop.notified() => break 'supervise,
                                // an attempt whose hello takes the host over
                                // is the new connection asked for, as
                                // `take_over` asks for one
                                () = self.inner.reconnect.notified() => {
                                    if !self.inner.asking.load(Ordering::SeqCst) {
                                        attempt = 0;
                                        break Err(Retry("the link starts again".to_string()));
                                    }
                                }
                                outcome = &mut serving => break outcome,
                            }
                        }
                    };
                    match (outcome, next) {
                        // a better route: no delay, and no gap
                        (
                            Ok(reason)
                            | Err(
                                Retry(reason)
                                | Fatal { reason, .. }
                                | TakenOver { reason, .. }
                                | Unpaired(reason),
                            ),
                            Some(better),
                        ) => {
                            attempt = 0;
                            self.inner.moving.store(true, Ordering::SeqCst);
                            self.disconnected(&reason);
                            Phase::Serve(Box::new(better))
                        }
                        // a connection that was ready starts the delays again
                        (Ok(reason), None) => {
                            attempt = 0;
                            self.ended(&reason)
                        }
                        (Err(Retry(reason)), None) => self.ended(&reason),
                        (Err(Fatal { reason, newer }), None) => {
                            self.moved();
                            self.inner
                                .state
                                .send_replace(HostState::Incompatible { reason, newer });
                            let every = *self
                                .inner
                                .retry_incompatible
                                .lock()
                                .unwrap_or_else(|e| e.into_inner());
                            Phase::Held(Some(every))
                        }
                        (Err(TakenOver { reason, by, lost }), None) => {
                            self.moved();
                            self.disconnected(&reason);
                            // a host that was lost stays so while it is tried
                            // again and found in use
                            self.inner.state.send_modify(|state| {
                                let lost = lost
                                    || matches!(state, HostState::TakenOver { lost: true, .. });
                                *state = HostState::TakenOver { by, lost };
                            });
                            let every = *self
                                .inner
                                .retry_in_use
                                .lock()
                                .unwrap_or_else(|e| e.into_inner());
                            Phase::Held(Some(every))
                        }
                        (Err(Unpaired(reason)), None) => {
                            self.moved();
                            self.disconnected(&reason);
                            self.inner.state.send_replace(HostState::Unpaired);
                            Phase::Held(None)
                        }
                    }
                }
                Phase::Wait(reason) => {
                    if network.is_none() && self.inner.connector.remote() {
                        network = Some(crate::network::watch());
                    }
                    let delay = backoff(attempt);
                    attempt += 1;
                    self.inner.state.send_replace(HostState::Reconnecting {
                        attempt,
                        next_in: delay.as_secs_f64(),
                        reason,
                        refused: refused >= REFUSED_IN_A_ROW,
                    });
                    tokio::select! {
                        () = self.inner.stop.notified() => break,
                        () = self.inner.reconnect.notified() => attempt = 0,
                        // the host may answer on the new network
                        () = changed(&mut network) => attempt = 0,
                        () = tokio::time::sleep(delay) => {}
                    }
                    Phase::Connect
                }
                // a host that no longer lists this computer as paired is not
                // retried until the link is told to; an incompatible host,
                // which may have been upgraded, and one another computer
                // uses, which it may have left, are also tried now and then
                Phase::Held(retry) => tokio::select! {
                    () = self.inner.stop.notified() => break,
                    () = self.inner.reconnect.notified() => {
                        attempt = 0;
                        Phase::Connect
                    }
                    () = async {
                        match retry {
                            Some(every) => tokio::time::sleep(every).await,
                            None => std::future::pending().await,
                        }
                    } => Phase::Connect,
                },
            };
        }
        self.moved();
        self.disconnected("the link stopped");
        self.inner.state.send_replace(HostState::Offline);
    }

    /// Finds the host by the link's connector, racing its routes when it
    /// has several.
    async fn connect(&self) -> Result<Established, Unreached> {
        match &self.inner.connector {
            Connector::Routes(routes) => self.race(routes).await,
            connector => establish(connector).await,
        }
    }

    /// Ends a connection, or an attempt at one, that ended for `reason`,
    /// and waits before the next.
    fn ended(&self, reason: &str) -> Phase {
        self.moved();
        self.disconnected(reason);
        Phase::Wait(reason.to_string())
    }

    /// Ends a move, so that the calls that waited for it go ahead or fail.
    pub(super) fn moved(&self) {
        self.inner.moving.store(false, Ordering::SeqCst);
        self.inner.writable.notify_waiters();
    }

    /// Ends what was in flight on the connection that takes calls, if a
    /// stop or a reconnect cut its serving short, and says the link
    /// disconnected.
    fn disconnected(&self, reason: &str) {
        let connection = self
            .inner
            .connection
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(connection) = connection {
            connection.close();
        }
        let _ = self.inner.events.send(HostEvent::Disconnected {
            reason: reason.to_string(),
        });
    }
}

/// Waits until the network changes, or for ever when it is not followed.
async fn changed(network: &mut Option<tokio::sync::watch::Receiver<Option<String>>>) {
    if let Some(network) = network
        && network.changed().await.is_ok()
    {
        return;
    }
    std::future::pending().await
}

/// The delay before attempt `attempt`, with up to 20 % jitter either way.
fn backoff(attempt: u32) -> Duration {
    let base = BACKOFF[(attempt as usize).min(BACKOFF.len() - 1)] as f64;
    let mut byte = [0u8; 1];
    getrandom::fill(&mut byte).expect("the operating system's random numbers");
    let jitter = (f64::from(byte[0]) / 255.0 - 0.5) * 0.4;
    Duration::from_secs_f64(base * (1.0 + jitter))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_backoff_grows_to_a_minute_with_jitter() {
        for (attempt, base) in [(0, 1.0), (3, 8.0), (6, 60.0), (40, 60.0)] {
            let delay = backoff(attempt).as_secs_f64();
            assert!(
                (base * 0.8..=base * 1.2).contains(&delay),
                "{attempt}: {delay}"
            );
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_link_that_waits_connects_at_once_when_the_network_changes() {
        let (keys, _) =
            crate::pairing::keys(&tempfile::tempdir().unwrap().path().join("device-key")).unwrap();
        // each connection is closed as it comes, so each try fails at once.
        // A port nobody listens on would not do: Windows takes 2 seconds to
        // refuse a connection
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { while listener.accept().await.is_ok() {} });
        let link = HostLink::start(
            Connector::Direct {
                addresses: vec![address],
                host: *keys.public(),
                device: keys,
            },
            "test",
        );
        let mut state = link.watch();
        // the third wait lasts more than 3 seconds
        state
            .wait_for(|s| matches!(s, HostState::Reconnecting { attempt: 3, .. }))
            .await
            .unwrap();
        crate::network::change_to("192.168.1.1%en0 100.78.11.44");
        let tried = tokio::time::timeout(
            Duration::from_secs(2),
            // the delays start again
            state.wait_for(|s| matches!(s, HostState::Reconnecting { attempt: 1, .. })),
        )
        .await;
        assert!(tried.is_ok(), "the link still waits: {:?}", link.state());
        link.stop();
    }
}
