//! What a run's terminal reports leave out when the agent's hook report was
//! lost, such as a Stop hook that the agent cancelled after its timeout: the
//! agent's own transcript gives the reply of the turn the terminal ended,
//! and the prompt of a turn the terminal works in.
//!
//! The transcript is on the host the session runs on: on this computer it
//! is read here, and on a server its host reads it and answers what the
//! core needs.

use std::path::Path;

use pinrail_runtime::TranscriptTurn;
use serde_json::json;

use crate::db::{Report, ReportEvent};

use super::{LOCAL, Runtime};

/// Where an agent's transcripts are read: on this computer, or by the host
/// of a server over its link.
pub enum Transcripts {
    Local,
    Server(pinrail_host_client::link::HostLink),
}

impl Transcripts {
    /// The latest turn of the `agent`'s transcript at `path`.
    async fn turn(&self, agent: &str, path: &str) -> Option<TranscriptTurn> {
        match self {
            Transcripts::Local => pinrail_runtime::adapter(agent)?.transcript_turn(Path::new(path)),
            Transcripts::Server(link) => link
                .call(
                    "machine.transcript_turn",
                    json!({ "agent": agent, "path": path }),
                )
                .await
                .ok()
                .and_then(|turn| serde_json::from_value(turn).ok()),
        }
    }

    /// The reply of the turn `agent_turn` opened in the transcript at `path`.
    async fn reply(&self, agent: &str, path: &str, agent_turn: Option<&str>) -> Option<String> {
        match self {
            Transcripts::Local => {
                pinrail_runtime::adapter(agent)?.turn_reply(Path::new(path), agent_turn)
            }
            Transcripts::Server(link) => link
                .call(
                    "machine.turn_reply",
                    json!({ "agent": agent, "path": path, "agent_turn": agent_turn }),
                )
                .await
                .ok()
                .and_then(|reply| reply.as_str().map(str::to_string)),
        }
    }
}

impl Runtime {
    /// Where the transcripts of the agents on `host` are read; `None` for a
    /// server the core is not connected to now.
    pub fn transcripts(&self, host: &str) -> Option<Transcripts> {
        if host == LOCAL {
            return Some(Transcripts::Local);
        }
        self.ready_link(host).map(Transcripts::Server)
    }

    /// Confirms the messages typed into the session's agent when its
    /// terminal reports work, or the end of a turn, for a prompt whose hook
    /// was lost. Work can be the agent's own, such as a compaction, so the
    /// prompt in its transcript decides. Only when no transcript can be read
    /// does the work itself confirm the message.
    pub async fn confirm_by_terminal(
        &self,
        transcripts: Option<&Transcripts>,
        agent: &str,
        session: &str,
        working: bool,
    ) -> Result<(), super::runs::RunError> {
        let typed = self.db.typed_messages(agent, session)?;
        let Some(last) = typed.last() else {
            return Ok(());
        };
        // the agent's own commands, such as /compact, are no prompts
        let command = last.text.starts_with(['/', '!']);
        if !command
            && let Some(transcripts) = transcripts
            && let Some(path) = self.db.transcript_path(agent, session)?
            && let Some(turn) = transcripts.turn(agent, &path).await
        {
            if let Some(prompt) = &turn.prompt {
                self.confirm(agent, session, prompt, false)?;
            }
            return Ok(());
        }
        if working {
            self.confirm_by_work(agent, session)?;
        }
        Ok(())
    }

    /// Completes the terminal's `report` for the session from the agent's
    /// transcript: its turn end takes the reply of the open turn, which no
    /// hook ended. Answers the report of the prompt to record first when the
    /// terminal works in a turn no hook opened, and whether `report` now
    /// carries the agent's text.
    pub async fn from_transcript(
        &self,
        transcripts: &Transcripts,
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
        if matches!(&report.event, ReportEvent::TurnEnded { .. })
            && read_turn_reply(transcripts, agent, &path, latest.as_deref(), report).await
        {
            return (None, true);
        }
        let Some(turn) = transcripts.turn(agent, &path).await else {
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
    pub async fn complete_turn_reply(
        &self,
        transcripts: &Transcripts,
        agent: &str,
        session: &str,
        report: &mut Report,
    ) {
        let ReportEvent::TurnEnded { end, reply } = &report.event else {
            return;
        };
        if end != "done" {
            return;
        }
        let has_reply = reply.is_some();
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
        read_turn_reply(transcripts, agent, &path, agent_turn.as_deref(), report).await;
    }
}

/// Sets the reply of `report`, a turn end, to the reply of the turn that
/// `agent_turn` opened in the agent's `transcript`, when the adapter reads
/// one there. Answers whether it did.
async fn read_turn_reply(
    transcripts: &Transcripts,
    agent: &str,
    transcript: &str,
    agent_turn: Option<&str>,
    report: &mut Report,
) -> bool {
    if !matches!(report.event, ReportEvent::TurnEnded { .. }) {
        return false;
    }
    let Some(found) = transcripts.reply(agent, transcript, agent_turn).await else {
        return false;
    };
    let ReportEvent::TurnEnded { reply, .. } = &mut report.event else {
        return false;
    };
    *reply = Some(found);
    report.cut = false;
    true
}
