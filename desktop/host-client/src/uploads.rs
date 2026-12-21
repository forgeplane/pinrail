//! Files the person attaches to a message for a session on a server,
//! uploaded in parts through the server's host, which writes them.
//!
//! The core keeps a window of parts in flight, which it sends behind every
//! other frame of the link. The queue the upload keeps on the way is the
//! shortest round trip among the last [`RECENT`] acknowledgements, less the
//! shortest seen: parts sent together wait behind each other, but only a
//! queue that lasts delays every part. The window grows
//! while that queue is below [`TARGET`], and shrinks when it is above. The
//! upload then uses the bandwidth the network has spare, and a keystroke
//! sent while it runs waits behind little more than [`TARGET`] of data.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::json;
use tokio::io::{AsyncRead, AsyncReadExt};

use crate::link::HostLink;

/// The bytes of one part.
pub const PART: usize = 4 * 1024;
/// The most parts in flight: 1 MiB.
const MAX_IN_FLIGHT: f64 = 256.0;
/// How much longer than the shortest round trip a part may take before the
/// window shrinks: the queue an upload may add on the way.
pub const TARGET: Duration = Duration::from_millis(4);

/// How many of the latest round trips the queue is judged by.
const RECENT: usize = 4;

/// The parts an upload keeps in flight.
#[derive(Debug)]
pub struct Window {
    parts: f64,
    /// The shortest round trip of a part so far.
    base: Option<Duration>,
    /// The round trips of the latest parts.
    recent: VecDeque<Duration>,
    /// Whether the window still doubles each round trip, until the first
    /// time a part queues.
    growing_fast: bool,
    /// When the window was last halved, so that it is halved at most once
    /// a round trip.
    halved: Option<Instant>,
}

impl Default for Window {
    fn default() -> Self {
        Self {
            parts: 1.0,
            base: None,
            recent: VecDeque::new(),
            growing_fast: true,
            halved: None,
        }
    }
}

impl Window {
    /// The parts to keep in flight.
    pub fn parts(&self) -> usize {
        self.parts as usize
    }

    /// Takes in a part acknowledged `took` after it was sent, at `now`.
    pub fn acknowledged(&mut self, took: Duration, now: Instant) {
        let base = self.base.map_or(took, |b| b.min(took));
        self.base = Some(base);
        self.recent.push_back(took);
        while self.recent.len() > RECENT {
            self.recent.pop_front();
        }
        let shortest = self.recent.iter().min().copied().unwrap_or(took);
        let queued = shortest.saturating_sub(base);
        if queued > TARGET * 2 {
            // far over the target: halve, once a round trip
            if self.halved.is_none_or(|at| now.duration_since(at) >= took) {
                self.parts /= 2.0;
                self.halved = Some(now);
            }
            self.growing_fast = false;
        } else if self.growing_fast && queued <= TARGET {
            // one more part for each acknowledged: double a round trip
            self.parts += 1.0;
        } else {
            // towards the target: up to one part a round trip either way
            self.growing_fast = false;
            let off = 1.0 - queued.as_secs_f64() / TARGET.as_secs_f64();
            self.parts += off.clamp(-1.0, 1.0) / self.parts;
        }
        self.parts = self.parts.clamp(1.0, MAX_IN_FLIGHT);
    }
}

/// Uploads what `reader` holds as `name` among the files of the session
/// `(agent, session)` on the host `link` reaches, and answers its path
/// there.
pub async fn send(
    link: &HostLink,
    agent: &str,
    session: &str,
    name: &str,
    reader: &mut (impl AsyncRead + Unpin),
) -> Result<String, String> {
    let upload = upload_id()?;
    let mut window = Window::default();
    let mut in_flight = tokio::task::JoinSet::new();
    let (mut offset, mut read_all) = (0u64, false);
    loop {
        while !read_all && in_flight.len() < window.parts() {
            let mut data = vec![0u8; PART];
            let read = read_up_to(reader, &mut data).await?;
            if read == 0 {
                read_all = true;
                break;
            }
            data.truncate(read);
            let params = json!({
                "agent": agent,
                "session": session,
                "name": name,
                "upload": upload,
                "offset": offset,
                "data": base64::engine::general_purpose::STANDARD.encode(&data),
            });
            offset += read as u64;
            let link = link.clone();
            in_flight.spawn(async move {
                let sent = Instant::now();
                link.call_bulk("machine.upload", params)
                    .await
                    .map(|_| sent.elapsed())
            });
        }
        let Some(acknowledged) = in_flight.join_next().await else {
            break;
        };
        let took = acknowledged
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        window.acknowledged(took, Instant::now());
    }
    let done = link
        .call(
            "machine.upload_done",
            json!({
                "agent": agent, "session": session, "name": name, "upload": upload, "size": offset,
            }),
        )
        .await
        .map_err(|e| e.to_string())?;
    done["path"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| "the server did not say where the file went".to_string())
}

/// Fills `buffer` from `reader`, or as much of it as it has left.
async fn read_up_to(
    reader: &mut (impl AsyncRead + Unpin),
    buffer: &mut [u8],
) -> Result<usize, String> {
    let mut filled = 0;
    while filled < buffer.len() {
        let n = reader
            .read(&mut buffer[filled..])
            .await
            .map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    Ok(filled)
}

/// A new upload's id, which names its part file, so that the parts of an
/// upload cut short are not taken for those of the next.
fn upload_id() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn the_window_doubles_each_round_trip_until_a_queue_lasts() {
        let mut window = Window::default();
        let now = Instant::now();
        for _ in 0..7 {
            window.acknowledged(ms(50), now);
        }
        assert_eq!(window.parts(), 8);
        // parts that wait behind each other in a burst are no lasting queue
        for took in [53, 56, 59, 50] {
            window.acknowledged(ms(took), now);
        }
        assert_eq!(window.parts(), 12);
        // a queue of more than twice the target in each of the latest round
        // trips halves it, once a round trip
        for _ in 0..4 {
            window.acknowledged(ms(60), now);
        }
        assert_eq!(window.parts(), 7);
        window.acknowledged(ms(60), now);
        assert_eq!(window.parts(), 7);
        window.acknowledged(ms(60), now + ms(60));
        assert_eq!(window.parts(), 3);
    }

    #[test]
    fn past_the_first_queue_the_window_moves_slowly_towards_the_target() {
        let mut window = Window::default();
        let now = Instant::now();
        for _ in 0..7 {
            window.acknowledged(ms(50), now);
        }
        // a queue between the target and twice it ends the fast growth, and
        // shrinks the window a little
        for _ in 0..4 {
            window.acknowledged(ms(56), now);
        }
        assert!(!window.growing_fast);
        let shrunk = window.parts;
        assert!(shrunk < 11.0, "{window:?}");
        // within the target, it grows by less than a part a round trip
        for _ in 0..8 {
            window.acknowledged(ms(51), now);
        }
        assert!(
            window.parts > shrunk && window.parts < shrunk + 1.0,
            "{window:?}"
        );
    }
}
