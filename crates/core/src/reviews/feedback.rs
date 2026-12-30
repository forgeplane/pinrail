//! Feedback reports an agent sends to the Pinrail team with `pinrail
//! feedback`: a review of the kind `feedback`, with no plugin. The person
//! reads the report in the app, may edit it, and sends it or not. Sending
//! is the decision: its data is the report as it was sent.

use std::sync::LazyLock;

use pinrail_format::schema::Schema;
use serde_json::{Value, json};

use crate::error::Violation;

/// The most a report's subject and message may be, as the feedback
/// service takes them.
pub const MAX_SUBJECT: usize = 200;
pub const MAX_MESSAGE: usize = 10_000;

/// The kinds of report the feedback service takes.
pub const KINDS: [&str; 2] = ["problem", "idea"];

static PAYLOAD: LazyLock<Schema> = LazyLock::new(|| {
    Schema::standalone(&json!({
        "type": "object",
        "required": ["subject", "message", "kind"],
        "additionalProperties": false,
        "properties": {
            "subject": {
                "type": "string",
                "minLength": 1,
                "maxLength": MAX_SUBJECT,
                "pattern": "^[^\\n\\r]*$"
            },
            "message": { "type": "string", "minLength": 1, "maxLength": MAX_MESSAGE },
            "kind": { "enum": KINDS },
            "cli_version": {
                "description": "The version of the pinrail CLI the agent ran",
                "type": "string",
                "maxLength": 64
            }
        }
    }))
    .expect("the feedback payload schema compiles")
});

static DECISION: LazyLock<Schema> = LazyLock::new(|| {
    Schema::standalone(&json!({
        "type": "object",
        "required": ["subject", "message", "files"],
        "additionalProperties": false,
        "properties": {
            "subject": {
                "type": "string",
                "minLength": 1,
                "maxLength": MAX_SUBJECT,
                "pattern": "^[^\\n\\r]*$"
            },
            "message": { "type": "string", "minLength": 1, "maxLength": MAX_MESSAGE },
            "files": {
                "description": "The report's files that were sent, by name",
                "type": "array",
                "items": { "type": "string" }
            },
            "email": { "type": "string", "maxLength": 200 },
            "automatic": {
                "description": "Sent as soon as the agent sent it, as the person's setting says",
                "type": "boolean"
            },
            "diagnostics": { "type": "string", "maxLength": 100_000 }
        }
    }))
    .expect("the feedback decision schema compiles")
});

/// The decision as an agent reads it back.
pub const TEMPLATE: &str = "The person sent the report to the Pinrail team.\n";

/// Every violation of the payload, with paths inside it.
pub fn check_payload(payload: &Value) -> Vec<Violation> {
    PAYLOAD.validate(payload)
}

/// Every violation of a decision on a report that carries `files`.
pub fn check_decision(files: &[&str], data: &Value) -> Vec<Violation> {
    let mut violations = DECISION.validate(data);
    if !violations.is_empty() {
        return violations;
    }
    for (i, name) in data["files"].as_array().into_iter().flatten().enumerate() {
        if !name.as_str().is_some_and(|n| files.contains(&n)) {
            violations.push(Violation::new(
                format!("/files/{i}"),
                "names a file the report does not carry",
            ));
        }
    }
    if let Some(email) = data["email"].as_str()
        && !email.is_empty()
        && !looks_like_email(email)
    {
        violations.push(Violation::new("/email", "is not an email address"));
    }
    violations
}

/// The check the feedback service makes: no spaces, one @, and a dot
/// with something on each side after it.
fn looks_like_email(email: &str) -> bool {
    let Some((name, domain)) = email.split_once('@') else {
        return false;
    };
    !name.is_empty()
        && !email.chars().any(char::is_whitespace)
        && !domain.contains('@')
        && domain
            .char_indices()
            .any(|(i, c)| c == '.' && i > 0 && i + 1 < domain.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reply_address_is_checked_as_the_service_checks_it() {
        for good in ["a@b.co", "first.last@mail.example.com"] {
            assert!(looks_like_email(good), "{good}");
        }
        for bad in ["a@b", "@b.co", "a b@c.co", "a@b@c.co", "a@.co", "a@b."] {
            assert!(!looks_like_email(bad), "{bad}");
        }
    }
}
