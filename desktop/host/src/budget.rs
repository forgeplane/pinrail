//! The handshake budget of the direct listeners: handshakes start at a
//! steady rate, and those beyond it are refused before any work is done.

use std::time::Instant;

/// The most handshakes the host starts in a second, from every address.
pub const HANDSHAKES_PER_SECOND: u32 = 10;

/// Starts handshakes at a steady rate, refusing those beyond it.
pub(crate) struct Budget {
    tokens: f64,
    at: Instant,
}

impl Budget {
    pub(crate) fn new() -> Self {
        Self {
            tokens: f64::from(HANDSHAKES_PER_SECOND),
            at: Instant::now(),
        }
    }

    /// Whether one more handshake may start now.
    pub(crate) fn take(&mut self, now: Instant) -> bool {
        let rate = f64::from(HANDSHAKES_PER_SECOND);
        let elapsed = now.saturating_duration_since(self.at).as_secs_f64();
        self.tokens = (self.tokens + elapsed * rate).min(rate);
        self.at = now;
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handshakes_beyond_ten_a_second_are_refused() {
        let start = Instant::now();
        let mut budget = Budget::new();
        let first: usize = (0..30).filter(|_| budget.take(start)).count();
        assert_eq!(first, 10);
        // half a second later, five more
        let later = start + std::time::Duration::from_millis(500);
        assert_eq!((0..30).filter(|_| budget.take(later)).count(), 5);
    }
}
