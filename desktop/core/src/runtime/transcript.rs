//! What a run's terminal reports leave out when the agent's hook report was
//! lost, such as a Stop hook that the agent cancelled after its timeout: the
//! agent's own transcript gives the reply of the turn the terminal ended,
//! and the prompt of a turn the terminal works in.

use crate::db::{Report, ReportEvent};

use super::Runtime;

impl Runtime {
    /// Completes the terminal's `report` for the session from the agent's
    /// transcript: its turn end takes the reply of the open turn, which no
    /// hook ended. Answers the report of the prompt to record first when the
    /// terminal works in a turn no hook opened, and whether `report` now
    /// carries the agent's text.
    pub fn from_transcript(
        &self,
        agent: &str,
        session: &str,
        report: &mut Report,
    ) -> (Option<Report>, bool) {
        let Ok(Some(crate::db::LatestTurn {
            agent_turn: latest,
            ended,
            transcript: Some(path),
        })) = self.db.latest_turn(agent, session)
        else {
            return (None, false);
        };
        // the transcript is read only when a hook's report is missing: a
        // turn end while a turn is open, or work while none is
        let missing = match &report.event {
            ReportEvent::TurnEnded { end, reply } => end == "done" && reply.is_none() && !ended,
            ReportEvent::Working => ended,
            _ => false,
        };
        if !missing {
            return (None, false);
        }
        let Some(adapter) = pinrail_runtime::adapter(agent) else {
            return (None, false);
        };
        if matches!(&report.event, ReportEvent::TurnEnded { .. })
            && read_turn_reply(adapter, &path, latest.as_deref(), report)
        {
            return (None, true);
        }
        let Some(turn) = adapter.transcript_turn(std::path::Path::new(&path)) else {
            return (None, false);
        };
        let same = turn.agent_turn.is_some() && turn.agent_turn == latest;
        match &mut report.event {
            // the turn the hooks opened ends without the Stop hook's reply
            ReportEvent::TurnEnded { end, reply } if end == "done" && reply.is_none() => {
                if ended || !(same || latest.is_none()) {
                    return (None, false);
                }
                *reply = turn.reply;
                (None, reply.is_some())
            }
            // the agent works on a prompt whose hook never reported it, or
            // on a turn it started itself, for which no hook fires
            ReportEvent::Working
                if ended && !same && (turn.prompt.is_some() || turn.unprompted) =>
            {
                let at = turn
                    .prompted_at
                    .as_deref()
                    .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
                    .map(|at| at.with_timezone(&chrono::Utc))
                    .unwrap_or(report.at);
                let prompt = Report {
                    event: ReportEvent::Prompt {
                        prompt: turn.prompt.map(|p| crate::preamble::without(&p)),
                    },
                    at,
                    agent_turn: turn.agent_turn,
                    ..report.clone()
                };
                (Some(prompt), false)
            }
            _ => (None, false),
        }
    }

    /// Reads the complete reply of an open turn from the agent's transcript
    /// when the adapter uses the turn's stored `agent_turn` boundary (such as
    /// Antigravity's `initialNumSteps`) to collect multiple responses emitted
    /// before `Stop` fired.
    pub fn complete_turn_reply(&self, agent: &str, session: &str, report: &mut Report) {
        let ReportEvent::TurnEnded { end, reply } = &report.event else {
            return;
        };
        if end != "done" {
            return;
        }
        let has_reply = reply.is_some();
        let Some(adapter) = pinrail_runtime::adapter(agent) else {
            return;
        };
        let Ok(Some(crate::db::LatestTurn {
            agent_turn,
            ended,
            transcript,
        })) = self.db.latest_turn(agent, session)
        else {
            return;
        };
        if ended {
            return;
        }
        let Some(path) = report.transcript_path.clone().or(transcript) else {
            return;
        };
        if agent_turn.is_none() && has_reply {
            return;
        }
        read_turn_reply(adapter, &path, agent_turn.as_deref(), report);
    }
}

/// Sets the reply of `report`, a turn end, to the reply of the turn that
/// `agent_turn` opened in the agent's `transcript`, when the adapter reads
/// one there. Answers whether it did.
fn read_turn_reply(
    adapter: &dyn pinrail_runtime::Agent,
    transcript: &str,
    agent_turn: Option<&str>,
    report: &mut Report,
) -> bool {
    let ReportEvent::TurnEnded { reply, .. } = &mut report.event else {
        return false;
    };
    let Some(found) = adapter.turn_reply(std::path::Path::new(transcript), agent_turn) else {
        return false;
    };
    *reply = Some(found);
    report.cut = false;
    true
}
