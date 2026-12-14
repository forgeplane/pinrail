//! `/api/v1/feedback`: an agent's feedback report for the Pinrail team,
//! which `pinrail feedback` sends. The report is stored as a review of the
//! kind `feedback` for the person to read, edit and send. Deciding it sends
//! it: see [`send_decided`]. The person's setting can instead send each
//! report at once, or refuse them.

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{Value, json};

use super::ApiState;
use super::error::ApiError;
use super::parse_body;
use crate::Pinrail;
use crate::error::Error;
use crate::feedback::{Report, ReportFile};
use crate::reviews::{Kind, Review, Source, Via};
use crate::settings::FEEDBACK_FROM_AGENTS;

pub fn routes() -> Router<ApiState> {
    Router::new().route("/api/v1/feedback", post(submit))
}

/// Stores the report for the person, as their setting says: 201 with
/// `status: pending` and the review, or 200 for the same report still
/// pending; `status: sent` with the review when it is sent at once; or 200
/// with `status: off` and nothing stored.
async fn submit(State(state): State<Arc<Pinrail>>, body: Bytes) -> Result<Response, ApiError> {
    let mut body = parse_body(&body)?;
    let Some(attrs) = body.as_object_mut() else {
        return Err(Error::invalid("", "must be a JSON object").into());
    };
    let mode = state.settings().value(FEEDBACK_FROM_AGENTS);
    if mode == "off" {
        return Ok(Json(json!({ "status": "off" })).into_response());
    }
    attrs.insert("kind".into(), json!(Kind::Feedback.as_str()));
    // the subject names the report in the inbox
    if let Some(subject) = attrs.get("payload").and_then(|p| p.get("subject")).cloned() {
        attrs.entry("title").or_insert(subject);
    }
    let (review, created) = state.reviews().submit_once(&body, None)?;
    if mode == "send" && created {
        let payload = review.payload.as_ref().unwrap_or(&Value::Null);
        let data = json!({
            "subject": payload["subject"],
            "message": payload["message"],
            "files": review.attachments.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(),
            "automatic": true,
        });
        match send_decided(&state, &review, &data).await {
            Ok(()) => {
                let source = Source {
                    via: Via::Api,
                    session: None,
                    by: Some("Pinrail".into()),
                };
                let sent = state
                    .reviews()
                    .decide(&review.id, &data, None, None, &source)?;
                let answer = json!({ "status": "sent", "review": sent.to_json(true) });
                return Ok((StatusCode::CREATED, Json(answer)).into_response());
            }
            // the report waits for the person instead, who sees why
            Err(error) => tracing::warn!("an agent's feedback report was not sent: {error:?}"),
        }
    }
    let status = if created {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    let answer = json!({ "status": "pending", "review": review.to_json(true) });
    Ok((status, Json(answer)).into_response())
}

/// Sends a report as the person decided it, before the decision is
/// recorded, so that a report the service refuses stays pending with the
/// reason. `data` was checked against the report.
pub(super) async fn send_decided(
    state: &Arc<Pinrail>,
    review: &Review,
    data: &Value,
) -> Result<(), ApiError> {
    let Some(url) = state.config().feedback_url.clone() else {
        return Err(Error::Unavailable("this build of Pinrail sends no feedback".into()).into());
    };
    let report = report_of(state, review, data)?;
    tokio::task::spawn_blocking(move || report.send(&url))
        .await
        .map_err(|e| Error::Internal(e.to_string()))?
        .map_err(|message| Error::Unavailable(message).into())
}

/// The report the service gets: what the person sent, the kind the agent
/// gave, the agent and its CLI as the source, and the files the person
/// kept.
fn report_of(state: &Pinrail, review: &Review, data: &Value) -> Result<Report, Error> {
    let payload = review.payload.as_ref().unwrap_or(&Value::Null);
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let kept: Vec<&str> = data["files"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let mut files = Vec::new();
    for file in review
        .attachments
        .iter()
        .filter(|a| kept.contains(&a.name.as_str()))
    {
        files.push(ReportFile {
            name: file.name.clone(),
            media_type: file.media_type.clone(),
            bytes: std::fs::read(state.attachments().path(&file.sha256))?,
        });
    }
    let agent = review.requested_by.as_deref().unwrap_or("unknown");
    let source = match payload["cli_version"].as_str() {
        Some(version) => format!("agent:{agent} (pinrail CLI {version})"),
        None => format!("agent:{agent}"),
    };
    Ok(Report {
        subject: text(&data["subject"]),
        message: text(&data["message"]),
        kind: text(&payload["kind"]),
        source,
        email: data["email"]
            .as_str()
            .filter(|e| !e.is_empty())
            .map(str::to_string),
        diagnostics: data["diagnostics"].as_str().map(str::to_string),
        files,
    })
}
