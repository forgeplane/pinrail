//! The elements the person picks on a page in the browser extension and
//! sends to an agent, kept per session for the agent to read in full: the
//! message that carries them says only what the agent needs first. Kept in
//! memory, at most [`MAX_PICKS`] per session, and gone when the core quits.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use serde_json::{Map, Value, json};

use crate::db::Db;
use crate::error::Error;

/// The picks a session keeps, the oldest dropped first.
pub const MAX_PICKS: usize = 50;

#[derive(Default)]
struct Kept {
    picks: VecDeque<Value>,
    batches: u64,
    made: u64,
    dropped: u64,
}

/// The picks of each session, by `(agent, Pinrail's session id)`.
pub struct Picks {
    db: Arc<Db>,
    kept: Mutex<HashMap<(String, String), Kept>>,
}

impl std::fmt::Debug for Picks {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Picks")
    }
}

impl Picks {
    pub(crate) fn new(db: Arc<Db>) -> Self {
        Picks {
            db,
            kept: Mutex::default(),
        }
    }

    /// Pinrail's id of the session that `id` names, by Pinrail's id or by
    /// the agent's own.
    pub fn session(&self, agent: &str, id: &str) -> Result<String, Error> {
        if self.db.has_session(agent, id)? {
            return Ok(id.to_string());
        }
        self.db
            .find_session(agent, id)?
            .ok_or_else(|| Error::NotFound(format!("session {agent}/{id}")))
    }

    fn with<T>(&self, agent: &str, id: &str, f: impl FnOnce(&mut Kept) -> T) -> T {
        let mut all = self.kept.lock().unwrap_or_else(|e| e.into_inner());
        f(all.entry((agent.to_string(), id.to_string())).or_default())
    }

    /// Records a batch of picks, each with an id of its own and its number
    /// in the batch: the one it carries, as the screenshot's markers show
    /// it, or else its place from 1. Answers the batch as recorded.
    pub fn record(&self, agent: &str, id: &str, picks: Vec<Map<String, Value>>, at: &str) -> Value {
        self.with(agent, id, |kept| {
            kept.batches += 1;
            let batch = kept.batches;
            let mut recorded = Vec::new();
            for (n, mut pick) in picks.into_iter().enumerate() {
                kept.made += 1;
                pick.insert("id".into(), json!(format!("pk_{}", kept.made)));
                pick.insert("batch".into(), json!(batch));
                if !pick.get("number").is_some_and(Value::is_u64) {
                    pick.insert("number".into(), json!(n + 1));
                }
                pick.insert("at".into(), json!(at));
                let pick = Value::Object(pick);
                recorded.push(pick.clone());
                kept.picks.push_back(pick);
            }
            while kept.picks.len() > MAX_PICKS {
                kept.picks.pop_front();
                kept.dropped += 1;
            }
            json!({ "batch": batch, "picks": recorded })
        })
    }

    /// Merges `fields` into the pick `pick`, as after the person checked it
    /// again: the pick as it is now, or none when it is not kept.
    pub fn update(
        &self,
        agent: &str,
        id: &str,
        pick: &str,
        fields: Map<String, Value>,
    ) -> Option<Value> {
        self.with(agent, id, |kept| {
            let found = kept.picks.iter_mut().find(|p| p["id"] == pick)?;
            let object = found.as_object_mut()?;
            for (key, value) in fields {
                if !matches!(key.as_str(), "id" | "batch" | "number" | "at") {
                    object.insert(key, value);
                }
            }
            Some(found.clone())
        })
    }

    /// The last batch, or with `all` every pick kept, oldest first, and how
    /// many were dropped.
    pub fn list(&self, agent: &str, id: &str, all: bool) -> Value {
        self.with(agent, id, |kept| {
            let last = kept.batches;
            let picks: Vec<&Value> = kept
                .picks
                .iter()
                .filter(|p| all || p["batch"] == last)
                .collect();
            json!({ "picks": picks, "dropped": if all { kept.dropped } else { 0 } })
        })
    }
}
