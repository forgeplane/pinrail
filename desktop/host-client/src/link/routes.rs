//! The choice among a link's routes: the race of [`Connector::Routes`],
//! and the move back to the first route once it connects again.

use std::time::Duration;

use super::connect::{Established, Unreached, establish};
use super::{Connector, HostLink};

/// How long after the first route the others start, so that a route that
/// works wins without waiting, and the others are not held up for long
/// when it does not.
const RACE_DELAY: Duration = Duration::from_millis(500);
/// How often a link on another route tries the first again.
const BETTER_EVERY: Duration = Duration::from_secs(60);

impl HostLink {
    /// The first of `routes` to connect, as [`Connector::Routes`] says,
    /// and the reasons of all when none does.
    pub(super) async fn race(&self, routes: &[Connector]) -> Result<Established, Unreached> {
        let network = crate::network::watch().borrow().clone();
        let first = self
            .inner
            .won
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&network)
            .copied()
            .filter(|&i| i < routes.len())
            .unwrap_or(0);
        let mut tries = tokio::task::JoinSet::new();
        let start = |tries: &mut tokio::task::JoinSet<_>, i: usize| {
            let route = routes[i].clone();
            tries.spawn(async move { (i, establish(&route).await) });
        };
        start(&mut tries, first);
        let mut waiting: Vec<usize> = (0..routes.len()).filter(|&i| i != first).collect();
        let others = tokio::time::sleep(RACE_DELAY);
        tokio::pin!(others);
        let mut failures = Vec::new();
        loop {
            tokio::select! {
                () = &mut others, if !waiting.is_empty() => {
                    for i in waiting.drain(..) {
                        start(&mut tries, i);
                    }
                }
                Some(joined) = tries.join_next() => {
                    match joined {
                        Ok((i, Ok(mut established))) => {
                            established.index = Some(i);
                            self.inner
                                .won
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .insert(network, i);
                            return Ok(established);
                        }
                        Ok((_, Err(unreached))) => failures.push(unreached),
                        Err(error) => failures.push(Unreached::from(error.to_string())),
                    }
                    // none left to wait for: start the others now
                    if tries.is_empty() {
                        for i in waiting.drain(..) {
                            start(&mut tries, i);
                        }
                    }
                }
                else => return Err(Unreached::all(failures)),
            }
        }
    }

    /// A connection on the first route, once one connects, for a link on
    /// another: tried every [`BETTER_EVERY`] and when told to look again.
    pub(super) async fn better_route(&self, index: Option<usize>) -> Established {
        let (Connector::Routes(routes), Some(index)) = (&self.inner.connector, index) else {
            return std::future::pending().await;
        };
        if index == 0 {
            return std::future::pending().await;
        }
        loop {
            tokio::select! {
                () = tokio::time::sleep(BETTER_EVERY) => {}
                () = self.inner.look_again.notified() => {}
            }
            if let Ok(mut established) = establish(&routes[0]).await {
                established.index = Some(0);
                let network = crate::network::watch().borrow().clone();
                self.inner
                    .won
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(network, 0);
                return established;
            }
        }
    }
}
