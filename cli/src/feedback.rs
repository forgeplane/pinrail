//! `pinrail feedback`: an agent's report of a problem with Pinrail, or an
//! idea for it, sent to the app for the person to read and send to the
//! Pinrail team. The command does not wait for the person.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use clap::{Args, ValueEnum};
use serde_json::{Value, json};

use crate::api::Client;
use crate::attachments;

#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum Kind {
    /// Something in Pinrail did not work, or did not work as its help says
    Problem,
    /// Something Pinrail could do better
    Idea,
}

#[derive(Args, Debug)]
pub struct FeedbackArgs {
    /// What the report is about, as one line of at most 200 characters
    #[arg(value_name = "SUBJECT")]
    pub subject: String,
    /// The report: what you ran, what you expected and what happened, at
    /// most 10,000 characters
    #[arg(long, value_name = "TEXT", required_unless_present = "file")]
    pub message: Option<String>,
    /// Read the report from this file, or from stdin with -
    #[arg(long, value_name = "PATH", conflicts_with = "message")]
    pub file: Option<PathBuf>,
    /// Whether it reports a problem or suggests an idea
    #[arg(long, value_enum, default_value = "problem")]
    pub kind: Kind,
    /// A file that shows the problem, such as a log or a command's output,
    /// under its own name or NAME. Repeat for each file, five at most and
    /// 10 MB in all
    #[arg(
        long = "attach",
        value_name = "PATH[=NAME]",
        value_parser = attachments::parse_flag
    )]
    pub attachments: Vec<(String, PathBuf)>,
    /// Who sends the report, as for submit
    #[arg(long, env = "PINRAIL_REQUESTED_BY")]
    pub requested_by: Option<String>,
    /// Do not start the server when it is not running
    #[arg(long)]
    pub no_start: bool,
}

impl FeedbackArgs {
    fn message(&self) -> Result<String> {
        match (&self.file, &self.message) {
            (Some(path), _) if path == Path::new("-") => {
                std::io::read_to_string(std::io::stdin()).context("reading stdin")
            }
            (Some(path), _) => {
                std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))
            }
            (None, Some(message)) => Ok(message.clone()),
            (None, None) => anyhow::bail!("give the report with --message or --file"),
        }
    }
}

/// Sends the report and prints what became of it, in one line.
pub fn run(
    client: &Client,
    args: FeedbackArgs,
    requested_by: String,
    session: Option<String>,
) -> Result<u8> {
    let kind = match args.kind {
        Kind::Problem => "problem",
        Kind::Idea => "idea",
    };
    let mut body = json!({
        "requested_by": requested_by,
        // a report is about Pinrail, never about the work item the
        // session holds
        "items": [],
        "payload": {
            "subject": args.subject,
            "message": args.message()?.trim(),
            "kind": kind,
            "cli_version": env!("CARGO_PKG_VERSION"),
        },
    });
    if let Some(session) = session {
        body["session"] = json!(session);
    }
    let files = attachments::read(&attachments::collect(
        None,
        Path::new(""),
        &args.attachments,
    )?)?;
    if !files.is_empty() {
        body["attachments"] = attachments::declare(&files);
        attachments::upload(client, &files)?;
    }
    let answer = client.post("/api/v1/feedback", Some(&body))?;
    println!("{}", said(&answer));
    Ok(0)
}

/// What became of the report, as the app answered.
fn said(answer: &Value) -> &'static str {
    match answer["status"].as_str() {
        Some("sent") => "Sent to the Pinrail team.",
        Some("off") => "The person has turned off feedback from agents.",
        _ => "Sent for the person's approval.",
    }
}
