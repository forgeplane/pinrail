//! Codex: what each of its hooks reports about its session. The
//! fields are those of `codex-rs/hooks/schema/generated/`.

use std::path::Path;

use serde_json::{Value, json};

use crate::agent::{
    Agent, Env, PASTE_AND_ENTER, StartPlan, StartRequest, SubmitPlan, push_task, resumable_id, spec,
};
use crate::hooks::{HookEvent, HookReport, TurnEnd, WaitKind, common, start_source, summary, text};
use crate::integration::{HookEntry, Integration, Kind, Layout, OwnFile};
use crate::registry::AgentSpec;
use crate::usage::{Answer, Limit, Printed, UsageCheck, from_epoch, period, plan_name};

pub struct Codex;

/// Codex's rule for the `pinrail` command: run it outside the sandbox, which
/// turns the network off, so that it reaches the app. Codex applies a rule
/// only to a plain command, not to one in a pipe or a heredoc.
const PINRAIL_RULE: &str = "\
# Written by Pinrail. Codex runs the pinrail command outside its sandbox,
# so that the command can reach the Pinrail app.
prefix_rule(pattern=[\"pinrail\"], decision=\"allow\")
";

/// The start of the rule file's first line, which marks it as Pinrail's.
const RULE_MARKER: &str = "# Written by Pinrail.";

/// Codex's folder: `$CODEX_HOME`, or `~/.codex`.
fn codex_home(home: &Path, env: Env) -> std::path::PathBuf {
    env("CODEX_HOME")
        .filter(|h| !h.trim().is_empty())
        .map(Into::into)
        .unwrap_or_else(|| home.join(".codex"))
}

impl Agent for Codex {
    fn spec(&self) -> &'static AgentSpec {
        spec("codex")
    }

    /// The app server's `account/rateLimits/read`.
    fn usage_check(&self) -> Option<UsageCheck> {
        let messages = [
            json!({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                   "params": {"clientInfo": {"name": "pinrail", "version": env!("CARGO_PKG_VERSION")}}}),
            json!({"jsonrpc": "2.0", "method": "initialized"}),
            json!({"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read"}),
        ];
        Some(UsageCheck {
            args: vec!["app-server".into()],
            input: messages.map(|m| format!("{m}\n")).concat(),
            read: read_usage,
        })
    }

    fn config_folder(&self, home: &Path, env: Env) -> Option<std::path::PathBuf> {
        Some(codex_home(home, env))
    }

    fn parse_hook(&self, event: &str, input: &Value, _env: Env) -> Option<HookReport> {
        // a subagent's hook carries the root session's id, and does not
        // speak for it
        if input.get("agent_id").is_some() {
            return None;
        }
        let session = text(input, "session_id")?;
        let mut detail = common(input);
        let event = match event {
            "session-start" => HookEvent::Started {
                source: start_source(input)?,
            },
            "prompt" => {
                detail.prompt = text(input, "prompt");
                HookEvent::Prompt
            }
            "tool" => HookEvent::Working,
            "permission" => {
                detail.tool = text(input, "tool_name");
                detail.summary = summary(input.get("tool_input"));
                HookEvent::NeedsInput {
                    kind: WaitKind::Permission,
                }
            }
            "interrupt" => HookEvent::TurnEnded {
                end: TurnEnd::Interrupted,
            },
            "stop" => {
                detail.reply = text(input, "last_assistant_message");
                HookEvent::TurnEnded { end: TurnEnd::Done }
            }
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

    /// Codex's `UserPromptSubmit` hook adds `additionalContext` to the
    /// turn as context for the model.
    fn prompt_context(&self, note: &str) -> Option<String> {
        Some(
            serde_json::json!({
                "hookSpecificOutput": {
                    "hookEventName": "UserPromptSubmit",
                    "additionalContext": note,
                }
            })
            .to_string(),
        )
    }

    /// Pinrail's groups in Codex's hooks file, `~/.codex/hooks.json` (or
    /// `$CODEX_HOME/hooks.json`), beside the person's: for the start of a
    /// session, each prompt, each finished tool call, a permission, an
    /// interrupt, and the end of each turn and of the session. Codex runs
    /// them without waiting, except at the end of the session, which it
    /// cannot run in the background, and each prompt, whose hook adds
    /// Pinrail's note to the turn. Codex runs no hook until the person has
    /// trusted it.
    fn integration(&self, home: &Path, env: Env) -> Option<Integration> {
        let entry = |event, hook| HookEntry::new("codex", event, None, hook);
        Some(Integration {
            kind: Kind::Hooks,
            file: codex_home(home, env).join("hooks.json"),
            layout: Layout::Settings,
            entries: vec![
                entry("SessionStart", "session-start").in_background(),
                entry("UserPromptSubmit", "prompt"),
                entry("PostToolUse", "tool").in_background(),
                entry("PermissionRequest", "permission").in_background(),
                entry("Interrupt", "interrupt").in_background(),
                entry("Stop", "stop").in_background(),
                entry("SessionEnd", "session-end"),
            ],
        })
    }

    /// A rule file of Pinrail's own in Codex's rules folder, which lets the
    /// skill's `pinrail` commands out of Codex's sandbox.
    fn skill_files(&self, home: &Path, env: Env) -> Vec<OwnFile> {
        vec![OwnFile {
            path: codex_home(home, env).join("rules").join("pinrail.rules"),
            text: PINRAIL_RULE,
            marker: RULE_MARKER,
        }]
    }

    /// Through Codex's app server, started in the login shell, so that the
    /// person does not have to trust Pinrail's hooks at Codex's next start.
    fn trust_hooks(
        &self,
        plan: &Integration,
        shell: &dyn Fn(&str) -> std::process::Command,
    ) -> Result<usize, String> {
        super::codex_trust::trust(plan, shell("codex app-server"))
    }

    /// Through Codex's app server, as for trusting them.
    fn untrust_hooks(
        &self,
        plan: &Integration,
        shell: &dyn Fn(&str) -> std::process::Command,
    ) -> Result<usize, String> {
        super::codex_trust::untrust(plan, shell("codex app-server"))
    }

    /// `codex --no-daemon [extra args] [task]`. Without the daemon, the
    /// session, its hooks and its tool commands run in the terminal's own
    /// process, so they see the run's environment. Codex chooses the
    /// session's id, which the run learns from its first `SessionStart`.
    fn start(&self, request: &StartRequest) -> Option<StartPlan> {
        let mut argv = vec!["codex".to_string(), "--no-daemon".to_string()];
        argv.extend(request.extra_args.iter().cloned());
        push_task(&mut argv, request.task);
        Some(StartPlan {
            argv,
            session: None,
            type_task: None,
        })
    }

    /// `codex --no-daemon resume <id>`.
    fn resume(&self, session: &str) -> Option<Vec<String>> {
        resumable_id(session).then(|| {
            ["codex", "--no-daemon", "resume", session]
                .map(str::to_string)
                .to_vec()
        })
    }

    /// `codex --no-daemon [extra args] resume <id>`: the person's arguments
    /// are Codex's own options, which go before its `resume` command.
    fn resume_with(&self, session: &str, extra: &[String]) -> Option<Vec<String>> {
        let mut argv = self.resume(session)?;
        let at = argv.iter().position(|a| a == "resume")?;
        argv.splice(at..at, extra.iter().cloned());
        Some(argv)
    }

    /// A bracketed paste and Enter, confirmed by `UserPromptSubmit`.
    fn submit(&self) -> Option<SubmitPlan> {
        Some(PASTE_AND_ENTER)
    }

    fn skip_checks_flags(&self) -> &'static [&'static str] {
        &[
            "--dangerously-bypass-approvals-and-sandbox",
            "--dangerously-bypass-hook-trust",
        ]
    }

    /// An example of the person's arguments, from its `--help`.
    fn args_example(&self) -> Option<&'static str> {
        Some("--model o3")
    }
}

/// The limits in the app server's answer: Codex's own, then those of single
/// models, each with up to two periods.
fn read_usage(printed: &Printed) -> Option<Answer> {
    let answer = printed.messages().find(|m| m["id"] == 2)?;
    if let Some(error) = answer.get("error") {
        return error["message"]
            .as_str()
            .is_some_and(|m| m.contains("authentication"))
            .then_some(Answer::SignedOut(
                "Run `codex login` with a ChatGPT account to see its limits.",
            ));
    }
    let result = &answer["result"];
    let own = &result["rateLimits"];
    let others = result["rateLimitsByLimitId"]
        .as_object()
        .into_iter()
        .flat_map(|all| all.values())
        .filter(|other| other["limitId"] != own["limitId"]);
    let mut limits = Vec::new();
    for group in std::iter::once(own).chain(others) {
        let id = group["limitId"].as_str().unwrap_or("codex");
        for part in ["primary", "secondary"] {
            let window = &group[part];
            let Some(used) = window["usedPercent"].as_f64() else {
                continue;
            };
            let minutes = window["windowDurationMins"].as_u64();
            limits.push(Limit {
                id: format!("{id}_{part}"),
                label: minutes.map_or_else(|| "Plan".into(), period),
                scope: group["limitName"].as_str().map(str::to_string),
                window_minutes: minutes,
                used_percent: used.clamp(0.0, 100.0),
                resets_at: from_epoch(&window["resetsAt"]),
            });
        }
    }
    let resets = result["rateLimitResetCredits"]["availableCount"].as_u64();
    Some(Answer::Limits {
        plan: own["planType"].as_str().and_then(plan_name),
        limits,
        message: match resets {
            None | Some(0) => None,
            Some(1) => Some("1 free reset".into()),
            Some(n) => Some(format!("{n} free resets")),
        },
    })
}

#[cfg(test)]
mod tests {
    use crate::usage::tests::{lines, reads};
    use std::fs;

    use super::*;

    #[test]
    fn it_knows_the_flags_that_turn_its_checks_off() {
        crate::agent::testing::recognizes(
            &Codex,
            &[
                (
                    &["--dangerously-bypass-approvals-and-sandbox"],
                    "--dangerously-bypass-approvals-and-sandbox",
                ),
                (
                    &["--dangerously-bypass-hook-trust=true"],
                    "--dangerously-bypass-hook-trust=true",
                ),
            ],
            &[&["--model", "o3"]],
        );
    }
    use crate::connection::SkillFiles;
    use crate::connection::testing::{Case, connects_and_removes, env, home_with, no_shell, skill};

    #[test]
    fn it_is_connected_and_removed_with_its_hooks_trusted() {
        let trust = tempfile::tempdir().unwrap();
        let out = trust.path().join("write.json");
        let case = Case {
            config: ".codex",
            skills: ".codex/skills",
            reporting: Some(".codex/hooks.json"),
            theirs: Some(
                r#"{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "my-own-stop"}]}]}}"#,
            ),
        };
        // connecting trusts the hooks through Codex's app server, run in
        // the login shell; codex_trust's tests cover what it says to it
        let started = std::cell::Cell::new(0);
        let shell = |line: &str| {
            assert_eq!(line, "codex app-server");
            started.set(started.get() + 1);
            super::super::codex_trust::fake_app_server(&out)
        };
        connects_and_removes(&Codex, &case, &shell);
        // once for each connect, and once to remove its trust
        assert_eq!(started.get(), 3);
    }

    /// Codex's app server as the fake answers it, keeping what it was
    /// asked in a folder of the test's own.
    fn app_server(_: &str) -> std::process::Command {
        let out =
            std::env::temp_dir().join(format!("pinrail-codex-trust-{}.json", std::process::id()));
        super::super::codex_trust::fake_app_server(&out)
    }

    #[test]
    fn it_gets_a_rule_for_the_pinrail_command_with_its_skill() {
        let home = home_with(&[".codex"]);
        let home = home.path();
        let files = skill("abc");
        let skill = SkillFiles {
            files: &files,
            sha: "abc",
        };
        let rule = home.join(".codex/rules/pinrail.rules");
        Codex.connect(home, &env, &skill, &app_server).unwrap();
        let text = fs::read_to_string(&rule).unwrap();
        assert!(
            text.contains(r#"prefix_rule(pattern=["pinrail"], decision="allow")"#),
            "{text}"
        );
        // without its rule, the skill is outdated, and updating writes it
        fs::remove_file(&rule).unwrap();
        assert_eq!(
            Codex.skill_state(home, &env, "abc"),
            crate::connection::SkillState::Outdated
        );
        Codex.connect(home, &env, &skill, &app_server).unwrap();
        assert_eq!(
            Codex.skill_state(home, &env, "abc"),
            crate::connection::SkillState::Connected
        );

        Codex.disconnect(home, &env, &app_server).unwrap();
        assert!(!rule.exists());
    }

    #[test]
    fn a_rule_file_of_the_person_s_own_is_left_alone() {
        let home = home_with(&[".codex/rules"]);
        let home = home.path();
        let rule = home.join(".codex/rules/pinrail.rules");
        let theirs = "prefix_rule(pattern=[\"pinrail\", \"status\"], decision=\"allow\")\n";
        fs::write(&rule, theirs).unwrap();
        let files = skill("abc");
        let skill = SkillFiles {
            files: &files,
            sha: "abc",
        };
        assert!(Codex.connect(home, &env, &skill, &no_shell).is_err());
        assert_eq!(fs::read_to_string(&rule).unwrap(), theirs);
        Codex.disconnect(home, &env, &app_server).unwrap();
        assert_eq!(fs::read_to_string(&rule).unwrap(), theirs);
    }

    #[test]
    fn the_limits_are_read_from_the_app_server() {
        let answer = r#"{"id":1,"result":{"userAgent":"pinrail"}}
{"method":"skills/changed","params":{}}
{"id":2,"result":{"rateLimits":{"limitId":"codex","limitName":null,"primary":{"usedPercent":0,"windowDurationMins":300,"resetsAt":1797690987},"secondary":{"usedPercent":10,"windowDurationMins":10080,"resetsAt":1798024895},"planType":"plus"},"rateLimitsByLimitId":{"codex":{"limitId":"codex","primary":{"usedPercent":0,"windowDurationMins":300}},"codex_spark":{"limitId":"codex_spark","limitName":"Spark","primary":{"usedPercent":60,"windowDurationMins":300,"resetsAt":1797690987},"secondary":null}},"rateLimitResetCredits":{"availableCount":1}}}"#;
        let read = reads(&Codex, answer, "");
        let Some(Answer::Limits { plan, message, .. }) = &read else {
            panic!("{read:?}");
        };
        assert_eq!(plan.as_deref(), Some("Plus"));
        assert_eq!(message.as_deref(), Some("1 free reset"));
        assert_eq!(
            lines(read),
            [
                "5-hour - 0 2026-12-19T14:36:27Z",
                "Weekly - 10 2026-12-23T11:21:35Z",
                "5-hour Spark 60 2026-12-19T14:36:27Z",
            ]
        );
    }

    #[test]
    fn without_a_chatgpt_account_it_has_no_limits_to_show() {
        let answer = r#"{"id":2,"error":{"code":-32600,"message":"codex account authentication required to read rate limits"}}"#;
        assert!(matches!(
            reads(&Codex, answer, ""),
            Some(Answer::SignedOut(_))
        ));
        let answer = r#"{"id":2,"error":{"code":-32601,"message":"method not found"}}"#;
        assert_eq!(reads(&Codex, answer, ""), None);
    }
}
