//! What the person records in a tab with the side panel's Record button and
//! sends to an agent: the steps, each with a screenshot saved as a session
//! file, kept per session for the agent to read. Kept in memory, at most
//! [`MAX_RECORDINGS`] per session, and gone when the core quits.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use serde_json::{Map, Value, json};

/// The recordings a session keeps, the oldest dropped first.
pub const MAX_RECORDINGS: usize = 10;

#[derive(Default)]
struct Kept {
    recordings: VecDeque<Value>,
    made: u64,
}

/// The recordings of each session, by `(agent, Pinrail's session id)`.
#[derive(Default)]
pub struct Recordings {
    kept: Mutex<HashMap<(String, String), Kept>>,
}

impl std::fmt::Debug for Recordings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Recordings")
    }
}

impl Recordings {
    /// Records a recording with the next number of the session. Answers it
    /// as recorded.
    pub fn record(
        &self,
        agent: &str,
        id: &str,
        mut recording: Map<String, Value>,
        at: &str,
    ) -> Value {
        let mut all = self.kept.lock().unwrap_or_else(|e| e.into_inner());
        let kept = all.entry((agent.to_string(), id.to_string())).or_default();
        kept.made += 1;
        recording.insert("number".into(), json!(kept.made));
        recording.insert("at".into(), json!(at));
        let recording = Value::Object(recording);
        kept.recordings.push_back(recording.clone());
        while kept.recordings.len() > MAX_RECORDINGS {
            kept.recordings.pop_front();
        }
        recording
    }

    /// The recording with this number, or the last one.
    pub fn get(&self, agent: &str, id: &str, number: Option<u64>) -> Option<Value> {
        let all = self.kept.lock().unwrap_or_else(|e| e.into_inner());
        let kept = all.get(&(agent.to_string(), id.to_string()))?;
        match number {
            Some(number) => kept
                .recordings
                .iter()
                .find(|r| r["number"] == number)
                .cloned(),
            None => kept.recordings.back().cloned(),
        }
    }
}
