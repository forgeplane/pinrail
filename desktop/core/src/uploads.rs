//! Files attached to a message for a session on a server, uploaded to the
//! session's folder there through the server's host, so that the message
//! names a path the agent can open. [`pinrail_host_client::uploads`] says how.

use std::path::Path;

use pinrail_host_client::link::HostLink;

/// Uploads the file at `local` as `name` among the files of the session
/// `(agent, session)` on the server `link` reaches, and answers its path
/// there.
pub async fn upload(
    link: &HostLink,
    agent: &str,
    session: &str,
    name: &str,
    local: &Path,
) -> Result<String, String> {
    let mut file = tokio::fs::File::open(local)
        .await
        .map_err(|e| format!("{}: {e}", local.display()))?;
    pinrail_host_client::uploads::send(link, agent, session, name, &mut file).await
}
