//! How much of its subscription's limits an agent has used, asked of the
//! agent's own program: Pinrail never reads or sends its sign-in. Each
//! agent that can tell has a [`UsageCheck`], and all of them answer with
//! the same record, [`Usage`], which is all that the app reads.

use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use serde_json::Value;

/// An agent's limits, the same for every agent.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Usage {
    /// The agent's id, as the registry has it.
    pub agent: &'static str,
    /// The agent's name, as the app shows it.
    pub name: &'static str,
    pub status: UsageStatus,
    /// The subscription's plan, such as `Max`, when the agent tells it.
    pub plan: Option<String>,
    /// When the agent was asked.
    pub checked_at: String,
    pub limits: Vec<Limit>,
    /// A line for the person: how to sign in, why the check failed, or
    /// something to know about the limits.
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UsageStatus {
    /// The limits are in `limits`.
    Ok,
    /// The agent is not signed in with a subscription.
    SignedOut,
    /// The agent did not answer, or not as expected.
    Failed,
}

/// One limit of a subscription.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Limit {
    /// Names the limit among the agent's own.
    pub id: String,
    /// The limit's period, such as `5-hour` or `Weekly`.
    pub label: String,
    /// The models the limit is for, when it is not for all of them.
    pub scope: Option<String>,
    /// The length of the period, when it is known.
    pub window_minutes: Option<u64>,
    /// How much is used, from 0 to 100.
    pub used_percent: f64,
    /// When the limit starts again, in UTC.
    pub resets_at: Option<String>,
}

/// How to ask an agent's program for its limits.
pub struct UsageCheck {
    /// The program's arguments.
    pub args: Vec<String>,
    /// What is written to its standard input, which then stays open until
    /// the answer is read.
    pub input: String,
    /// Reads the answer in what the program has printed so far; `None`
    /// until the answer is there.
    pub read: fn(&Printed) -> Option<Answer>,
}

/// What an agent's program has printed so far.
#[derive(Default)]
pub struct Printed {
    pub out: String,
    /// What it printed to standard error, once it has ended.
    pub err: String,
}

impl Printed {
    /// The JSON messages printed one per line. Other lines are left out.
    pub fn messages(&self) -> impl Iterator<Item = Value> + '_ {
        self.out
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
    }
}

/// What an agent answers.
#[derive(Debug, PartialEq)]
pub enum Answer {
    Limits {
        plan: Option<String>,
        limits: Vec<Limit>,
        message: Option<String>,
    },
    /// Not signed in with a subscription, and what to do about it.
    SignedOut(&'static str),
}

/// Runs `command`, the agent's program, as `check` says, and returns the
/// agent's limits. It takes at most `within`.
pub fn ask(
    agent: &'static crate::AgentSpec,
    check: &UsageCheck,
    command: Command,
    within: Duration,
) -> Usage {
    let checked_at = iso(Utc::now());
    let (status, plan, limits, message) = match answer(check, command, within) {
        Ok(Answer::Limits {
            plan,
            limits,
            message,
        }) => (UsageStatus::Ok, plan, limits, message),
        Ok(Answer::SignedOut(how)) => (UsageStatus::SignedOut, None, Vec::new(), Some(how.into())),
        Err(why) => (UsageStatus::Failed, None, Vec::new(), Some(why)),
    };
    Usage {
        agent: agent.id,
        name: agent.label,
        status,
        plan,
        checked_at,
        limits,
        message,
    }
}

fn answer(check: &UsageCheck, mut command: Command, within: Duration) -> Result<Answer, String> {
    let until = Instant::now() + within;
    let mut child = command
        .args(&check.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("It did not start: {e}."))?;
    let mut stdin = child.stdin.take().expect("stdin is piped");
    // an agent that has already ended is read all the same
    let _ = stdin
        .write_all(check.input.as_bytes())
        .and_then(|()| stdin.flush());
    // an agent given nothing to read is told so
    let stdin = (!check.input.is_empty()).then_some(stdin);
    let out = chunks(child.stdout.take().expect("stdout is piped"));
    let err = chunks(child.stderr.take().expect("stderr is piped"));
    let answer = read(check, &out, &err, until);
    drop(stdin);
    end(&mut child);
    answer
}

fn read(
    check: &UsageCheck,
    out: &Receiver<Vec<u8>>,
    err: &Receiver<Vec<u8>>,
    until: Instant,
) -> Result<Answer, String> {
    let left = || until.saturating_duration_since(Instant::now());
    let mut printed = Printed::default();
    let mut bytes = Vec::new();
    loop {
        match out.recv_timeout(left()) {
            Ok(chunk) => {
                bytes.extend(chunk);
                printed.out = String::from_utf8_lossy(&bytes).into_owned();
                if let Some(answer) = (check.read)(&printed) {
                    return Ok(answer);
                }
            }
            Err(RecvTimeoutError::Timeout) => return Err("It did not answer in time.".into()),
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    let mut bytes = Vec::new();
    while let Ok(chunk) = err.recv_timeout(left()) {
        bytes.extend(chunk);
    }
    printed.err = String::from_utf8_lossy(&bytes).into_owned();
    (check.read)(&printed)
        .ok_or_else(|| "Its limits could not be read. An update of the agent may help.".into())
}

/// What `from` gives, as it comes, read on a thread of its own.
fn chunks(mut from: impl Read + Send + 'static) -> Receiver<Vec<u8>> {
    let (chunks, received) = channel();
    std::thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        while let Ok(n) = from.read(&mut buffer) {
            if n == 0 || chunks.send(buffer[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    received
}

/// Waits a moment for a program whose input has closed to end by itself,
/// so that one behind a launcher ends with it, and stops it otherwise.
fn end(child: &mut Child) {
    let until = Instant::now() + Duration::from_secs(1);
    while Instant::now() < until {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The name of a period of `minutes`, such as `5-hour`.
pub(crate) fn period(minutes: u64) -> String {
    match minutes {
        1440 => "Daily".into(),
        10080 => "Weekly".into(),
        40320..=44640 => "Monthly".into(),
        m if m % 1440 == 0 => format!("{}-day", m / 1440),
        m if m % 60 == 0 => format!("{}-hour", m / 60),
        m => format!("{m}-minute"),
    }
}

/// A plan's id as a name: `max` is `Max`, and `edu_plus` is `Edu plus`.
pub(crate) fn plan_name(id: &str) -> Option<String> {
    let text = id.trim().replace('_', " ");
    let mut chars = text.chars();
    let first = chars.next()?;
    Some(first.to_uppercase().collect::<String>() + chars.as_str())
}

/// A time with an offset, as the agents write it, in UTC.
pub(crate) fn utc(time: &Value) -> Option<String> {
    DateTime::parse_from_rfc3339(time.as_str()?)
        .ok()
        .map(|at| iso(at.with_timezone(&Utc)))
}

/// A time in seconds since 1970, in UTC.
pub(crate) fn from_epoch(seconds: &Value) -> Option<String> {
    DateTime::from_timestamp(seconds.as_i64()?, 0).map(iso)
}

fn iso(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Secs, true)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// What `agent` reads in `out` and `err`, the program having ended.
    pub fn reads(agent: &dyn crate::Agent, out: &str, err: &str) -> Option<Answer> {
        let check = agent.usage_check().expect("the agent tells its limits");
        (check.read)(&Printed {
            out: out.into(),
            err: err.into(),
        })
    }

    /// The limits in `answer`: the label, the models, how much is used and
    /// when each resets.
    pub fn lines(answer: Option<Answer>) -> Vec<String> {
        let Some(Answer::Limits { limits, .. }) = answer else {
            panic!("no limits: {answer:?}");
        };
        limits
            .iter()
            .map(|l| {
                format!(
                    "{} {} {} {}",
                    l.label,
                    l.scope.as_deref().unwrap_or("-"),
                    l.used_percent,
                    l.resets_at.as_deref().unwrap_or("-")
                )
            })
            .collect()
    }

    /// A check of a program in Node, which builds Pinrail and runs the same
    /// on every system.
    fn node(script: &str, input: &str) -> UsageCheck {
        UsageCheck {
            args: vec!["-e".into(), script.into()],
            input: input.into(),
            read: |printed| {
                if printed.err.contains("sign in") {
                    return Some(Answer::SignedOut("Sign in."));
                }
                let found = printed.messages().find(|m| m["plan"].is_string())?;
                Some(Answer::Limits {
                    plan: plan_name(found["plan"].as_str()?),
                    limits: Vec::new(),
                    message: None,
                })
            },
        }
    }

    fn asked(script: &str, input: &str, within: Duration) -> Usage {
        let agent = crate::find("codex").unwrap();
        ask(agent, &node(script, input), Command::new("node"), within)
    }

    const LONG: Duration = Duration::from_secs(20);

    #[test]
    fn the_answer_is_read_while_the_program_still_runs() {
        // it answers what it is sent, after a line of its own, and stays
        let script = r#"console.log("hello");
            process.stdin.on("data", (d) => console.log(JSON.stringify({plan: String(d).trim()})));
            setTimeout(() => {}, 60000);"#;
        let began = Instant::now();
        let usage = asked(script, "max\n", LONG);
        assert_eq!(usage.status, UsageStatus::Ok, "{usage:?}");
        assert_eq!(usage.plan.as_deref(), Some("Max"));
        assert_eq!(usage.agent, "codex");
        assert!(began.elapsed() < LONG, "waited for the program to end");
    }

    #[test]
    fn a_program_that_says_it_is_not_signed_in_is_signed_out() {
        let script = r#"console.error("please sign in"); process.exitCode = 1;"#;
        let usage = asked(script, "", LONG);
        assert_eq!(usage.status, UsageStatus::SignedOut);
        assert_eq!(usage.message.as_deref(), Some("Sign in."));
    }

    #[test]
    fn a_program_that_answers_otherwise_or_not_at_all_has_failed() {
        let usage = asked(r#"console.log("unknown command")"#, "", LONG);
        assert_eq!(usage.status, UsageStatus::Failed);
        let within = Duration::from_millis(300);
        let usage = asked("setTimeout(() => {}, 60000)", "", within);
        assert_eq!(usage.status, UsageStatus::Failed);
        assert_eq!(usage.message.as_deref(), Some("It did not answer in time."));
        let agent = crate::find("codex").unwrap();
        let missing = Command::new("/nonexistent/codex");
        let usage = ask(agent, &node("", ""), missing, LONG);
        assert_eq!(usage.status, UsageStatus::Failed);
    }

    #[test]
    fn a_period_is_named_by_its_length() {
        let names = [300, 1440, 10080, 43200, 4320, 90].map(period);
        assert_eq!(
            names,
            ["5-hour", "Daily", "Weekly", "Monthly", "3-day", "90-minute"]
        );
    }
}
