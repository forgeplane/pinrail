//! `api.*`: the loopback forwarder, which carries the requests of the
//! `pinrail` command on this machine to the core.

use super::*;

/// Answers an `api.*` call.
pub(super) async fn answer(
    method: &str,
    id: Value,
    message: &Value,
    shared: &Arc<Shared>,
    _caller: &Caller,
) -> (Option<Value>, bool) {
    match method {
        "api.start" => (
            Some(match forwarder(shared) {
                Ok(forwarder) => result(id, json!({"url": forwarder.url()})),
                Err(e) => error(id, -32000, "unsupported", &e.to_string()),
            }),
            false,
        ),
        "api.pending" => (
            Some(result(
                id,
                json!({"requests": shared.forwarder.get().map(|f| f.pending()).unwrap_or_default()}),
            )),
            false,
        ),
        "api.done" => {
            if let (Some(forwarder), Some(key)) =
                (shared.forwarder.get(), params(message)["key"].as_str())
            {
                forwarder.done(key);
            }
            (Some(result(id, json!({}))), false)
        }
        "api.defer" => {
            if let (Some(forwarder), Some(key)) =
                (shared.forwarder.get(), params(message)["key"].as_str())
            {
                let link = shared.controller_link();
                forwarder.defer(key, link.as_deref());
            }
            (Some(result(id, json!({}))), false)
        }
        "api.reply" => {
            let reply = params(message);
            if let (Some(forwarder), Some(call)) = (shared.forwarder.get(), reply["id"].as_u64()) {
                forwarder.reply(call, reply.clone());
            }
            (Some(result(id, json!({}))), false)
        }
        _ => unsupported(id, method),
    }
}
