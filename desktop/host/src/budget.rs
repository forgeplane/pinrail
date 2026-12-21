//! The handshake budget of the direct listeners. Each source address has
//! a budget of its own, so that one that sends too many handshakes does not
//! keep the paired devices out. A total budget and a limit on the
//! handshakes in progress bound the work of many addresses at once. A
//! handshake beyond a budget is refused before any work is done.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The handshakes one source address may start in a second, on average.
/// It may start this many at once after a quiet second.
pub const PER_SOURCE_PER_SECOND: u32 = 5;
/// The handshakes the host starts in a second from every address, on
/// average. It may start this many at once after a quiet second.
pub const TOTAL_PER_SECOND: u32 = 50;
/// The handshakes in progress from one source address.
pub const PER_SOURCE_IN_PROGRESS: u32 = 4;
/// The handshakes in progress from every address.
pub const TOTAL_IN_PROGRESS: u32 = 32;
/// How long an address that started no handshake is remembered.
const FORGET_AFTER: Duration = Duration::from_secs(60);

/// Refills at `rate` a second up to `rate`, and gives one at a time.
#[derive(Debug, Clone, Copy)]
struct Bucket {
    tokens: f64,
    at: Instant,
}

impl Bucket {
    fn full(rate: u32, now: Instant) -> Self {
        Self {
            tokens: f64::from(rate),
            at: now,
        }
    }

    fn refill(&mut self, rate: u32, now: Instant) {
        let rate = f64::from(rate);
        let elapsed = now.saturating_duration_since(self.at).as_secs_f64();
        self.tokens = (self.tokens + elapsed * rate).min(rate);
        self.at = now;
    }
}

/// One source address: its budget, and its handshakes in progress.
struct Source {
    bucket: Bucket,
    in_progress: u32,
}

#[derive(Default)]
struct State {
    total: Option<Bucket>,
    in_progress: u32,
    sources: HashMap<IpAddr, Source>,
}

/// The budgets of every source address, and of all of them.
#[derive(Clone, Default)]
pub(crate) struct Budget {
    state: Arc<Mutex<State>>,
}

/// A handshake under way, which gives its place back when dropped.
pub(crate) struct Permit {
    state: Arc<Mutex<State>>,
    source: IpAddr,
}

impl Drop for Permit {
    fn drop(&mut self) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.in_progress = state.in_progress.saturating_sub(1);
        if let Some(source) = state.sources.get_mut(&self.source) {
            source.in_progress = source.in_progress.saturating_sub(1);
        }
    }
}

impl Budget {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// A permit for one more handshake from `source` now, unless it is
    /// beyond a budget.
    pub(crate) fn take(&self, source: IpAddr, now: Instant) -> Option<Permit> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let state = &mut *state;
        if state.in_progress >= TOTAL_IN_PROGRESS {
            return None;
        }
        let total = state
            .total
            .get_or_insert_with(|| Bucket::full(TOTAL_PER_SECOND, now));
        total.refill(TOTAL_PER_SECOND, now);
        if state.sources.len() > 1024 {
            state.sources.retain(|_, s| {
                s.in_progress > 0 || now.saturating_duration_since(s.bucket.at) < FORGET_AFTER
            });
        }
        let source_state = state.sources.entry(source).or_insert_with(|| Source {
            bucket: Bucket::full(PER_SOURCE_PER_SECOND, now),
            in_progress: 0,
        });
        source_state.bucket.refill(PER_SOURCE_PER_SECOND, now);
        if source_state.in_progress >= PER_SOURCE_IN_PROGRESS
            || source_state.bucket.tokens < 1.0
            || total.tokens < 1.0
        {
            return None;
        }
        source_state.bucket.tokens -= 1.0;
        source_state.in_progress += 1;
        total.tokens -= 1.0;
        state.in_progress += 1;
        Some(Permit {
            state: self.state.clone(),
            source,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(last: u8) -> IpAddr {
        IpAddr::from([100, 64, 0, last])
    }

    #[test]
    fn one_source_beyond_its_budget_leaves_room_for_another() {
        let now = Instant::now();
        let budget = Budget::new();
        let mut permits = Vec::new();
        for _ in 0..30 {
            if let Some(permit) = budget.take(ip(1), now) {
                permits.push(permit);
            }
        }
        assert_eq!(permits.len(), PER_SOURCE_IN_PROGRESS as usize);
        assert!(budget.take(ip(2), now).is_some());
    }

    #[test]
    fn a_source_starts_its_rate_once_its_handshakes_end() {
        let start = Instant::now();
        let budget = Budget::new();
        let started = (0..30)
            .filter(|_| budget.take(ip(1), start).is_some())
            .count();
        assert_eq!(started, PER_SOURCE_PER_SECOND as usize);
        assert!(budget.take(ip(1), start).is_none());
        // a fifth of a second later, one more
        let later = start + Duration::from_millis(200);
        assert!(budget.take(ip(1), later).is_some());
        assert!(budget.take(ip(1), later).is_none());
    }

    #[test]
    fn many_sources_are_bounded_by_the_total() {
        let now = Instant::now();
        let budget = Budget::new();
        let mut permits = Vec::new();
        for last in 0..=255 {
            for _ in 0..PER_SOURCE_PER_SECOND {
                if let Some(permit) = budget.take(ip(last), now) {
                    permits.push(permit);
                }
            }
        }
        assert_eq!(permits.len(), TOTAL_IN_PROGRESS as usize);
        drop(permits);
        let mut started = TOTAL_IN_PROGRESS;
        for last in 0..=255 {
            started += u32::from(budget.take(ip(last), now).is_some());
        }
        assert_eq!(started, TOTAL_PER_SECOND);
    }
}
