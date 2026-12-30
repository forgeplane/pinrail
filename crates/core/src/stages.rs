//! A session's thread in stages. The agent starts a stage with
//! `pinrail status --start`, so the stages are numbered from 1 in the order
//! of those statuses, and what came before the first is stage 0. Each entry
//! of the thread belongs to the stage open at its time. A turn belongs to
//! the first stage that started during it, since an agent starts a stage
//! after the prompt that asks for it, or else to the stage open when it
//! began.

use chrono::{DateTime, Utc};
use serde_json::{Value, json};

/// The lists of a thread that hold entries, with the key of each entry's
/// time.
const LISTS: &[(&str, &str)] = &[
    ("statuses", "at"),
    ("messages", "sent_at"),
    ("turns", "started_at"),
    ("comments", "created_at"),
    ("item_events", "at"),
    ("items", "created_at"),
];

/// A stage, as the statuses of its session show it.
#[derive(Debug, Clone, PartialEq)]
pub struct Stage {
    pub number: i64,
    /// the `--start` status that names it; `None` for stage 0
    pub start: Option<Value>,
    pub started_at: Option<DateTime<Utc>>,
    /// when the next stage started, or when the agent said this one was
    /// done; `None` while it is open
    pub ended_at: Option<DateTime<Utc>>,
    /// `done` when its last status says so, `open` for the latest stage
    /// otherwise, and `ended` for one that the next stage replaced
    pub state: &'static str,
    /// its last status that is not a note
    pub last_status: Option<Value>,
}

fn time(entry: &Value, key: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(entry[key].as_str()?)
        .ok()
        .map(|t| t.to_utc())
}

/// The stages of a session from its statuses, oldest first, with stage 0
/// first.
pub fn of(statuses: &[Value]) -> Vec<Stage> {
    let mut stages = vec![Stage {
        number: 0,
        start: None,
        started_at: None,
        ended_at: None,
        state: "ended",
        last_status: None,
    }];
    for status in statuses {
        if status["kind"] == "start" {
            let at = time(status, "at");
            if let Some(previous) = stages.last_mut() {
                previous.ended_at = previous.ended_at.or(at);
            }
            stages.push(Stage {
                number: stages.len() as i64,
                start: Some(status.clone()),
                started_at: at,
                ended_at: None,
                state: "ended",
                last_status: None,
            });
        }
        let stage = stages.last_mut().expect("stage 0 is always there");
        if status["kind"] != "note" {
            stage.last_status = Some(status.clone());
            // a status after `--done` says the agent works on it again
            stage.ended_at = match status["kind"].as_str() {
                Some("done") => time(status, "at"),
                Some("start") => None,
                _ if stage.state == "done" => None,
                _ => stage.ended_at,
            };
            stage.state = if status["kind"] == "done" {
                "done"
            } else {
                "ended"
            };
        }
    }
    // the latest stage, unless done, is still open
    if let Some(last) = stages.last_mut().filter(|s| s.state != "done") {
        last.state = "open";
        last.ended_at = None;
    }
    stages
}

/// The stage open at `at`.
fn open_at(stages: &[Stage], at: DateTime<Utc>) -> i64 {
    stages
        .iter()
        .rev()
        .find(|s| s.started_at.is_none_or(|started| started <= at))
        .map_or(0, |s| s.number)
}

/// The stage an entry of `list` belongs to.
fn stage_of(stages: &[Stage], list: &str, key: &str, entry: &Value) -> i64 {
    let Some(at) = time(entry, key) else {
        return 0;
    };
    if list == "turns" {
        let ended = time(entry, "ended_at");
        let started_during = stages.iter().find(|s| {
            s.started_at
                .is_some_and(|started| started >= at && ended.is_none_or(|end| started <= end))
        });
        if let Some(stage) = started_during {
            return stage.number;
        }
    }
    // a `--start` status opens its own stage
    if list == "statuses"
        && entry["kind"] == "start"
        && let Some(stage) = stages.iter().find(|s| {
            s.start
                .as_ref()
                .is_some_and(|start| start["id"] == entry["id"])
        })
    {
        return stage.number;
    }
    open_at(stages, at)
}

/// Adds `stage` to every entry of the thread's lists.
pub fn number(thread: &mut Value, stages: &[Stage]) {
    for (list, key) in LISTS {
        if let Some(entries) = thread.get_mut(*list).and_then(Value::as_array_mut) {
            for entry in entries {
                let stage = stage_of(stages, list, key, entry);
                entry["stage"] = json!(stage);
            }
        }
    }
}

/// Keeps the entries of the stages `chosen` names, once `number` has
/// numbered them.
pub fn keep(thread: &mut Value, chosen: &[i64]) {
    for (list, _) in LISTS {
        if let Some(entries) = thread.get_mut(*list).and_then(Value::as_array_mut) {
            entries.retain(|entry| entry["stage"].as_i64().is_some_and(|s| chosen.contains(&s)));
        }
    }
}

/// The stages that `text` names: a number, a range such as `2-4`, `last`,
/// or several of them separated by commas, such as `1,3-5`.
pub fn choose(text: &str, stages: &[Stage]) -> Result<Vec<i64>, String> {
    let last = stages.last().map_or(0, |s| s.number);
    let number = |part: &str| match part.trim() {
        "last" => Ok(last),
        n => n
            .parse::<i64>()
            .ok()
            .filter(|n| *n >= 0)
            .ok_or_else(|| format!("names no stage: {n}")),
    };
    let mut chosen = Vec::new();
    for part in text.split(',') {
        match part.split_once('-') {
            Some((from, to)) => {
                let (from, to) = (number(from)?, number(to)?);
                if from > to {
                    return Err(format!("is a range that ends before it starts: {part}"));
                }
                chosen.extend(from..=to);
            }
            None => chosen.push(number(part)?),
        }
    }
    Ok(chosen)
}

/// The outline of a numbered thread: each stage with its name, when it
/// started and ended, its state, its last status and how many of each kind
/// of entry it holds. Stage 0 is left out when it holds nothing.
pub fn outline(thread: &Value, stages: &[Stage]) -> Value {
    let count = |list: &str, stage: i64, keep: &dyn Fn(&Value) -> bool| {
        thread[list].as_array().map_or(0, |entries| {
            entries
                .iter()
                .filter(|e| e["stage"] == stage && keep(e))
                .count()
        })
    };
    let any = |_: &Value| true;
    stages
        .iter()
        .map(|stage| {
            let n = stage.number;
            let counts = json!({
                "prompts": count("turns", n, &any),
                "notes": count("statuses", n, &|e| e["kind"] == "note"),
                "questions": count("items", n, &|e| e["kind"] == "question"),
                "reviews": count("items", n, &|e| e["kind"] != "question"),
                "messages": count("messages", n, &any),
                "comments": count("comments", n, &any),
            });
            let held = LISTS.iter().any(|(list, _)| count(list, n, &any) > 0);
            (stage, counts, held)
        })
        .filter(|(stage, _, held)| stage.number > 0 || *held)
        .map(|(stage, counts, _)| {
            json!({
                "stage": stage.number,
                "name": stage.start.as_ref().map(|s| s["text"].clone()),
                "started_at": stage.start.as_ref().map(|s| s["at"].clone()),
                "ended_at": stage.ended_at.map(crate::reviews::iso),
                "state": stage.state,
                "last_status": stage.last_status,
                "counts": counts,
            })
        })
        .collect()
}
