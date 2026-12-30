//! Grok CLI: what each of its hooks reports about its session. Its hooks
//! take Claude Code's format and carry each field twice, in camelCase and
//! in snake_case; the end of a turn carries its reply. Checked live against
//! Grok 1.0.89.

use std::path::Path;

use serde_json::Value;

use crate::agent::{
    Agent, Env, PASTE_AND_ENTER, StartPlan, StartRequest, SubmitPlan, push_task, resumable_id, spec,
};
use crate::hooks::{Detail, HookEvent, HookReport, StartSource, TurnEnd, WaitKind, text};
use crate::integration::{HookEntry, Integration, Kind, Layout};
use crate::process::Process;
use crate::registry::AgentSpec;
use crate::usage::{Answer, Limit, Printed, UsageCheck, plan_name, utc};

pub struct Grok;

impl Agent for Grok {
    fn spec(&self) -> &'static AgentSpec {
        spec("grok")
    }

    /// `grok usage --json`.
    fn usage_check(&self) -> Option<UsageCheck> {
        Some(UsageCheck {
            args: vec!["usage".into(), "--json".into()],
            input: String::new(),
            read: read_usage,
        })
    }

    fn config_folder(&self, home: &Path, env: Env) -> Option<std::path::PathBuf> {
        Some(
            env("GROK_HOME")
                .filter(|h| !h.trim().is_empty())
                .map(Into::into)
                .unwrap_or_else(|| home.join(".grok")),
        )
    }

    fn parse_hook(&self, event: &str, input: &Value, env: Env) -> Option<HookReport> {
        // a subagent's hook does not speak for the session
        if input.get("subagentType").is_some() {
            return None;
        }
        let session = text(input, "sessionId")?;
        // only the session's own hooks: Grok runs them with its id in the
        // environment, and runs Claude Code's hooks too
        if env("GROK_SESSION_ID").as_deref() != Some(session.as_str()) {
            return None;
        }
        let mut detail = Detail {
            transcript_path: text(input, "transcriptPath"),
            turn_id: text(input, "promptId"),
            cwd: text(input, "cwd"),
            ..Detail::default()
        };
        let event = match event {
            // at launch, `new`; on `-r`, `load`. /clear starts a new
            // session in the same process with `new` too.
            "session-start" => HookEvent::Started {
                source: match input.get("source")?.as_str()? {
                    "new" => StartSource::Startup,
                    "load" => StartSource::Resume,
                    _ => return None,
                },
            },
            "prompt" => {
                detail.prompt = text(input, "prompt");
                HookEvent::Prompt
            }
            // the question tool waits for the person's answer, and is the
            // only report that says the question
            "tool" if text(input, "toolName").as_deref() == Some("ask_user_question") => {
                detail.summary = input
                    .pointer("/toolInput/questions/0/question")
                    .and_then(Value::as_str)
                    .map(|q| q.chars().take(200).collect());
                HookEvent::NeedsInput {
                    kind: WaitKind::Question,
                }
            }
            // a refused call ends the turn, which its own cancel reports
            "tool" | "permission-denied" => HookEvent::Working,
            // the tool a permission is for came with the tool call before
            // it, which cannot know that a permission follows
            "notification" => HookEvent::NeedsInput {
                kind: match text(input, "notificationType")?.as_str() {
                    "permission_prompt" => WaitKind::Permission,
                    "elicitation_dialog" => WaitKind::Question,
                    _ => return None,
                },
            },
            // Grok also fires Stop as it shuts down, which ends no turn
            "stop" if text(input, "reason").as_deref() == Some("end_turn") => {
                detail.reply = text(input, "lastAssistantMessage");
                HookEvent::TurnEnded { end: TurnEnd::Done }
            }
            "stop-failure" => {
                detail.error = text(input, "error").or_else(|| text(input, "errorDetails"));
                HookEvent::TurnEnded {
                    end: TurnEnd::Failed,
                }
            }
            // Ctrl+C, and a permission the person declined or dismissed
            "stop-cancelled" => HookEvent::TurnEnded {
                end: match text(input, "reason").as_deref() {
                    Some("user_interrupt" | "permission_rejected" | "permission_cancelled") => {
                        TurnEnd::Interrupted
                    }
                    _ => {
                        detail.error = text(input, "reasonDetails");
                        TurnEnd::Failed
                    }
                },
            },
            "session-end" => {
                detail.reason = text(input, "reason");
                HookEvent::Ended
            }
            _ => return None,
        };
        Some(HookReport {
            session,
            event,
            detail,
        })
    }

    /// A file of Pinrail's own in Grok's hooks folder, `~/.grok/hooks/` (or
    /// `$GROK_HOME/hooks/`), which Grok loads beside the person's files:
    /// for the start of a session, each prompt, each tool call, a
    /// notification that it waits on the person, a refused permission, and
    /// the end of each turn and of the session. Grok runs no hook in a
    /// folder the person has not trusted.
    fn integration(&self, home: &Path, env: Env) -> Option<Integration> {
        let entry = |event, hook| HookEntry::new("grok", event, None, hook);
        let folder = self.config_folder(home, env)?;
        Some(Integration {
            kind: Kind::Hooks,
            file: folder.join("hooks").join("pinrail.json"),
            layout: Layout::Settings,
            entries: vec![
                entry("SessionStart", "session-start"),
                entry("UserPromptSubmit", "prompt"),
                entry("PreToolUse", "tool"),
                entry("PostToolUse", "tool"),
                entry("PostToolUseFailure", "tool"),
                entry("Notification", "notification"),
                entry("PermissionDenied", "permission-denied"),
                entry("Stop", "stop"),
                entry("StopFailure", "stop-failure"),
                entry("StopCancelled", "stop-cancelled"),
                entry("SessionEnd", "session-end"),
            ],
        })
    }

    /// `grok -s <uuid> [extra args] -- [task]`: Pinrail chooses the id, so
    /// the session exists from the start. A task after `--` is the prompt
    /// even when it is the name of one of Grok's commands.
    fn start(&self, request: &StartRequest) -> Option<StartPlan> {
        let mut argv = vec![
            "grok".to_string(),
            "-s".to_string(),
            request.session_id.to_string(),
        ];
        argv.extend(request.extra_args.iter().cloned());
        push_task(&mut argv, request.task);
        Some(StartPlan {
            argv,
            session: Some(request.session_id.to_string()),
            type_task: None,
        })
    }

    /// `grok -r <id>`. An id Grok does not know exits at once.
    fn resume(&self, session: &str) -> Option<Vec<String>> {
        resumable_id(session)
            .then(|| vec!["grok".to_string(), "-r".to_string(), session.to_string()])
    }

    /// Grok trusts the folder it starts in, and remembers it.
    fn trust_args(&self, _folder: &str) -> Vec<String> {
        vec!["--trust".to_string()]
    }

    /// A bracketed paste and Enter, which Grok takes as one prompt with its
    /// line breaks, confirmed by `UserPromptSubmit`. A message sent while it
    /// works waits in Grok's queue.
    fn submit(&self) -> Option<SubmitPlan> {
        Some(PASTE_AND_ENTER)
    }

    fn skip_checks_flags(&self) -> &'static [&'static str] {
        &["--always-approve", "--permission-mode=bypassPermissions"]
    }

    /// An example of the person's arguments, from its `--help`.
    fn args_example(&self) -> Option<&'static str> {
        Some("--permission-mode acceptEdits")
    }

    /// The flags Pinrail sets to name, resume or prompt the session.
    fn own_flags(&self) -> &'static [&'static str] {
        &["-s", "-r"]
    }

    /// Grok's installer links `grok` to a versioned binary, and the system
    /// names the process after it: `grok-1.0.89-macos-aarch64` (cut to 15
    /// bytes on Linux).
    fn is_own_process(&self, process: &Process) -> bool {
        process.name == "grok"
            || process
                .name
                .strip_prefix("grok-")
                .is_some_and(|version| version.starts_with(|c: char| c.is_ascii_digit()))
    }
}

/// The plan's one limit in what `grok usage --json` prints.
fn read_usage(printed: &Printed) -> Option<Answer> {
    if printed.err.contains("Not signed in") {
        return Some(Answer::SignedOut("Run `grok login` to see its limits."));
    }
    let usage: Value = serde_json::from_str(printed.out.trim()).ok()?;
    let used = usage["usedPercent"].as_f64()?;
    Some(Answer::Limits {
        plan: usage["plan"].as_str().and_then(plan_name),
        limits: vec![Limit {
            id: "plan".into(),
            label: usage["period"]
                .as_str()
                .and_then(plan_name)
                .unwrap_or_else(|| "Plan".into()),
            scope: None,
            window_minutes: None,
            used_percent: used.clamp(0.0, 100.0),
            resets_at: utc(&usage["resetsAt"]),
        }],
        message: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage::tests::{lines, reads};

    #[test]
    fn it_knows_the_flags_that_turn_its_checks_off() {
        crate::agent::testing::recognizes(
            &Grok,
            &[
                (&["--always-approve"], "--always-approve"),
                (
                    &["--permission-mode", "bypassPermissions"],
                    "--permission-mode",
                ),
            ],
            &[&["--permission-mode", "acceptEdits"]],
        );
    }
    use crate::connection::testing::{Case, connects_and_removes, no_shell};

    #[test]
    fn it_is_connected_and_removed_with_its_hooks_file() {
        let case = Case {
            config: ".grok",
            skills: ".grok/skills",
            reporting: Some(".grok/hooks/pinrail.json"),
            theirs: None,
        };
        connects_and_removes(&Grok, &case, &no_shell);
    }

    #[test]
    fn the_limit_is_read_from_its_usage_command() {
        let answer = r#"{
  "status": "ok",
  "plan": "Free",
  "period": null,
  "usedPercent": 12.5,
  "resetsAt": "2027-01-14T20:19:49Z"
}"#;
        let read = reads(&Grok, answer, "");
        assert_eq!(lines(read), ["Plan - 12.5 2027-01-14T20:19:49Z"]);
        // half of it printed so far
        assert_eq!(reads(&Grok, &answer[..40], ""), None);
    }

    #[test]
    fn signed_out_it_has_no_limits_to_show() {
        let said = "Error: Not signed in. To authenticate without a browser, run:\n";
        assert!(matches!(reads(&Grok, "", said), Some(Answer::SignedOut(_))));
    }
}
