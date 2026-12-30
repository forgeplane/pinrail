//! The limits of the agents' subscriptions on this computer, as the host
//! last read them from the agents.

use chrono::{DateTime, TimeDelta, Utc};
use pinrail_host_client::link::HostError;
use serde_json::{Value, json};

use super::runs::RunError;
use super::{LOCAL, Runtime};

/// How long the limits read count as current.
const CURRENT_FOR: TimeDelta = TimeDelta::minutes(15);

/// How long they do for a person who asks to check again: an agent's
/// service may refuse a check that follows another at once.
const AGAIN_AFTER: TimeDelta = TimeDelta::seconds(15);

/// The agents' records, and when the check that gave them began.
pub(super) type Read = Option<(Vec<Value>, DateTime<Utc>)>;

impl Runtime {
    /// Each installed agent's limits, read again when the last check is 15
    /// minutes old, or on `fresh` when it is 15 seconds old. An agent whose
    /// check failed keeps the limits it last told, with its status `failed`
    /// and the time they were read.
    pub async fn usage(&self, fresh: bool) -> Result<Value, RunError> {
        // one check at a time; whoever waited takes what it found
        let mut read = self.usage.lock().await;
        let current = if fresh { AGAIN_AFTER } else { CURRENT_FOR };
        let now = Utc::now();
        if read.as_ref().is_none_or(|(_, at)| now - *at >= current) {
            let mut agents = self.read_usage().await?;
            if let Some((last, _)) = read.as_ref() {
                for agent in &mut agents {
                    if let Some(last) = last.iter().find(|l| l["agent"] == agent["agent"]) {
                        keep_last(agent, last);
                    }
                }
            }
            *read = Some((agents, now));
        }
        let (agents, at) = read.as_ref().expect("read above");
        Ok(json!({ "agents": agents, "checked_at": crate::reviews::iso(*at) }))
    }

    async fn read_usage(&self) -> Result<Vec<Value>, RunError> {
        let link = self.ready_link(LOCAL).ok_or(RunError::HostOffline)?;
        let params = match self.run_path() {
            Some(path) => json!({ "path": path }),
            None => json!({}),
        };
        match link.call("agents.usage", params).await {
            Ok(reply) => Ok(reply["agents"].as_array().cloned().unwrap_or_default()),
            Err(HostError::Refused { message, .. }) => Err(RunError::StartFailed(message)),
            Err(_) => Err(RunError::HostOffline),
        }
    }
}

/// Gives the record of a failed check the plan and the limits of the
/// agent's `last` one, with the time they were read.
fn keep_last(agent: &mut Value, last: &Value) {
    let had_limits = last["limits"].as_array().is_some_and(|l| !l.is_empty());
    if agent["status"] == "failed" && had_limits {
        for field in ["plan", "limits", "checked_at"] {
            agent[field] = last[field].clone();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_check_keeps_the_limits_last_read_and_their_time() {
        let last = json!({"agent": "grok", "status": "ok", "plan": "Pro", "checked_at": "then",
                          "limits": [{"id": "plan", "used_percent": 40.0}], "message": null});
        let failed = json!({"agent": "grok", "status": "failed", "plan": null,
                            "checked_at": "now", "limits": [], "message": "No answer."});
        let mut agent = failed.clone();
        keep_last(&mut agent, &last);
        assert_eq!(agent["status"], "failed");
        assert_eq!(agent["message"], "No answer.");
        for field in ["plan", "limits", "checked_at"] {
            assert_eq!(agent[field], last[field]);
        }
        // with none known, the record stays as it is
        let mut agent = failed.clone();
        keep_last(&mut agent, &failed);
        assert_eq!(agent, failed);
        // and the limits of an account signed out since are not shown
        let mut agent = failed.clone();
        agent["status"] = json!("signed_out");
        keep_last(&mut agent, &last);
        assert_eq!(agent["limits"], json!([]));
    }
}
