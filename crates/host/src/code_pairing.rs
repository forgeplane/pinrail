//! Pairing by code, from the code the person at the host makes to their
//! answer. One pairing runs at a time, under an id. The listener checks a
//! device's proof of the code against it, the device's request waits in it
//! for the person's answer, and a yes pairs the device in `devices.json`.
//! A new code replaces the pairing, each stage ends at its deadline, and
//! the pairing ends when the connection that started it closes, or the
//! device leaves before the answer.

pub use pinrail_protocol::pairing::ANSWER_WITHIN;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use pinrail_channel::{PairingSecret, PublicKey};
use tokio::sync::{Notify, oneshot};
use tokio::time::Instant;

use crate::paths::Paths;

/// How long a pairing code works.
pub const PAIRING_FOR: Duration = Duration::from_secs(5 * 60);

/// A device that proved the code and asks to be paired.
#[derive(Debug, Clone)]
pub struct Request {
    pub device: PublicKey,
    pub name: String,
    /// The six digits the device shows too.
    pub code: String,
}

/// A new pairing, from [`CodePairing::start`].
pub struct Started {
    pub id: u64,
    pub secret: PairingSecret,
}

/// Why a pairing cannot go on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /// No pairing has this id: none was started, a newer code replaced
    /// it, or it ended.
    Absent,
    /// Its code, or the time to answer, ran out.
    Expired,
}

impl Ended {
    /// The error code the host's RPC gives for it.
    pub fn code(self) -> &'static str {
        match self {
            Ended::Absent => "absent",
            Ended::Expired => "expired",
        }
    }
}

impl std::fmt::Display for Ended {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Ended::Absent => write!(f, "no such pairing is waiting"),
            Ended::Expired => write!(f, "the pairing expired"),
        }
    }
}

/// Where a pairing stands.
enum Stage {
    /// The code waits for a device.
    Waiting { secret: PairingSecret },
    /// A device proved the code and is sending its name.
    Claimed,
    /// The device waits for the person's answer.
    Asking {
        request: Request,
        answer: oneshot::Sender<bool>,
    },
    /// The person answered, and the answer is being carried out.
    Answering,
}

/// The pairing that runs, and when its stage ends.
struct Current {
    id: u64,
    /// The connection that started it, such as `pinrail-host pair-code`'s.
    owner: u64,
    stage: Stage,
    until: Instant,
}

/// The host's pairing by code.
pub struct CodePairing {
    paths: Paths,
    current: Mutex<Option<Current>>,
    /// Notified when the pairing changes, for [`CodePairing::wait`].
    changed: Notify,
    next_id: AtomicU64,
    /// The last pairing that paired its device.
    paired: AtomicU64,
}

impl CodePairing {
    pub fn new(paths: Paths) -> Self {
        Self {
            paths,
            current: Mutex::default(),
            changed: Notify::new(),
            next_id: AtomicU64::new(1),
            paired: AtomicU64::new(0),
        }
    }

    fn current(&self) -> std::sync::MutexGuard<'_, Option<Current>> {
        self.current.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Makes a new pairing code for the connection `owner`, which replaces
    /// the pairing that ran, if any. A device that waited for an answer is
    /// refused.
    pub fn start(&self, owner: u64) -> std::io::Result<Started> {
        let mut secret = [0u8; 32];
        getrandom::fill(&mut secret).map_err(|e| std::io::Error::other(e.to_string()))?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        *self.current() = Some(Current {
            id,
            owner,
            stage: Stage::Waiting { secret },
            until: Instant::now() + PAIRING_FOR,
        });
        self.changed.notify_waiters();
        Ok(Started { id, secret })
    }

    /// Whether a pairing runs and has not expired, at any stage.
    pub fn running(&self) -> bool {
        self.current()
            .as_ref()
            .is_some_and(|c| Instant::now() < c.until)
    }

    /// The secret of the code that waits for a device, while it works.
    pub fn secret(&self) -> Option<PairingSecret> {
        match &*self.current() {
            Some(Current {
                stage: Stage::Waiting { secret },
                until,
                ..
            }) if Instant::now() < *until => Some(*secret),
            _ => None,
        }
    }

    /// Takes the code whose secret a device proved, so that no other
    /// device can use it.
    pub fn claim(self: &std::sync::Arc<Self>, proved: &PairingSecret) -> Option<Claim> {
        let mut current = self.current();
        let current = current.as_mut().filter(|c| {
            matches!(&c.stage, Stage::Waiting { secret } if secret == proved)
                && Instant::now() < c.until
        })?;
        current.stage = Stage::Claimed;
        Some(Claim {
            owner: self.clone(),
            id: current.id,
        })
    }

    /// Waits up to `within` for a device to ask to pair in the pairing
    /// `id`, and gives its request, or none if no device asked yet.
    pub async fn wait(&self, id: u64, within: Duration) -> Result<Option<Request>, Ended> {
        let deadline = Instant::now() + within;
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            let until = {
                let mut current = self.current();
                match current.as_ref() {
                    Some(c) if c.id != id => return Err(Ended::Absent),
                    None => return Err(Ended::Absent),
                    Some(c) if Instant::now() >= c.until => {
                        *current = None;
                        return Err(Ended::Expired);
                    }
                    Some(Current {
                        stage: Stage::Asking { request, .. },
                        ..
                    }) => return Ok(Some(request.clone())),
                    Some(c) => c.until,
                }
            };
            if Instant::now() >= deadline {
                return Ok(None);
            }
            let _ = tokio::time::timeout_at(deadline.min(until), changed).await;
        }
    }

    /// Answers the device that asks to pair in the pairing `id`: a yes
    /// pairs it, and a no refuses it. Gives whether it was paired. A yes
    /// that the device can no longer receive pairs nothing.
    pub async fn answer(&self, id: u64, device: &PublicKey, yes: bool) -> Result<bool, String> {
        let (request, answer) = {
            let mut current = self.current();
            let asking = current.as_mut().filter(|c| {
                c.id == id && matches!(&c.stage, Stage::Asking { request, .. } if request.device == *device)
            });
            let Some(asking) = asking else {
                return Err("no such device asks to pair".to_string());
            };
            if Instant::now() >= asking.until {
                return Err("the time to answer ran out".to_string());
            }
            let Stage::Asking { request, answer } =
                std::mem::replace(&mut asking.stage, Stage::Answering)
            else {
                unreachable!("matched above")
            };
            (request, answer)
        };
        let answered = self.carry_out(id, request, answer, yes).await;
        self.end(id, |stage| matches!(stage, Stage::Answering));
        answered
    }

    /// Pairs the device of `request` on a yes, and tells it the answer.
    async fn carry_out(
        &self,
        id: u64,
        request: Request,
        answer: oneshot::Sender<bool>,
        yes: bool,
    ) -> Result<bool, String> {
        if !yes {
            let _ = answer.send(false);
            return Ok(false);
        }
        let paths = self.paths.clone();
        let (key, name) = (request.device, request.name.clone());
        let paired = tokio::task::spawn_blocking(move || crate::pairing::pair(&paths, &key, &name))
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r.map_err(|e| e.to_string()));
        if let Err(error) = paired {
            let _ = answer.send(false);
            return Err(error);
        }
        if answer.send(true).is_err() {
            // the device stopped waiting, so it does not know it was paired
            let paths = self.paths.clone();
            let _ = tokio::task::spawn_blocking(move || crate::pairing::unpair(&paths, &key)).await;
            return Err("the device stopped waiting for the answer".to_string());
        }
        self.paired.store(id, Ordering::SeqCst);
        Ok(true)
    }

    /// Ends the pairing that the connection `owner` started, as when that
    /// connection closed.
    pub fn end_owned(&self, owner: u64) {
        let mut current = self.current();
        // an answer under way is carried out
        if current
            .as_ref()
            .is_some_and(|c| c.owner == owner && !matches!(c.stage, Stage::Answering))
        {
            *current = None;
            drop(current);
            self.changed.notify_waiters();
        }
    }

    /// Waits until the pairing `id` has ended, and gives whether it paired
    /// its device.
    pub async fn finished(&self, id: u64) -> bool {
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            let until = {
                let mut current = self.current();
                match current.as_ref() {
                    Some(c) if c.id == id && Instant::now() >= c.until => {
                        *current = None;
                        drop(current);
                        self.changed.notify_waiters();
                        return false;
                    }
                    Some(c) if c.id == id => c.until,
                    _ => return self.paired.load(Ordering::SeqCst) == id,
                }
            };
            let _ = tokio::time::timeout_at(until, changed).await;
        }
    }

    /// Ends the pairing `id` if it is still at a stage that `ends` accepts.
    fn end(&self, id: u64, ends: impl Fn(&Stage) -> bool) {
        let mut current = self.current();
        if current
            .as_ref()
            .is_some_and(|c| c.id == id && ends(&c.stage))
        {
            *current = None;
            drop(current);
            self.changed.notify_waiters();
        }
    }
}

/// A device's claim on the code, from [`CodePairing::claim`]. Dropped before
/// the device is answered, as when it sends no name or leaves while it
/// waits, it ends the pairing.
pub struct Claim {
    owner: std::sync::Arc<CodePairing>,
    id: u64,
}

impl Claim {
    /// Asks the person at the host to pair the device, and waits for the
    /// answer for at most [`ANSWER_WITHIN`]. Gives whether it was paired.
    pub async fn ask(self, request: Request) -> bool {
        let (answer, answered) = oneshot::channel();
        let until = Instant::now() + ANSWER_WITHIN;
        {
            let mut current = self.owner.current();
            match current.as_mut() {
                Some(c) if c.id == self.id && matches!(c.stage, Stage::Claimed) => {
                    c.stage = Stage::Asking { request, answer };
                    c.until = until;
                }
                // replaced meanwhile
                _ => return false,
            }
        }
        self.owner.changed.notify_waiters();
        matches!(tokio::time::timeout_at(until, answered).await, Ok(Ok(true)))
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        // an answered pairing has ended already
        self.owner.end(self.id, |stage| {
            matches!(stage, Stage::Claimed | Stage::Asking { .. })
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn pairing() -> (tempfile::TempDir, Arc<CodePairing>) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        paths.create_host_dir().unwrap();
        (dir, Arc::new(CodePairing::new(paths)))
    }

    fn request(name: &str) -> Request {
        Request {
            device: *pinrail_channel::Keys::generate().unwrap().public(),
            name: name.to_string(),
            code: "123456".to_string(),
        }
    }

    fn devices(pairing: &CodePairing) -> Vec<crate::pairing::Device> {
        crate::pairing::devices(&pairing.paths).unwrap()
    }

    #[tokio::test]
    async fn a_yes_pairs_the_device_that_asked() {
        let (_dir, pairing) = pairing();
        let started = pairing.start(1).unwrap();
        let claim = pairing.claim(&started.secret).unwrap();
        // the code works once
        assert!(pairing.claim(&started.secret).is_none());
        let asked = request("MacBook");
        let device = asked.device;
        let waiting = tokio::spawn(claim.ask(asked));
        let seen = pairing.wait(started.id, Duration::from_secs(5)).await;
        assert_eq!(seen.unwrap().unwrap().name, "MacBook");
        assert_eq!(pairing.answer(started.id, &device, true).await, Ok(true));
        assert!(waiting.await.unwrap());
        assert_eq!(devices(&pairing).len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_yes_after_the_time_to_answer_pairs_nothing() {
        let (_dir, pairing) = pairing();
        let started = pairing.start(1).unwrap();
        let claim = pairing.claim(&started.secret).unwrap();
        let asked = request("MacBook");
        let device = asked.device;
        let waiting = tokio::spawn(claim.ask(asked));
        pairing
            .wait(started.id, Duration::from_secs(5))
            .await
            .unwrap()
            .unwrap();
        tokio::time::sleep(ANSWER_WITHIN + Duration::from_secs(1)).await;
        assert!(!waiting.await.unwrap());
        assert!(pairing.answer(started.id, &device, true).await.is_err());
        assert_eq!(devices(&pairing), []);
    }

    #[tokio::test]
    async fn a_yes_the_device_cannot_receive_pairs_nothing() {
        let (_dir, pairing) = pairing();
        let started = pairing.start(1).unwrap();
        let claim = pairing.claim(&started.secret).unwrap();
        let asked = request("MacBook");
        let device = asked.device;
        // the device's connection ends while it waits
        let waiting = tokio::spawn(claim.ask(asked));
        pairing
            .wait(started.id, Duration::from_secs(5))
            .await
            .unwrap()
            .unwrap();
        waiting.abort();
        let _ = waiting.await;
        assert!(pairing.answer(started.id, &device, true).await.is_err());
        assert_eq!(devices(&pairing), []);
    }

    #[tokio::test]
    async fn a_device_that_leaves_before_the_answer_ends_the_pairing() {
        let (_dir, pairing) = pairing();
        let started = pairing.start(1).unwrap();
        let claim = pairing.claim(&started.secret).unwrap();
        let waiting = tokio::spawn(claim.ask(request("MacBook")));
        pairing
            .wait(started.id, Duration::from_secs(5))
            .await
            .unwrap()
            .unwrap();
        waiting.abort();
        let _ = waiting.await;
        assert_eq!(
            pairing
                .wait(started.id, Duration::from_secs(1))
                .await
                .unwrap_err(),
            Ended::Absent
        );
        assert!(!pairing.finished(started.id).await);
    }

    #[tokio::test]
    async fn a_pairing_ends_when_the_connection_that_started_it_closes() {
        let (_dir, pairing) = pairing();
        let started = pairing.start(7).unwrap();
        pairing.end_owned(8);
        assert!(pairing.secret().is_some());
        pairing.end_owned(7);
        assert!(pairing.secret().is_none());
        assert!(!pairing.finished(started.id).await);
    }

    #[tokio::test]
    async fn a_pairing_that_paired_its_device_finishes_as_paired() {
        let (_dir, pairing) = pairing();
        let started = pairing.start(1).unwrap();
        let claim = pairing.claim(&started.secret).unwrap();
        let asked = request("MacBook");
        let device = asked.device;
        let waiting = tokio::spawn(claim.ask(asked));
        pairing
            .wait(started.id, Duration::from_secs(5))
            .await
            .unwrap()
            .unwrap();
        pairing.answer(started.id, &device, true).await.unwrap();
        assert!(waiting.await.unwrap());
        assert!(pairing.finished(started.id).await);
    }

    #[tokio::test]
    async fn a_new_code_replaces_the_pairing_that_waited() {
        let (_dir, pairing) = pairing();
        let first = pairing.start(1).unwrap();
        let second = pairing.start(1).unwrap();
        assert!(pairing.claim(&first.secret).is_none());
        assert_eq!(
            pairing
                .wait(first.id, Duration::from_secs(1))
                .await
                .unwrap_err(),
            Ended::Absent
        );
        assert!(pairing.claim(&second.secret).is_some());
    }

    #[tokio::test]
    async fn a_device_that_sends_no_name_ends_the_pairing() {
        let (_dir, pairing) = pairing();
        let started = pairing.start(1).unwrap();
        drop(pairing.claim(&started.secret).unwrap());
        assert_eq!(
            pairing
                .wait(started.id, Duration::from_secs(1))
                .await
                .unwrap_err(),
            Ended::Absent
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_code_no_device_used_expires() {
        let (_dir, pairing) = pairing();
        let started = pairing.start(1).unwrap();
        tokio::time::sleep(PAIRING_FOR).await;
        assert!(pairing.secret().is_none());
        assert_eq!(
            pairing
                .wait(started.id, Duration::from_secs(1))
                .await
                .unwrap_err(),
            Ended::Expired
        );
    }
}
