//! Antigravity CLI (`agy`): what each of its hooks reports about its
//! conversation. Its hooks carry camelCase fields, start a conversation at
//! its first prompt rather than at launch, and carry no reply, which its
//! transcript holds. Checked live against agy 1.5.12.

use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use serde_json::Value;

use crate::agent::{
    Agent, BlockedCheck, Env, PASTE_AND_ENTER, StartPlan, StartRequest, SubmitPlan, resumable_id,
    spec,
};
use crate::hooks::{Detail, HookEvent, HookReport, StartSource, TurnEnd, text};
use crate::integration::{HookEntry, Integration, Kind, Layout};
use crate::registry::AgentSpec;
use crate::usage::{Answer, Limit, Printed, UsageCheck, period, plan_name, utc};

pub struct Antigravity;

/// The most of a transcript's end read for the reply: agy writes a line
/// per step, and the reply is among the last.
const TRANSCRIPT_TAIL: u64 = 1024 * 1024;

impl Agent for Antigravity {
    fn spec(&self) -> &'static AgentSpec {
        spec("antigravity")
    }

    /// `agy usage --json`.
    fn usage_check(&self) -> Option<UsageCheck> {
        Some(UsageCheck {
            args: vec!["usage".into(), "--json".into()],
            input: String::new(),
            read: read_usage,
        })
    }

    fn parse_hook(&self, event: &str, input: &Value, env: Env) -> Option<HookReport> {
        let session = text(input, "conversationId")?;
        // only the conversation's own hooks: agy runs them with its id in the
        // environment, and a subagent never receives a user prompt so its
        // lastUserInput is empty on every hook
        if env("ANTIGRAVITY_CONVERSATION_ID").as_deref() != Some(session.as_str())
            || text(input, "lastUserInput").is_none()
        {
            return None;
        }
        let mut detail = Detail {
            transcript_path: text(input, "transcriptPath"),
            cwd: text(input, "cwd"),
            ..Detail::default()
        };
        let event = match event {
            // at the first prompt of a new conversation; a resumed one
            // fires none
            "session-start" => HookEvent::Started {
                source: StartSource::Startup,
            },
            // each model call; the first of a turn carries its prompt and the
            // step count where the turn begins in the transcript, except in a
            // turn that a system message started, such as a background task's
            // end, where agy repeats the last prompt
            "invocation" if input.get("invocationNum")?.as_i64()? == 0 => {
                detail.turn_id = input
                    .get("initialNumSteps")
                    .and_then(Value::as_u64)
                    .map(|n| n.to_string());
                let prompt = text(input, "lastUserInput");
                let woken = match (&detail.transcript_path, &prompt) {
                    (Some(path), Some(prompt)) => woken_after(Path::new(path), prompt),
                    _ => false,
                };
                if !woken {
                    detail.prompt = prompt;
                }
                HookEvent::Prompt
            }
            "invocation" | "tool-done" => HookEvent::Working,
            "stop" => {
                let reason = text(input, "terminationReason").unwrap_or_default();
                let end = match reason.to_ascii_uppercase().as_str() {
                    "USER_CANCELED" => TurnEnd::Interrupted,
                    "ERROR"
                    | "MAX_INVOCATIONS"
                    | "MAX_FORCED_INVOCATIONS"
                    | "MAX_TOKEN_BUDGET_EXCEEDED"
                    | "MAX_STEPS_EXCEEDED" => TurnEnd::Failed,
                    _ => TurnEnd::Done,
                };
                match end {
                    TurnEnd::Done => {
                        detail.reply = detail
                            .transcript_path
                            .as_deref()
                            .and_then(|path| reply(Path::new(path)));
                    }
                    TurnEnd::Failed => {
                        detail.error =
                            text(input, "error").or(Some(reason).filter(|r| !r.is_empty()));
                    }
                    TurnEnd::Interrupted => {}
                }
                HookEvent::TurnEnded { end }
            }
            _ => return None,
        };
        Some(HookReport {
            session,
            event,
            detail,
        })
    }

    /// Earlier versions of Pinrail wrote the skill under `~/.gemini/config/skills`.
    fn legacy_skill_paths(&self, home: &Path) -> Vec<std::path::PathBuf> {
        vec![home.join(".gemini/config/skills/pinrail/SKILL.md")]
    }

    /// agy's `PreInvocation` hook adds a system message to the conversation
    /// with `injectSteps`. It stays in the conversation, so the note is
    /// sent only when the shared tabs changed.
    fn prompt_context(&self, note: &str) -> Option<String> {
        Some(
            serde_json::json!({
                "injectSteps": [{ "systemMessage": { "systemMessage": note, "metadata": {} } }]
            })
            .to_string(),
        )
    }

    /// A hook named `pinrail` in agy's global hooks file,
    /// `~/.gemini/config/hooks.json`, beside the person's own: for the
    /// start of a conversation, each model call, each tool call that ends,
    /// and the end of each turn. agy has no hook for a permission or a
    /// question: its terminal's OSC 7501 records say when it waits.
    fn integration(&self, home: &Path, _env: Env) -> Option<Integration> {
        let entry = |event, matcher, hook| HookEntry::new("antigravity", event, matcher, hook);
        Some(Integration {
            kind: Kind::Hooks,
            file: home.join(".gemini").join("config").join("hooks.json"),
            layout: Layout::Named("pinrail"),
            entries: vec![
                entry("SessionStart", None, "session-start"),
                entry("PreInvocation", None, "invocation"),
                entry("PostToolUse", Some("*"), "tool-done"),
                entry("Stop", None, "stop"),
            ],
        })
    }

    /// `agy [extra args] [--prompt-interactive=<task>]`: agy ignores a bare
    /// argument, and the task as one `=` argument is never read as a flag.
    /// agy chooses the conversation's id, which the run learns from its
    /// first `SessionStart`.
    fn start(&self, request: &StartRequest) -> Option<StartPlan> {
        let mut argv = vec!["agy".to_string()];
        argv.extend(request.extra_args.iter().cloned());
        if let Some(task) = request.task.filter(|t| !t.trim().is_empty()) {
            argv.push(format!("--prompt-interactive={task}"));
        }
        Some(StartPlan {
            argv,
            session: None,
            type_task: None,
        })
    }

    /// `agy --conversation=<id>`. An id agy does not know starts a new
    /// conversation, whose first `SessionStart` moves the run to it.
    fn resume(&self, session: &str) -> Option<Vec<String>> {
        resumable_id(session).then(|| vec!["agy".to_string(), format!("--conversation={session}")])
    }

    /// A folder added to the workspace is not asked about, and agy does not
    /// remember it.
    fn trust_args(&self, folder: &str) -> Vec<String> {
        vec!["--add-dir".to_string(), folder.to_string()]
    }

    /// The flags Pinrail sets to name, resume or prompt the session.
    fn own_flags(&self) -> &'static [&'static str] {
        &["--conversation", "--prompt-interactive"]
    }

    /// The flag that turns its permission checks off, from its `--help`.
    fn skip_checks_flags(&self) -> &'static [&'static str] {
        &["--dangerously-skip-permissions"]
    }

    /// An example of the person's arguments, from its `--help`.
    fn args_example(&self) -> Option<&'static str> {
        Some("--sandbox")
    }

    /// A bracketed paste and Enter, which agy takes as one prompt with its
    /// line breaks; the turn's first `PreInvocation` carries it.
    fn submit(&self) -> Option<SubmitPlan> {
        Some(SubmitPlan {
            confirms: Some("invocation"),
            // it reports a plan approval while it is idle: `check_blocked`
            trusts_blocked: false,
            ..PASTE_AND_ENTER
        })
    }

    /// Resuming or switching to an existing conversation fires no session
    /// start: its first prompt is the first sign.
    fn prompt_may_start_session(&self) -> bool {
        true
    }

    fn turn_reply(&self, transcript: &Path, agent_turn: Option<&str>) -> Option<String> {
        let since = agent_turn.and_then(|s| s.parse::<u64>().ok());
        reply_since(transcript, since)
    }

    /// Antigravity CLI emits OSC 7501 `blocked:kind=permission:msg=Approve plan`
    /// whenever an unreviewed `userFacing` Markdown artifact exists in the
    /// conversation's brain folder, even if `RequestFeedback` was `false` or
    /// the artifact is from an earlier turn and the TUI is sitting idle at a
    /// normal `>` prompt. Cross-check against the latest turn in the
    /// transcript so only genuine plan approvals show as needing permission.
    fn check_blocked(
        &self,
        kind: &str,
        summary: Option<&str>,
        transcript: Option<&Path>,
    ) -> BlockedCheck {
        if kind != "permission"
            || !summary.is_some_and(|s| s.trim().eq_ignore_ascii_case("approve plan"))
        {
            return BlockedCheck::Waiting;
        }
        let Some(steps) = transcript.and_then(last_steps).filter(|s| !s.is_empty()) else {
            return BlockedCheck::Waiting;
        };
        if awaiting_plan_approval(&steps) {
            return BlockedCheck::Waiting;
        }
        if is_final_reply(&steps[0]) {
            BlockedCheck::TurnDone
        } else {
            BlockedCheck::Ignore
        }
    }
}

/// The limits in what `agy usage --json` prints: for each group of models,
/// a weekly and a 5-hour one.
fn read_usage(printed: &Printed) -> Option<Answer> {
    if printed.err.contains("sign in") {
        return Some(Answer::SignedOut(
            "Run `agy` and sign in to see its limits.",
        ));
    }
    let usage: Value = serde_json::from_str(printed.out.trim()).ok()?;
    let mut limits: Vec<Limit> = Vec::new();
    for group in usage["command"]["data"]["groups"].as_array()? {
        let scope = group["name"]
            .as_str()
            .map(|name| name.trim_end_matches(" Models").trim_end_matches(" models"));
        let first = limits.len();
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let resets_at = utc(&bucket["reset_time"]);
            let left = match bucket["remaining_fraction"].as_f64() {
                Some(left) => left,
                // a fraction of 0 is left out of the answer
                None if resets_at.is_some() => 0.0,
                None => continue,
            };
            let window = bucket["window"].as_str().unwrap_or_default();
            let minutes = match window {
                "5h" => Some(300),
                "weekly" => Some(10080),
                _ => None,
            };
            limits.push(Limit {
                id: bucket["id"].as_str().unwrap_or(window).to_string(),
                label: minutes
                    .map(period)
                    .or_else(|| plan_name(window))
                    .unwrap_or_else(|| "Plan".into()),
                scope: scope.map(str::to_string),
                window_minutes: minutes,
                used_percent: ((1.0 - left) * 1000.0).round().clamp(0.0, 1000.0) / 10.0,
                resets_at,
            });
        }
        // the shortest period first, as the other agents have them
        limits[first..].sort_by_key(|limit| limit.window_minutes);
    }
    Some(Answer::Limits {
        plan: None,
        limits,
        message: None,
    })
}

/// The steps at the transcript's end, newest first.
fn last_steps(transcript: &Path) -> Option<Vec<Value>> {
    let mut file = std::fs::File::open(transcript).ok()?;
    let length = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(TRANSCRIPT_TAIL)))
        .ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    Some(
        String::from_utf8_lossy(&bytes)
            .lines()
            .rev()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .collect(),
    )
}

/// Whether a system message started the turn after the person's `prompt`:
/// the transcript's newest input is a system message, and the person's
/// newest one is `prompt`. A prompt the transcript does not hold yet is
/// the person's.
fn woken_after(transcript: &Path, prompt: &str) -> bool {
    let Some(steps) = last_steps(transcript) else {
        return false;
    };
    let kind = |step: &Value| step.get("type").and_then(Value::as_str).map(str::to_owned);
    let mut inputs = steps
        .iter()
        .filter(|step| matches!(kind(step).as_deref(), Some("USER_INPUT" | "SYSTEM_MESSAGE")));
    if inputs.next().and_then(kind).as_deref() != Some("SYSTEM_MESSAGE") {
        return false;
    }
    steps
        .iter()
        .find(|step| kind(step).as_deref() == Some("USER_INPUT"))
        .and_then(|step| text(step, "content"))
        .is_some_and(|content| request(&content) == prompt)
}

/// The person's words in a user input step, which newer agy wraps in
/// `<USER_REQUEST>` with metadata after it.
fn request(content: &str) -> &str {
    content
        .split_once("<USER_REQUEST>\n")
        .and_then(|(_, rest)| rest.split_once("\n</USER_REQUEST>"))
        .map_or(content, |(said, _)| said)
}

/// The agent's reply from the transcript agy keeps, without a stored turn
/// boundary (used standalone by `parse_hook("stop")`): scans back only to the
/// newest `USER_INPUT` or `SYSTEM_MESSAGE` so an empty turn never leaks a
/// prior turn's reply and a wake-up turn never duplicates the turn before it.
fn reply(transcript: &Path) -> Option<String> {
    reply_since(transcript, None)
}

/// The agent's reply text for the current turn from the transcript agy keeps.
///
/// When `since_step` is known (from `PreInvocation`'s `initialNumSteps`),
/// collects every final (no-tool-call) `PLANNER_RESPONSE` with non-empty text
/// at `step_index >= since_step` in chronological order, joined with a blank
/// line. This preserves earlier replies in the same turn even when a
/// background task's `SYSTEM_MESSAGE` arrived mid-turn before `Stop` fired,
/// while excluding earlier turns that ended with their own `Stop`. If no
/// tool-less response in the turn carries text, falls back to the last
/// response in the turn that has any text.
fn reply_since(transcript: &Path, since_step: Option<u64>) -> Option<String> {
    let steps = last_steps(transcript)?;
    let mut turn_steps: Vec<&Value> = Vec::new();
    for step in &steps {
        if let Some(start) = since_step {
            match step.get("step_index").and_then(Value::as_u64) {
                Some(idx) if idx < start => break,
                Some(_) => {}
                None if matches!(
                    step.get("type").and_then(Value::as_str),
                    Some("USER_INPUT" | "SYSTEM_MESSAGE")
                ) =>
                {
                    break;
                }
                None => {}
            }
        } else if matches!(
            step.get("type").and_then(Value::as_str),
            Some("USER_INPUT" | "SYSTEM_MESSAGE")
        ) {
            break;
        }
        turn_steps.push(step);
    }
    turn_steps.reverse();

    let mut final_replies: Vec<String> = Vec::new();
    let mut last_any: Option<String> = None;
    for step in turn_steps {
        if step.get("type").and_then(Value::as_str) != Some("PLANNER_RESPONSE") {
            continue;
        }
        let Some(content) = text(step, "content").filter(|c| !c.trim().is_empty()) else {
            continue;
        };
        let has_tool_calls = step
            .get("tool_calls")
            .and_then(Value::as_array)
            .is_some_and(|calls| !calls.is_empty());
        if !has_tool_calls {
            final_replies.push(content.clone());
        }
        last_any = Some(content);
    }
    if !final_replies.is_empty() {
        Some(final_replies.join("\n\n"))
    } else {
        last_any
    }
}

/// Whether the latest user turn in `steps` (newest first, up to the newest
/// `USER_INPUT`) actually asked the person to approve a plan or artifact.
fn awaiting_plan_approval(steps: &[Value]) -> bool {
    let mut seen_artifacts: HashSet<String> = HashSet::new();
    for step in steps {
        if step.get("type").and_then(Value::as_str) == Some("USER_INPUT") {
            break;
        }
        if let Some(status) = step.get("status").and_then(Value::as_str)
            && matches!(
                status.to_ascii_uppercase().as_str(),
                "WAITING" | "PENDING" | "WAITING_FOR_USER" | "BLOCKED"
            )
        {
            return true;
        }
        let Some(calls) = step.get("tool_calls").and_then(Value::as_array) else {
            continue;
        };
        for call in calls.iter().rev() {
            let Some(name) = call.get("name").and_then(Value::as_str) else {
                continue;
            };
            let args = call.get("args");
            match name {
                "exit_plan_mode" | "ExitPlanMode" => return true,
                "notify_user"
                    if args.is_some_and(|a| {
                        bool_arg(a, "BlockedOnUser") || bool_arg(a, "blockedOnUser")
                    }) =>
                {
                    return true;
                }
                "write_file" | "edit_file" => {
                    let Some(meta) = args.and_then(|a| a.get("ArtifactMetadata")) else {
                        continue;
                    };
                    // Only the newest write/edit to each artifact path in this
                    // turn decides whether feedback is still requested on it.
                    if let Some(path) = args.and_then(|a| a.get("Path")).and_then(unquote_arg)
                        && !seen_artifacts.insert(path)
                    {
                        continue;
                    }
                    if artifact_requests_feedback(meta) {
                        return true;
                    }
                }
                _ => {}
            }
        }
    }
    false
}

/// Whether `step` is a completed final assistant reply (no tool calls).
fn is_final_reply(step: &Value) -> bool {
    let has_tool_calls = step
        .get("tool_calls")
        .and_then(Value::as_array)
        .is_some_and(|calls| !calls.is_empty());
    step.get("type").and_then(Value::as_str) == Some("PLANNER_RESPONSE")
        && step
            .get("status")
            .and_then(Value::as_str)
            .is_some_and(|s| s.eq_ignore_ascii_case("DONE"))
        && !has_tool_calls
        && text(step, "content").is_some()
}

/// Whether a tool call's `ArtifactMetadata` (object or JSON-encoded string,
/// as agy writes in `transcript.jsonl`) has `RequestFeedback: true`.
fn artifact_requests_feedback(meta: &Value) -> bool {
    let check_obj = |obj: &Value| {
        obj.get("RequestFeedback")
            .or_else(|| obj.get("requestFeedback"))
            .and_then(Value::as_bool)
            .unwrap_or(false)
    };
    match meta {
        Value::Object(_) => check_obj(meta),
        Value::String(raw) => match serde_json::from_str::<Value>(raw) {
            Ok(parsed) => check_obj(&parsed),
            // Compact transcripts can truncate a long Summary field; agy
            // serializes RequestFeedback first, so check the prefix as fallback.
            Err(_) => {
                let compact: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
                compact.contains("\"RequestFeedback\":true")
                    || compact.contains("\"requestFeedback\":true")
            }
        },
        _ => false,
    }
}

fn bool_arg(args: &Value, key: &str) -> bool {
    match args.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s.trim().eq_ignore_ascii_case("true"),
        _ => false,
    }
}

fn unquote_arg(value: &Value) -> Option<String> {
    let raw = value.as_str()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    match serde_json::from_str::<String>(trimmed) {
        Ok(unquoted) if !unquoted.is_empty() => Some(unquoted),
        _ => Some(trimmed.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage::tests::{lines, reads};

    #[test]
    fn it_knows_the_flags_that_turn_its_checks_off() {
        crate::agent::testing::recognizes(
            &Antigravity,
            &[(
                &["--dangerously-skip-permissions"],
                "--dangerously-skip-permissions",
            )],
            &[&["--sandbox"]],
        );
    }
    use crate::connection::testing::{
        Case, assert_skill_present, connect, connects_and_removes, env, home_with, no_shell, skill,
    };

    #[test]
    fn it_is_connected_and_removed_with_its_named_hook() {
        let case = Case {
            config: ".gemini",
            skills: ".gemini/antigravity-cli/skills",
            reporting: Some(".gemini/config/hooks.json"),
            theirs: Some(
                r#"{"mine": {"PreInvocation": [{"command": "my-own-start", "type": "command"}]}}"#,
            ),
        };
        connects_and_removes(&Antigravity, &case, &no_shell);
    }

    #[test]
    fn connecting_removes_pinrails_skill_from_the_old_folder_first() {
        let home = home_with(&[".gemini"]);
        let home = home.path();
        let old = home.join(".gemini/config/skills/pinrail");
        for (rel, bytes) in skill("older") {
            let file = old.join(rel);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, bytes).unwrap();
        }

        connect(&Antigravity, home, &no_shell).unwrap();

        assert!(!old.exists(), "the old pinrail skill folder is removed");
        assert!(
            old.parent().unwrap().is_dir(),
            "the old skills folder itself stays"
        );
        assert_skill_present(&Antigravity, home);
    }

    #[test]
    fn connecting_leaves_the_persons_own_skill_in_the_old_folder_alone() {
        let home = home_with(&[".gemini"]);
        let home = home.path();
        let old = home.join(".gemini/config/skills/pinrail/SKILL.md");
        std::fs::create_dir_all(old.parent().unwrap()).unwrap();
        let theirs = "---\nname: pinrail\n---\nMy own skill.\n";
        std::fs::write(&old, theirs).unwrap();

        connect(&Antigravity, home, &no_shell).unwrap();

        assert_eq!(std::fs::read_to_string(&old).unwrap(), theirs);
        assert_skill_present(&Antigravity, home);
    }

    #[test]
    fn disconnecting_also_removes_pinrails_skill_from_the_old_folder() {
        let home = home_with(&[".gemini"]);
        let home = home.path();
        let old = home.join(".gemini/config/skills/pinrail");
        for (rel, bytes) in skill("older") {
            let file = old.join(rel);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, bytes).unwrap();
        }

        Antigravity.disconnect(home, &env, &no_shell).unwrap();

        assert!(!old.exists());
    }

    fn write_transcript(lines: &[&str]) -> tempfile::NamedTempFile {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        use std::io::Write;
        for line in lines {
            writeln!(file, "{line}").unwrap();
        }
        file.flush().unwrap();
        file
    }

    #[test]
    fn approve_plan_with_non_blocking_artifact_returns_turn_done() {
        let file = write_transcript(&[
            r#"{"step_index":1,"type":"USER_INPUT","status":"DONE","content":"Write script"}"#,
            r#"{"step_index":2,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"write_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":false,\"Summary\":\"Script\",\"UserFacing\":true}","Path":"\"/brain/script.md\""}}]}"#,
            r#"{"step_index":3,"type":"GENERIC","status":"DONE","content":"Created file."}"#,
            r#"{"step_index":4,"type":"PLANNER_RESPONSE","status":"DONE","content":"All set."}"#,
        ]);
        assert_eq!(
            Antigravity.check_blocked("permission", Some("Approve plan"), Some(file.path())),
            BlockedCheck::TurnDone
        );
    }

    #[test]
    fn approve_plan_mid_turn_with_non_blocking_artifact_is_ignored() {
        let file = write_transcript(&[
            r#"{"step_index":1,"type":"USER_INPUT","status":"DONE","content":"Write script"}"#,
            r#"{"step_index":2,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"write_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":false,\"Summary\":\"Script\",\"UserFacing\":true}","Path":"\"/brain/script.md\""}}]}"#,
            r#"{"step_index":3,"type":"GENERIC","status":"DONE","content":"Created file."}"#,
        ]);
        assert_eq!(
            Antigravity.check_blocked("permission", Some("Approve plan"), Some(file.path())),
            BlockedCheck::Ignore
        );
    }

    #[test]
    fn approve_plan_with_request_feedback_true_stays_waiting() {
        let file = write_transcript(&[
            r#"{"step_index":1,"type":"USER_INPUT","status":"DONE","content":"Plan refactor"}"#,
            r#"{"step_index":2,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"write_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":true,\"Summary\":\"Plan\",\"UserFacing\":true}","Path":"\"/brain/implementation_plan.md\""}}]}"#,
            r#"{"step_index":3,"type":"GENERIC","status":"DONE","content":"Created file."}"#,
            r#"{"step_index":4,"type":"PLANNER_RESPONSE","status":"DONE","content":"Please review the plan."}"#,
        ]);
        assert_eq!(
            Antigravity.check_blocked("permission", Some("Approve plan"), Some(file.path())),
            BlockedCheck::Waiting
        );
    }

    #[test]
    fn approve_plan_with_truncated_request_feedback_true_stays_waiting() {
        let file = write_transcript(&[
            r#"{"step_index":1,"type":"USER_INPUT","status":"DONE","content":"Plan refactor"}"#,
            r#"{"step_index":2,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"write_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":true,\"Summary\":\"Very long truncated...","Path":"\"/brain/implementation_plan.md\""}}]}"#,
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","content":"Please review."}"#,
        ]);
        assert_eq!(
            Antigravity.check_blocked("permission", Some("Approve plan"), Some(file.path())),
            BlockedCheck::Waiting
        );
    }

    #[test]
    fn approve_plan_ignores_stale_request_feedback_from_earlier_turn() {
        let file = write_transcript(&[
            r#"{"step_index":1,"type":"USER_INPUT","status":"DONE","content":"Plan refactor"}"#,
            r#"{"step_index":2,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"write_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":true,\"Summary\":\"Plan\",\"UserFacing\":true}","Path":"\"/brain/implementation_plan.md\""}}]}"#,
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","content":"Please review."}"#,
            r#"{"step_index":4,"type":"USER_INPUT","status":"DONE","content":"Looks good, go ahead"}"#,
            r#"{"step_index":5,"type":"PLANNER_RESPONSE","status":"DONE","content":"Done."}"#,
        ]);
        assert_eq!(
            Antigravity.check_blocked("permission", Some("Approve plan"), Some(file.path())),
            BlockedCheck::TurnDone
        );
    }

    #[test]
    fn approve_plan_uses_latest_write_for_same_artifact_in_same_turn() {
        let file = write_transcript(&[
            r#"{"step_index":1,"type":"USER_INPUT","status":"DONE","content":"Draft plan"}"#,
            r#"{"step_index":2,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"write_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":true,\"Summary\":\"Plan\",\"UserFacing\":true}","Path":"\"/brain/plan.md\""}}]}"#,
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"edit_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":false,\"Summary\":\"Updated\",\"UserFacing\":true}","Path":"\"/brain/plan.md\""}}]}"#,
            r#"{"step_index":4,"type":"PLANNER_RESPONSE","status":"DONE","content":"Updated."}"#,
        ]);
        assert_eq!(
            Antigravity.check_blocked("permission", Some("Approve plan"), Some(file.path())),
            BlockedCheck::TurnDone
        );
    }

    #[test]
    fn non_plan_permissions_and_missing_transcripts_stay_waiting() {
        let file = write_transcript(&[
            r#"{"step_index":1,"type":"USER_INPUT","status":"DONE","content":"Run tests"}"#,
            r#"{"step_index":2,"type":"PLANNER_RESPONSE","status":"DONE","content":"All green."}"#,
        ]);
        assert_eq!(
            Antigravity.check_blocked(
                "permission",
                Some("Allow command: rm -rf"),
                Some(file.path())
            ),
            BlockedCheck::Waiting
        );
        assert_eq!(
            Antigravity.check_blocked("question", Some("Approve plan"), Some(file.path())),
            BlockedCheck::Waiting
        );
        assert_eq!(
            Antigravity.check_blocked("permission", Some("Approve plan"), None),
            BlockedCheck::Waiting
        );
    }

    #[test]
    fn empty_reply_turn_does_not_leak_previous_turn_reply() {
        let file = write_transcript(&[
            r#"{"step_index":0,"type":"USER_INPUT","status":"DONE","content":"First prompt"}"#,
            r#"{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","content":"Earlier reply."}"#,
            r#"{"step_index":2,"type":"USER_INPUT","status":"DONE","content":"Second prompt"}"#,
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"run_command"}]}"#,
            r#"{"step_index":4,"type":"GENERIC","status":"DONE","content":"ok"}"#,
        ]);
        assert_eq!(reply(file.path()), None);
    }

    #[test]
    fn first_invocation_records_initial_num_steps_as_turn_id() {
        let input = serde_json::json!({
            "conversationId": "conv-1",
            "cwd": "/work/app",
            "invocationNum": 0,
            "initialNumSteps": 2054,
            "lastUserInput": "Give me instructions",
        });
        let report = Antigravity
            .parse_hook("invocation", &input, &|k| {
                (k == "ANTIGRAVITY_CONVERSATION_ID").then(|| "conv-1".to_string())
            })
            .unwrap();
        assert_eq!(report.event, HookEvent::Prompt);
        assert_eq!(report.detail.turn_id.as_deref(), Some("2054"));
    }

    #[test]
    fn turn_reply_joins_multiple_replies_across_mid_turn_system_message() {
        let file = write_transcript(&[
            r#"{"step_index":2053,"type":"USER_INPUT","status":"DONE","content":"Give me CWS instructions"}"#,
            r#"{"step_index":2054,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"run_command"}]}"#,
            r#"{"step_index":2063,"type":"PLANNER_RESPONSE","status":"DONE","content":"Here is the full step-by-step guide."}"#,
            r#"{"step_index":2064,"type":"SYSTEM_MESSAGE","status":"DONE","content":"Background task finished."}"#,
            r#"{"step_index":2065,"type":"PLANNER_RESPONSE","status":"DONE","content":"Quick note from the repo check."}"#,
        ]);
        assert_eq!(
            Antigravity.turn_reply(file.path(), Some("2054")).as_deref(),
            Some("Here is the full step-by-step guide.\n\nQuick note from the repo check.")
        );
    }

    #[test]
    fn turn_reply_does_not_duplicate_earlier_turn_across_wakeup_stop() {
        let file = write_transcript(&[
            r#"{"step_index":2309,"type":"USER_INPUT","status":"DONE","content":"Send for review"}"#,
            r#"{"step_index":2310,"type":"PLANNER_RESPONSE","status":"DONE","content":"Submitted review."}"#,
            r#"{"step_index":2311,"type":"SYSTEM_MESSAGE","status":"DONE","content":"Review approved."}"#,
            r#"{"step_index":2312,"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"run_command"}]}"#,
            r#"{"step_index":2313,"type":"GENERIC","status":"DONE","content":"Done."}"#,
            r#"{"step_index":2314,"type":"PLANNER_RESPONSE","status":"DONE","content":"Marked item done."}"#,
        ]);
        // Turn 2 opened after step 2311 (initialNumSteps = 2312), so step 2310
        // from Turn 1 must not be repeated.
        assert_eq!(
            Antigravity.turn_reply(file.path(), Some("2312")).as_deref(),
            Some("Marked item done.")
        );
        // Standalone reply() without a stored turn_id also stops at SYSTEM_MESSAGE.
        assert_eq!(reply(file.path()).as_deref(), Some("Marked item done."));
    }

    #[test]
    fn turn_reply_prefers_final_replies_over_tool_call_progress_text() {
        let file = write_transcript(&[
            r#"{"step_index":10,"type":"USER_INPUT","status":"DONE","content":"Implement feature"}"#,
            r#"{"step_index":11,"type":"PLANNER_RESPONSE","status":"DONE","content":"Audited files. Next, I'll edit.","tool_calls":[{"name":"update_steps"},{"name":"edit_file"}]}"#,
            r#"{"step_index":12,"type":"GENERIC","status":"DONE","content":"Edited."}"#,
            r#"{"step_index":13,"type":"PLANNER_RESPONSE","status":"DONE","content":"Feature implemented and verified."}"#,
        ]);
        assert_eq!(
            Antigravity.turn_reply(file.path(), Some("11")).as_deref(),
            Some("Feature implemented and verified.")
        );

        // If a turn only produced text alongside tool calls, fall back to it.
        let tool_only = write_transcript(&[
            r#"{"step_index":10,"type":"USER_INPUT","status":"DONE","content":"Check status"}"#,
            r#"{"step_index":11,"type":"PLANNER_RESPONSE","status":"DONE","content":"Started background check.","tool_calls":[{"name":"run_command"}]}"#,
        ]);
        assert_eq!(
            Antigravity
                .turn_reply(tool_only.path(), Some("11"))
                .as_deref(),
            Some("Started background check.")
        );
    }

    #[test]
    fn the_limits_are_read_from_its_usage_command() {
        let answer = r#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.4560781419277191,"reset_time":"2026-12-20T09:41:29Z"},{"id":"gemini-5h","window":"5h","reset_time":"2026-12-19T13:07:32Z"}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-weekly","window":"weekly","remaining_fraction":1},{"id":"3p-5h","window":"5h"}]}]}}}"#;
        assert_eq!(
            lines(reads(&Antigravity, answer, "")),
            [
                // with nothing left, agy leaves the fraction out
                "5-hour Gemini 100 2026-12-19T13:07:32Z",
                "Weekly Gemini 54.4 2026-12-20T09:41:29Z",
                "Weekly Claude and GPT 0 -",
            ]
        );
    }

    #[test]
    fn signed_out_it_has_no_limits_to_show() {
        let said = "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n";
        assert!(matches!(
            reads(&Antigravity, "", said),
            Some(Answer::SignedOut(_))
        ));
        assert_eq!(reads(&Antigravity, "", "unknown command"), None);
    }
}
