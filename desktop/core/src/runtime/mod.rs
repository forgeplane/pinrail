//! The agent runtime in the core: the link to the terminal host, kept while
//! the server runs. The host itself runs agents and outlives the app;
//! the core starts it, or adopts the one already running, and reconnects
//! when the connection drops. The runs are the agents it starts there.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

use crate::Pinrail;
use crate::db::Db;
use crate::db::HostKind;
use crate::error::Error;
use crate::events::Bus;

mod delivery;
mod forwarded;
mod runs;
mod shells;
mod tokens;
mod transcript;
mod usage;
pub use runs::{LOCAL, Reconciled, Resume, RunError, StagedFiles, Start, TOKEN_VARIABLE};
pub use shells::OpenShell;
pub use tokens::{Admitted, Mismatch, digest};

/// The link to the host, once the server has started it, and the runs it
/// starts.
pub struct Runtime {
    link: Mutex<Option<pinrail_host_client::link::HostLink>>,
    /// The links to the hosts of servers, by host id.
    servers: Mutex<std::collections::HashMap<String, pinrail_host_client::link::HostLink>>,
    /// The address of each server's forwarder, which its runs' `pinrail`
    /// command reaches, by host id.
    forwarders: Mutex<std::collections::HashMap<String, String>>,
    /// The version of each server's host, as it said when it last
    /// connected, by host id.
    versions: Mutex<std::collections::HashMap<String, String>>,
    /// The pairings by code under way.
    pairings: crate::hosts::code_pair::Pairings,
    db: Arc<Db>,
    bus: Bus,
    /// Variables added to every run's environment, from the config.
    run_env: BTreeMap<String, String>,
    /// This computer's desktop session's variables, from the config.
    session_env: BTreeMap<String, String>,
    /// The folder of the files attached to sessions, which every run may
    /// read.
    session_files: std::path::PathBuf,
    /// the folder of the chats' own folders
    chats: std::path::PathBuf,
    /// the person's home folder, where the agents keep their configuration
    home: Option<std::path::PathBuf>,
    browser_link: Arc<crate::browser_link::BrowserLink>,
    spawns: Mutex<runs::Spawns>,
    startable: Mutex<runs::Startable>,
    /// The running shells of the person seen so far, as `<host>:<id>`.
    shells: Mutex<std::collections::HashSet<String>>,
    checking_startable: tokio::sync::Mutex<()>,
    /// A background check of the agents waits to begin.
    startable_waiting: std::sync::atomic::AtomicBool,
    /// The limits of the agents' subscriptions, as last read.
    usage: tokio::sync::Mutex<usage::Read>,
    /// The typed messages whose submit keys were sent again.
    resubmitted: Mutex<std::collections::HashSet<i64>>,
    /// The `pinrail` skill the app built, which servers' agents get: its
    /// `files`, each `{path, data}` in base64, its `sha` and the `base`
    /// of the app's own files. None until the app sends it.
    skill: Mutex<Option<Value>>,
    /// Held for a server while its agents' skills are written, by its id.
    skill_turns: Mutex<std::collections::HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// The servers added since Pinrail started whose agents are still to be
    /// set up, once the server is linked and the app has sent its skill.
    to_set_up: Mutex<std::collections::HashSet<String>>,
    /// The Tokio runtime the runtime's tasks run on, from [`watch`], so that
    /// a caller outside it, such as the app's main thread, can start one.
    tasks: std::sync::OnceLock<tokio::runtime::Handle>,
    /// This core's id, which labels the terminals of its runs.
    owner: String,
}

impl std::fmt::Debug for Runtime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Runtime").finish_non_exhaustive()
    }
}

impl Runtime {
    pub(crate) fn new(
        db: Arc<Db>,
        bus: Bus,
        run_env: BTreeMap<String, String>,
        session_env: BTreeMap<String, String>,
        browser_link: Arc<crate::browser_link::BrowserLink>,
        data_dir: &std::path::Path,
        home: Option<std::path::PathBuf>,
    ) -> Self {
        Runtime {
            link: Mutex::new(None),
            servers: Mutex::default(),
            forwarders: Mutex::default(),
            versions: Mutex::default(),
            pairings: Default::default(),
            db,
            bus,
            run_env,
            session_env,
            session_files: crate::session_files::root(data_dir),
            chats: crate::session_files::chats(data_dir),
            home,
            browser_link,
            spawns: Mutex::default(),
            startable: Mutex::default(),
            shells: Mutex::default(),
            checking_startable: tokio::sync::Mutex::new(()),
            startable_waiting: std::sync::atomic::AtomicBool::new(false),
            usage: tokio::sync::Mutex::default(),
            resubmitted: Mutex::default(),
            skill: Mutex::default(),
            skill_turns: Mutex::default(),
            to_set_up: Mutex::default(),
            tasks: std::sync::OnceLock::new(),
            owner: core_id(data_dir),
        }
    }

    /// This core's id, which labels the terminals of its runs, so that
    /// another computer's core using the same host leaves them running.
    pub fn owner(&self) -> &str {
        &self.owner
    }

    /// The id this core's links to `host` give in their hello. It is the
    /// same each time, also after a restart, so that a new link replaces
    /// the old connection of this core rather than find the host in use.
    pub fn link_id(&self, host: &str) -> String {
        use sha2::{Digest, Sha256};
        let digest = Sha256::new()
            .chain_update(self.owner.as_bytes())
            .chain_update([0])
            .chain_update(host.as_bytes())
            .finalize();
        digest[..8].iter().map(|b| format!("{b:02x}")).collect()
    }

    /// The link to the host, while the runtime is on.
    pub fn host(&self) -> Option<pinrail_host_client::link::HostLink> {
        self.link.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// The link to `host`: this computer's, or a server's while the core
    /// links to it.
    pub fn link(&self, host: &str) -> Option<pinrail_host_client::link::HostLink> {
        if host == LOCAL {
            return self.host();
        }
        self.servers().get(host).cloned()
    }

    /// The address of the forwarder of the server `host`, once its host
    /// started it.
    pub(crate) fn forwarder(&self, host: &str) -> Option<String> {
        self.forwarders
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(host)
            .cloned()
    }

    /// The address of the forwarder of the server `host`, which its host
    /// gives again when it is not recorded yet, as right after the server
    /// connects.
    pub(crate) async fn forwarder_of(
        &self,
        host: &str,
        link: &pinrail_host_client::link::HostLink,
    ) -> Option<String> {
        if let Some(url) = self.forwarder(host) {
            return Some(url);
        }
        let started = link.call("api.start", json!({})).await.ok()?;
        let url = started["url"].as_str()?.to_string();
        self.set_forwarder(host, url.clone());
        Some(url)
    }

    /// Forgets the forwarder of the server `host`, as when its link drops:
    /// a host that starts again has another.
    pub fn forget_forwarder(&self, host: &str) {
        self.forwarders
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(host);
    }

    fn set_forwarder(&self, host: &str, url: String) {
        self.forwarders
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(host.to_string(), url);
    }

    /// The skill the app built, as [`Runtime::set_skill`] took it.
    pub fn skill(&self) -> Option<Value> {
        self.skill.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// The pairings by code under way.
    pub(crate) fn pairings(&self) -> &crate::hosts::code_pair::Pairings {
        &self.pairings
    }

    /// The sha of the skill the app built, or an empty one before it sent
    /// it.
    pub fn skill_sha(&self) -> String {
        self.skill()
            .and_then(|skill| skill["sha"].as_str().map(str::to_string))
            .unwrap_or_default()
    }

    /// Takes the skill the app built, and returns the servers linked now,
    /// whose agents' skills are to be brought up to date.
    pub fn set_skill(&self, skill: Value) -> Vec<String> {
        *self.skill.lock().unwrap_or_else(|e| e.into_inner()) = Some(skill);
        self.servers().keys().cloned().collect()
    }

    /// Waits until nothing else writes the skill on the server `host`, and
    /// keeps others from it until the guard is dropped. The host runs the
    /// calls it gets at the same time, in any order, so a caller reads
    /// [`Runtime::skill`] after this and holds the guard until the host
    /// answers: the last call then writes the newest skill.
    pub(crate) async fn skill_turn(&self, host: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let turn = self
            .skill_turns
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(host.to_string())
            .or_default()
            .clone();
        turn.lock_owned().await
    }

    /// Brings the skill of each agent connected on the server `host` up to
    /// date with the app's, and returns the names of the agents updated.
    /// Nothing is done before the app sends its skill.
    pub async fn update_skills(&self, host: &str) -> Result<Value, Error> {
        let _turn = self.skill_turn(host).await;
        let Some(skill) = self.skill() else {
            return Ok(json!({ "updated": [] }));
        };
        let link = self
            .link(host)
            .ok_or_else(|| Error::Unavailable(format!("host {host} is not connected")))?;
        link.call("machine.update_skills", skill)
            .await
            .map_err(|e| {
                Error::Unavailable(format!("updating the skills on host {host} failed: {e}"))
            })
    }

    /// Marks the server `host`, just added, so that its agents are set up
    /// the first time their skills are brought up to date.
    pub fn set_up_later(&self, host: &str) {
        self.to_set_up
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(host.to_string());
    }

    /// Sets up each agent found on the server `host` that has no `pinrail`
    /// skill, if the server was marked with [`Runtime::set_up_later`] and
    /// the app has sent its skill. An agent with a skill of the person's
    /// own is left alone. Returns the ids of the agents set up.
    pub async fn set_up_agents(&self, host: &str) -> Result<Vec<String>, Error> {
        let _turn = self.skill_turn(host).await;
        let Some(skill) = self.skill() else {
            return Ok(Vec::new());
        };
        let Some(link) = self.link(host) else {
            return Ok(Vec::new());
        };
        if !self
            .to_set_up
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(host)
        {
            return Ok(Vec::new());
        }
        let failed = |e: String| {
            Error::Unavailable(format!("setting up the agents on host {host} failed: {e}"))
        };
        let listed = link
            .call("machine.agents", json!({ "sha": skill["sha"] }))
            .await
            .map_err(|e| failed(e.to_string()))?;
        let mut set_up = Vec::new();
        for agent in listed.as_array().into_iter().flatten() {
            let Some(id) = agent["id"].as_str() else {
                continue;
            };
            if agent["found"] != true || agent["state"] != "absent" {
                continue;
            }
            let mut params = skill.clone();
            params["agent"] = json!(id);
            link.call("machine.connect", params)
                .await
                .map_err(|e| failed(e.to_string()))?;
            set_up.push(id.to_string());
        }
        Ok(set_up)
    }

    /// Stops the link to the server `host`, as when it is removed.
    pub fn unlink(&self, host: &str) {
        if let Some(link) = self.servers().remove(host) {
            link.stop();
        }
        // the server may be linked again at once, as after pairing again
        self.db.hosts_changed().notify_one();
    }

    fn servers(
        &self,
    ) -> std::sync::MutexGuard<
        '_,
        std::collections::HashMap<String, pinrail_host_client::link::HostLink>,
    > {
        self.servers.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The runs that match `filters`, latest first.
    pub fn runs(
        &self,
        filters: &crate::db::RunFilters,
    ) -> Result<Vec<crate::db::RunRow>, crate::error::Error> {
        Ok(self.db.runs(filters)?)
    }

    /// The hosts agents run on, and Settings › Hosts changes: this
    /// computer and the servers the person added.
    pub fn hosts(&self) -> &Db {
        &self.db
    }

    /// The folders agents worked in lately, for the Start an agent dialog:
    /// those Pinrail has seen, and those in the agents' own history under
    /// `history`, the person's home folder.
    pub fn recent_folders(
        &self,
        history: Option<&std::path::Path>,
    ) -> Result<Vec<Value>, crate::error::Error> {
        Ok(crate::folders::recent(&self.db, history, &self.chats)?)
    }

    /// The folders the sessions on the server `host` worked in lately, most
    /// recent first: each with the repository its sessions named and when
    /// it was last used.
    pub fn used_folders(
        &self,
        host: &str,
    ) -> Result<Vec<(String, Option<String>, String)>, crate::error::Error> {
        Ok(self.db.recent_folders(host, crate::folders::RECENT, None)?)
    }

    /// The running session of `parent` that has `handle`.
    pub fn running_child_with_handle(
        &self,
        parent: &(String, String),
        handle: &str,
    ) -> Result<Option<(String, String)>, crate::error::Error> {
        Ok(self.db.running_child_with_handle(parent, handle)?)
    }

    /// Gives `session` the `handle` that `parent` names it by, which the
    /// other sessions `parent` started can use too unless it is `private`.
    pub fn set_handle(
        &self,
        session: &(String, String),
        parent: &(String, String),
        handle: &str,
        private: bool,
    ) -> Result<(), crate::error::Error> {
        Ok(self
            .db
            .set_handle(session, parent, handle, private, chrono::Utc::now())?)
    }

    /// The runs of the sessions that `parent` started, latest first: the
    /// latest of each session that `filters` keeps, or with `all` each one.
    /// A session that was resumed since has a run that `parent` did not
    /// start.
    pub fn children_runs(
        &self,
        parent: &(String, String),
        filters: &crate::db::RunFilters,
        all: bool,
    ) -> Result<Vec<crate::db::RunRow>, crate::error::Error> {
        let mut found = Vec::new();
        for child in self.db.child_sessions(parent)? {
            let of_child = crate::db::RunFilters {
                session: Some(child.clone()),
                ..filters.clone()
            };
            // a run that moved on, as on `/clear`, is its new session's
            let runs = self.db.runs(&of_child)?;
            let runs = runs
                .into_iter()
                .filter(|run| run.session.as_ref() == Some(&child));
            found.extend(runs.take(if all { usize::MAX } else { 1 }));
        }
        found.sort_by(|a, b| (&b.started_at, &b.id).cmp(&(&a.started_at, &a.id)));
        Ok(found)
    }

    /// The session that `handle` names for the session `by`, as JSON: its
    /// latest run, and how it relates to `by`.
    pub fn session_by_handle(
        &self,
        by: &(String, String),
        handle: &str,
    ) -> Result<Option<Value>, crate::error::Error> {
        let Some((session, relation)) = self.db.session_by_handle(by, handle)? else {
            return Ok(None);
        };
        Ok(Some(json!({
            "agent": session.0,
            "id": session.1,
            "handle": handle,
            "run": self.db.latest_run(&session)?,
            "relation": relation.as_str(),
        })))
    }

    /// The first task and the extra arguments a run was started with.
    pub fn run_launch(
        &self,
        id: &str,
    ) -> Result<Option<crate::db::RunLaunch>, crate::error::Error> {
        Ok(self.db.run_launch(id)?)
    }

    /// A run, with every session it has been in.
    pub fn run(
        &self,
        id: &str,
    ) -> Result<Option<(crate::db::RunRow, Vec<crate::db::RunSession>)>, crate::error::Error> {
        let Some(run) = self.db.run(id)? else {
            return Ok(None);
        };
        Ok(Some((run, self.db.run_sessions(id)?)))
    }

    /// The host's state, for the window and for tests.
    pub fn status(&self) -> Value {
        match self.host() {
            Some(link) => link_status(&link),
            None => json!({"enabled": false}),
        }
    }

    /// The state of the link to the server `host`, while the core links to
    /// it.
    pub fn server_status(&self, host: &str) -> Option<Value> {
        self.servers().get(host).map(link_status)
    }

    /// The version of the server `host`'s host, as it said when it last
    /// connected.
    pub fn server_version(&self, host: &str) -> Option<String> {
        lock(&self.versions).get(host).cloned()
    }

    fn set_server_version(&self, host: &str, version: String) {
        lock(&self.versions).insert(host.to_string(), version);
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// A link's state: `connecting`, `ready`, `reconnecting`, `incompatible`,
/// `taken_over` while another computer uses the server, with who it is `by`
/// and whether this one `lost` the server to it, `unpaired` when
/// the server no longer lists this computer, or `offline`.
fn link_status(link: &pinrail_host_client::link::HostLink) -> Value {
    use pinrail_host_client::link::{HostState, Route};
    match link.state() {
        HostState::Connecting => json!({"enabled": true, "state": "connecting"}),
        HostState::Ready { instance } => {
            let mut status = json!({"enabled": true, "state": "ready", "instance": instance});
            match link.route() {
                Some(Route::Direct(address)) => {
                    status["route"] = json!("direct");
                    status["address"] = json!(address.ip());
                    status["network"] =
                        json!(pinrail_host_client::interfaces::network(&address.ip()));
                }
                Some(Route::Command) => status["route"] = json!("ssh"),
                Some(Route::Local) | None => {}
            }
            status
        }
        HostState::Reconnecting {
            attempt,
            next_in,
            reason,
            refused,
        } => json!({"enabled": true, "state": "reconnecting", "attempt": attempt,
                    "next_in": next_in, "reason": reason, "refused": refused}),
        HostState::Incompatible { reason, newer } => {
            json!({"enabled": true, "state": "incompatible", "reason": reason, "newer": newer})
        }
        HostState::TakenOver { by, lost } => json!({
            "enabled": true,
            "state": "taken_over",
            "by": {"name": by.name, "since": by.since, "agents": by.agents},
            "lost": lost,
        }),
        HostState::Unpaired => json!({"enabled": true, "state": "unpaired"}),
        HostState::Offline => json!({"enabled": true, "state": "offline"}),
    }
}

/// Starts the link to the host, and follows the setting that lets the CLI
/// act as the person. Must be called in a runtime.
pub fn watch(app: Arc<Pinrail>) {
    use tokio::sync::broadcast;
    let _ = app.runtime().tasks.set(tokio::runtime::Handle::current());
    connect(&app);
    link_servers(app.clone());
    cli_control(&app);
    let mut notices = app.events().subscribe();
    tokio::spawn(async move {
        loop {
            let notice = match notices.recv().await {
                Ok(notice) => notice,
                // a change may be among the notices missed: apply the
                // setting as it stands
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    cli_control(&app);
                    continue;
                }
                Err(broadcast::error::RecvError::Closed) => break,
            };
            if notice.kind != crate::events::SETTINGS_CHANGED {
                continue;
            }
            let changed = |setting: &str| {
                notice
                    .keys
                    .as_ref()
                    .is_some_and(|keys| keys.iter().any(|k| setting.starts_with(k.as_str())))
            };
            if changed(crate::person_token::SETTING) {
                cli_control(&app);
            }
        }
    });
}

/// Writes the person token for the CLI while `/runtime/cli_control` is
/// on, and removes it when it is off.
fn cli_control(app: &Pinrail) {
    let on = app
        .settings()
        .value(crate::person_token::SETTING)
        .as_bool()
        .unwrap_or(false);
    if let Err(error) = crate::person_token::sync(app.config(), on) {
        tracing::warn!("writing the person token for the CLI failed: {error}");
    }
}

/// Starts the link to the host, which starts the host or adopts the one
/// running, and follows it.
fn connect(app: &Arc<Pinrail>) {
    let mut link = app.runtime().link.lock().unwrap_or_else(|e| e.into_inner());
    if link.is_none() {
        let started = start(app);
        follow(app.clone(), LOCAL.to_string(), started.clone());
        *link = Some(started);
    }
}

/// Links to each server that is logged in and has Pinrail's host, over
/// `ssh`, and to each server paired with a code, directly, and drops the
/// link of a server that was removed or logged out. A link, once made,
/// reconnects by itself while the server is down.
fn link_servers(app: Arc<Pinrail>) {
    use pinrail_host_client::link::{Connector, HostLink};
    tokio::spawn(async move {
        // the hosts and the logins say when they change; the tick is for
        // what they do not say, such as a link that failed for good
        let mut tick = tokio::time::interval(app.config().link_servers_every);
        loop {
            tokio::select! {
                _ = tick.tick() => {}
                () = app.runtime().hosts().hosts_changed().notified() => {}
                () = app.logins().changed().notified() => {}
            }
            // read before the lock is taken, as it runs a program on a Mac
            let name = crate::hosts::device::device_name();
            let Ok(hosts) = app.runtime().hosts().hosts() else {
                continue;
            };
            let servers: std::collections::HashMap<String, (String, Option<String>)> = hosts
                .iter()
                .filter(|h| h.kind == HostKind::Ssh && duplicate_of(&app, &hosts, &h.id).is_none())
                .filter_map(|h| Some((h.id.clone(), (h.target.clone()?, h.system.clone()))))
                .collect();
            let paired: Vec<String> = hosts
                .into_iter()
                .filter(|h| h.kind == HostKind::Direct && !h.unpaired)
                .map(|h| h.id)
                .collect();
            let mut linked = app.runtime().servers();
            // a server reached with SSH that has a direct route is linked
            // before its login is checked, as after a restart where SSH is
            // blocked; SSH joins the race once it works
            let direct_first =
                |id: &str| !app.logins().installing_on(id) && direct_connector(&app, id).is_some();
            linked.retain(|id, link| {
                let keep = paired.contains(id)
                    || (servers.contains_key(id) && (app.logins().known(id) || direct_first(id)));
                if !keep {
                    link.stop();
                }
                keep
            });
            for id in paired {
                if linked.contains_key(&id) {
                    continue;
                }
                let Some(direct) = direct_connector(&app, &id) else {
                    continue;
                };
                let link = HostLink::start_as(
                    direct,
                    &format!("pinrail-core/{}", crate::VERSION),
                    &app.runtime().link_id(&id),
                    &name,
                );
                follow(app.clone(), id.clone(), link.clone());
                linked.insert(id, link);
            }
            for (id, (target, system)) in servers {
                if linked.contains_key(&id) || !(app.logins().linkable(&id) || direct_first(&id)) {
                    continue;
                }
                let (program, args) = app.logins().link_command(&id, &target, system.as_deref());
                let ssh = Connector::Command { program, args };
                let connector = match direct_connector(&app, &id) {
                    Some(direct) => Connector::Routes(vec![direct, ssh]),
                    None => ssh,
                };
                let link = HostLink::start_as(
                    connector,
                    &format!("pinrail-core/{}", crate::VERSION),
                    &app.runtime().link_id(&id),
                    &name,
                );
                follow(app.clone(), id.clone(), link.clone());
                linked.insert(id, link);
            }
        }
    });
}

/// The host listed before the server `id` in `hosts` that is the same
/// server, as one added under two SSH names, or by code and with SSH. Its
/// key is the one the server was paired with or, before that, probed.
pub(crate) fn duplicate_of(
    app: &Pinrail,
    hosts: &[crate::db::HostRow],
    id: &str,
) -> Option<crate::db::HostRow> {
    let key_of = |id: &str| {
        let paired = app.runtime().hosts().host_key(id).ok().flatten();
        paired.or_else(|| app.logins().probed_key(id))
    };
    let key = key_of(id)?;
    hosts
        .iter()
        .take_while(|h| h.id != id)
        .find(|h| h.id != LOCAL && key_of(&h.id).as_deref() == Some(key.as_str()))
        .cloned()
}

/// The direct route to the server `id`, when the person turned it on and
/// this computer is paired with the server, and the server still lists it.
fn direct_connector(app: &Pinrail, id: &str) -> Option<pinrail_host_client::link::Connector> {
    let hosts = app.runtime().hosts();
    if hosts.host_unpaired(id).ok()? {
        return None;
    }
    let settings = hosts.host_direct(id).ok()??;
    let host = pinrail_protocol::pairing::parse_key(&hosts.host_key(id).ok()??)?;
    crate::hosts::device::device_key(&app.config().data_dir)?;
    let (device, _) = crate::hosts::device::device_keys(&app.config().data_dir).ok()?;
    Some(pinrail_host_client::link::Connector::Direct {
        addresses: settings
            .addresses
            .iter()
            .map(|ip| std::net::SocketAddr::new(*ip, settings.port))
            .collect(),
        device,
        host,
    })
}

/// The id kept in `core-id` in the data folder, made the first time.
/// A core that cannot keep it uses a new one until it quits.
fn core_id(data_dir: &std::path::Path) -> String {
    let path = data_dir.join("core-id");
    if let Ok(kept) = std::fs::read_to_string(&path) {
        let kept = kept.trim();
        if kept.len() == 32 && kept.bytes().all(|b| b.is_ascii_hexdigit()) {
            return kept.to_string();
        }
    }
    let id = pinrail_host_client::random_hex(16);
    if let Err(error) = pinrail_host_client::write_private(&path, id.as_bytes()) {
        tracing::warn!(
            "keeping this core's id in {} failed: {error}",
            path.display()
        );
    }
    id
}

fn start(app: &Pinrail) -> pinrail_host_client::link::HostLink {
    use pinrail_host_client::launch::Launcher;
    use pinrail_host_client::link::{Connector, HostLink};
    let config = app.config();
    let connector = match &config.host_socket {
        Some((socket, secret)) => Connector::Socket {
            socket: socket.clone(),
            secret: secret.clone(),
        },
        None => Connector::Launch(Arc::new(Launcher {
            bundled: config.host_binary.clone().unwrap_or_else(bundled_host),
            data_dir: config.data_dir.clone(),
            env: host_env(std::env::vars()),
            methods: Launcher::methods(),
        })),
    };
    HostLink::start_as(
        connector,
        &format!("pinrail-core/{}", crate::VERSION),
        &app.runtime().link_id(LOCAL),
        &crate::hosts::device::device_name(),
    )
}

/// How long a `blocked` / `auth` program status is held before it is
/// reported: agents such as Antigravity emit a transient "Sign in required"
/// status while checking cached credentials on startup, then clear it to
/// `idle` a second later.
const AUTH_WAIT_HOLD: std::time::Duration = std::time::Duration::from_secs(2);

/// Holds `blocked` / `auth` program statuses per terminal for a short grace
/// window so a transient startup auth check that clears to `idle` or
/// `working` never flashes `needs_input`, creates an inbox entry, or fires a
/// desktop notification.
struct PendingAuth {
    hold_for: std::time::Duration,
    by_terminal: std::collections::HashMap<String, (tokio::time::Instant, Value)>,
}

impl PendingAuth {
    fn new(hold_for: std::time::Duration) -> Self {
        Self {
            hold_for,
            by_terminal: std::collections::HashMap::new(),
        }
    }

    /// Decides whether `params` should be recorded immediately (`Some`) or
    /// held (`None`). Any non-auth top-level status for the same terminal
    /// cancels a held auth wait; child records (`id` set) leave it alone.
    fn handle(&mut self, params: Value, now: tokio::time::Instant) -> Option<Value> {
        if params["id"].as_str().is_some_and(|id| !id.is_empty()) {
            return Some(params);
        }
        let Some(terminal) = params["terminal"].as_str() else {
            return Some(params);
        };
        if params["state"].as_str() == Some("blocked") && params["kind"].as_str() == Some("auth") {
            // Keep the first deadline so repeated emissions cannot starve it.
            self.by_terminal
                .entry(terminal.to_string())
                .and_modify(|(_, held)| *held = params.clone())
                .or_insert((now + self.hold_for, params));
            return None;
        }
        self.by_terminal.remove(terminal);
        Some(params)
    }

    fn cancel(&mut self, terminal: &str) {
        self.by_terminal.remove(terminal);
    }

    fn clear(&mut self) {
        self.by_terminal.clear();
    }

    fn next(&self) -> Option<tokio::time::Instant> {
        self.by_terminal.values().map(|(at, _)| *at).min()
    }

    fn take_due(&mut self, now: tokio::time::Instant) -> Vec<Value> {
        let mut ready = Vec::new();
        self.by_terminal.retain(|_, (at, params)| {
            if *at <= now {
                ready.push(params.clone());
                false
            } else {
                true
            }
        });
        ready
    }
}

/// Records one `program_status` event from the host `host`.
async fn record_program_status(app: &Arc<Pinrail>, host: &str, params: &Value) {
    let now = chrono::Utc::now();
    match app.runtime().program_status(params, now) {
        Ok(Some((agent, session, mut report))) => {
            let keep_texts = app
                .settings()
                .value("/runtime/record_turns")
                .as_bool()
                .unwrap_or(true);
            // what a lost hook report would have said
            let transcripts = app.runtime().transcripts(host);
            let (prompt, texts) = match &transcripts {
                Some(transcripts) => {
                    app.runtime()
                        .from_transcript(transcripts, &agent, &session, &mut report)
                        .await
                }
                None => (None, false),
            };
            if let Some(prompt) = &prompt {
                if let Err(error) = app
                    .reviews()
                    .report(&agent, &session, prompt, keep_texts, now)
                {
                    tracing::warn!("recording a prompt from the transcript failed: {error:?}");
                }
                if let crate::db::ReportEvent::Prompt { prompt: Some(text) } = &prompt.event {
                    let _ = app.runtime().confirm(&agent, &session, text, false);
                }
            }
            if let Err(error) =
                app.reviews()
                    .report(&agent, &session, &report, keep_texts && texts, now)
            {
                tracing::warn!("recording a program status failed: {error:?}");
            }
            // the work, or the turn that ended, can be the typed message's
            let working = report.event == crate::db::ReportEvent::Working;
            if (working || matches!(report.event, crate::db::ReportEvent::TurnEnded { .. }))
                && let Err(error) = app
                    .runtime()
                    .confirm_by_terminal(transcripts.as_ref(), &agent, &session, working)
                    .await
            {
                tracing::warn!("confirming a typed message failed: {error}");
            }
            // an agent that went idle takes the next message
            let app = app.clone();
            tokio::spawn(async move {
                let _ = app.runtime().deliver(&agent, &session).await;
            });
        }
        Ok(None) => {}
        Err(error) => tracing::warn!("reading a program status failed: {error}"),
    }
}

/// Pairs this computer with the server `host` once the core is linked to
/// it, unless it is paired already, so that the server can be reached
/// without SSH later. A server that cannot pair now, as one with an older
/// host, is asked again at the next connection.
fn pair_later(app: Arc<Pinrail>, host: String) {
    tokio::spawn(async move {
        let db = app.runtime().hosts();
        let Ok(Some(target)) = db.host(&host).map(|h| h.and_then(|h| h.target)) else {
            return;
        };
        // another computer removed this one: paired again only on request
        if db.host_unpaired(&host).unwrap_or(true) {
            return;
        }
        let data_dir = &app.config().data_dir;
        let before = db.host_key(&host).ok().flatten();
        if let Err(error) = app.logins().pair(db, data_dir, &host, &target).await {
            tracing::warn!("pairing with the server {host} failed: {error}");
        }
        // a direct route needs the server's new key: the link starts again
        // with it
        let after = db.host_key(&host).ok().flatten();
        if after.is_some() && after != before && matches!(db.host_direct(&host), Ok(Some(_))) {
            app.runtime().unlink(&host);
            return;
        }
        // which now has this computer
        if let Some(link) = app.runtime().link(&host) {
            sync_devices(&app, &host, &link).await;
        }
    });
}

/// Records the version of the server `host`'s host, which Settings
/// compares with the app's.
async fn record_version(app: &Pinrail, host: &str, link: &pinrail_host_client::link::HostLink) {
    if let Ok(info) = tokio::time::timeout(DEVICES_WITHIN, link.call("host.info", json!({}))).await
        && let Ok(info) = info
        && let Some(version) = info["version"].as_str()
    {
        app.runtime().set_server_version(host, version.to_string());
    }
}

/// How long a server may take to list its devices or to remove one.
const DEVICES_WITHIN: std::time::Duration = std::time::Duration::from_secs(5);

/// Removes from the server `host` the paired devices the person removed,
/// then records those it lists. Whatever fails is tried again at the next
/// connection, or when the devices are shown.
pub(crate) async fn sync_devices(
    app: &Pinrail,
    host: &str,
    link: &pinrail_host_client::link::HostLink,
) {
    use pinrail_host_client::pairing;
    let db = app.runtime().hosts();
    let sync = async {
        for device in db.host_devices(host).map_err(|e| e.to_string())? {
            if device.removing {
                link.call("machine.unpair", json!({ "device": device.key }))
                    .await
                    .map_err(|e| e.to_string())?;
            }
        }
        let listed = link
            .call("machine.devices", json!({}))
            .await
            .map_err(|e| e.to_string())?;
        let devices: Vec<_> = pairing::from_json(&listed)
            .ok_or("the host listed no devices")?
            .into_iter()
            .map(|d| (pairing::key_text(&d.key), d.name, d.paired_at))
            .collect();
        db.set_host_devices(host, &devices)
            .map_err(|e| e.to_string())?;
        // a server reached with SSH that paired this computer, and no longer
        // lists it, had it removed by another computer
        let this = crate::hosts::device::device_key(&app.config().data_dir);
        let ssh = db
            .host(host)
            .ok()
            .flatten()
            .is_some_and(|h| h.kind == HostKind::Ssh);
        if ssh
            && let Some(this) = this
            && db.host_key(host).ok().flatten().is_some()
            && !devices.iter().any(|(key, _, _)| *key == this)
            && !app.logins().installing_on(host)
        {
            db.set_host_unpaired(host, true)
                .map_err(|e| e.to_string())?;
        }
        Ok::<(), String>(())
    };
    let done = tokio::time::timeout(DEVICES_WITHIN, sync)
        .await
        .unwrap_or_else(|_| Err("it did not answer in time".into()));
    if let Err(error) = done {
        tracing::debug!("reading the devices paired with the server {host} failed: {error}");
    }
}

/// Removes this computer from the devices paired with the server `host`,
/// when the person removes the server from Pinrail while it is connected.
/// Gives whether the server confirmed it.
pub(crate) async fn unpair_this(app: &Pinrail, link: &pinrail_host_client::link::HostLink) -> bool {
    let Some(key) = crate::hosts::device::device_key(&app.config().data_dir) else {
        return true;
    };
    let unpaired = link.call("machine.unpair", json!({ "device": key }));
    matches!(
        tokio::time::timeout(DEVICES_WITHIN, unpaired).await,
        Ok(Ok(_))
    )
}

/// Follows the host until the link stops: sets up each connection,
/// reconciles the runs with the host's terminals on every connect, ends
/// the run of a terminal that exits, and records what its agents report.
/// Call it as soon as the link is started: an event sent before this
/// listens is lost, and with it a request that an agent waits on.
fn follow(app: Arc<Pinrail>, host: String, link: pinrail_host_client::link::HostLink) {
    let (events, state) = (link.events(), link.watch());
    tokio::spawn(async move {
        let side = if host == LOCAL {
            Side::Local {
                // typed messages unconfirmed after 10 seconds, held ones after
                // 30 minutes
                messages: tokio::time::interval(std::time::Duration::from_secs(2)),
                sweep: tokio::time::interval(std::time::Duration::from_secs(60)),
                // the requests of another computer's agents, while this
                // computer is that computer's server and this core controls it
                forwarded: forwarded::Forwarded::new(app.clone(), &host),
            }
        } else {
            // the requests of the pinrail command on the server
            Side::Server(forwarded::Forwarded::new(app.clone(), &host))
        };
        Follower {
            events,
            state,
            app,
            host,
            link,
            side,
            pending_auth: PendingAuth::new(AUTH_WAIT_HOLD),
            set_up: None,
        }
        .run()
        .await;
    });
}

/// What following a host does that differs between this computer and a
/// server.
enum Side {
    /// This computer's host, which also times the sweeps of the queued
    /// messages and the run tokens.
    Local {
        messages: tokio::time::Interval,
        sweep: tokio::time::Interval,
        forwarded: forwarded::Forwarded,
    },
    /// A server's host, with the requests of the `pinrail` command there.
    Server(forwarded::Forwarded),
}

/// A sweep that [`Side::Local`] times.
enum Sweep {
    Messages,
    Tokens,
}

impl Side {
    /// What answers the requests the host forwards.
    fn forwarded(&self) -> &forwarded::Forwarded {
        match self {
            Side::Local { forwarded, .. } | Side::Server(forwarded) => forwarded,
        }
    }

    /// The next sweep due, or never on a server.
    async fn due(&mut self) -> Sweep {
        match self {
            Side::Local {
                messages, sweep, ..
            } => tokio::select! {
                _ = messages.tick() => Sweep::Messages,
                _ = sweep.tick() => Sweep::Tokens,
            },
            Side::Server(_) => std::future::pending().await,
        }
    }
}

struct Follower {
    app: Arc<Pinrail>,
    host: String,
    link: pinrail_host_client::link::HostLink,
    events: tokio::sync::broadcast::Receiver<pinrail_host_client::link::HostEvent>,
    state: tokio::sync::watch::Receiver<pinrail_host_client::link::HostState>,
    side: Side,
    pending_auth: PendingAuth,
    /// The connection that was set up last, by its generation.
    set_up: Option<u64>,
}

impl Follower {
    async fn run(mut self) {
        use pinrail_host_client::link::{HostEvent, HostState};
        use tokio::sync::broadcast::error::RecvError;
        // a link that connected before this listened
        if matches!(self.link.state(), HostState::Ready { .. }) {
            self.connected(self.link.generation()).await;
        }
        loop {
            let next_auth = self.pending_auth.next();
            tokio::select! {
                event = self.events.recv() => match event {
                    Ok(HostEvent::Connected { generation, .. }) => self.connected(generation).await,
                    Ok(HostEvent::Disconnected { .. }) => {
                        if let Side::Server(_) = self.side {
                            self.app.runtime().forget_forwarder(&self.host);
                        }
                    }
                    Ok(HostEvent::Event { method, params }) => self.event(&method, params).await,
                    // events were missed: the host's list says where things are
                    Err(RecvError::Lagged(_)) => {
                        self.pending_auth.clear();
                        self.side.forwarded().take_pending(&self.link).await;
                        reconcile_listed(&self.app, &self.host, &self.link).await;
                    }
                    Err(RecvError::Closed) => break,
                },
                _ = async {
                    match next_auth {
                        Some(at) => tokio::time::sleep_until(at).await,
                        None => std::future::pending::<()>().await,
                    }
                } => {
                    for params in self.pending_auth.take_due(tokio::time::Instant::now()) {
                        record_program_status(&self.app, &self.host, &params).await;
                    }
                }
                changed = self.state.changed() => {
                    if changed.is_err() || *self.state.borrow() == HostState::Offline {
                        break;
                    }
                    // another computer removed this one: the link starts again
                    // without the direct route, or, for a server paired with a
                    // code, not at all
                    if *self.state.borrow() == HostState::Unpaired {
                        let host = &self.host;
                        if let Err(error) = self.app.runtime().hosts().set_host_unpaired(host, true) {
                            tracing::warn!("recording that {host} unpaired this computer failed: {error}");
                        }
                        self.app.runtime().unlink(host);
                        break;
                    }
                }
                sweep = self.side.due() => match sweep {
                    Sweep::Messages => {
                        if let Err(error) = self.app.runtime().sweep_messages().await {
                            tracing::warn!("sweeping the messages failed: {error}");
                        }
                    }
                    Sweep::Tokens => {
                        if let Err(error) = self.app.runtime().forget_tokens() {
                            tracing::warn!("forgetting run tokens failed: {error}");
                        }
                    }
                },
            }
        }
    }

    /// Sets up the connection `generation` once, as it is seen ready and
    /// as its event, and reconciles the runs each time: the event's list
    /// is as old as the connect, and runs may have started since.
    async fn connected(&mut self, generation: u64) {
        let (app, host, link) = (&self.app, &self.host, &self.link);
        self.pending_auth.clear();
        let new = self.set_up != Some(generation);
        self.set_up = Some(generation);
        if new && let Side::Server(forwarded) = &self.side {
            // before anything else: a device the person removed
            record_version(app, host, link).await;
            sync_devices(app, host, link).await;
            if let Some(url) = forwarded.connected(link).await {
                app.runtime().set_forwarder(host, url);
            }
        } else if new && let Side::Local { forwarded, .. } = &self.side {
            // what another computer's agents sent while no core controlled
            // this computer's host
            forwarded.take_pending(link).await;
        }
        reconcile_listed(app, host, link).await;
        if !new {
            return;
        }
        match self.side {
            // the agents this host finds, for the Start an agent dialog
            Side::Local { .. } => check_startable_later(app.clone(), just_before()),
            // a server's agents take the app's skill as it is now
            Side::Server(_) => {
                update_skills_later(app.clone(), host.clone());
                remove_chats_later(app.clone());
                pair_later(app.clone(), host.clone());
            }
        }
    }

    /// Acts on an event from the host.
    async fn event(&mut self, method: &str, params: Value) {
        let (app, host) = (&self.app, &self.host);
        match method {
            "api" => self.side.forwarded().notified(&self.link, params),
            "program_status" => {
                if let Some(params) = self
                    .pending_auth
                    .handle(params, tokio::time::Instant::now())
                {
                    record_program_status(app, host, &params).await;
                }
            }
            "notify" => {
                let now = chrono::Utc::now();
                match app.runtime().notification(&params, now) {
                    Ok(Some((agent, session, report))) => {
                        if let Err(error) =
                            app.reviews().report(&agent, &session, &report, false, now)
                        {
                            tracing::warn!("recording a notification failed: {error:?}");
                        }
                    }
                    Ok(None) => {}
                    Err(error) => tracing::warn!("reading a notification failed: {error}"),
                }
            }
            "foreground" => app.runtime().shell_event(host, method, &params),
            "exited" => {
                app.runtime().shell_event(host, method, &params);
                if let Some(terminal) = params["terminal"].as_str() {
                    self.pending_auth.cancel(terminal);
                    // a login terminal's end, on this computer: check the
                    // server at once
                    if let Side::Local { .. } = self.side
                        && let Some(server) = app.logins().login_ended(terminal)
                    {
                        crate::hosts::login::check_later(app, &server);
                    }
                }
                match app.runtime().exited(&params) {
                    Ok(Some(run)) => {
                        report_exit(app, &run);
                        // messages waiting to be typed go to the Queue
                        deliver_later(app, &run);
                    }
                    Ok(None) => {}
                    Err(error) => tracing::warn!("ending a run failed: {error}"),
                }
            }
            _ => {}
        }
    }
}

/// Deletes, in the background, the folders of the chats whose session is
/// gone on the servers that are linked. The others' go once they are.
pub fn remove_chats_later(app: Arc<Pinrail>) {
    tokio::spawn(async move {
        let runtime = app.runtime();
        for host in runtime.db.hosts().unwrap_or_default() {
            let gone = runtime.db.chats_to_remove(&host.id).unwrap_or_default();
            let Some(link) = runtime.ready_link(&host.id).filter(|_| !gone.is_empty()) else {
                continue;
            };
            for session in gone {
                let removed = link
                    .call(
                        "machine.chat_remove",
                        serde_json::json!({ "session": session }),
                    )
                    .await;
                if let Err(error) = removed {
                    tracing::warn!("deleting a chat's folder on {} failed: {error}", host.id);
                } else if let Err(error) = runtime.db.chat_removed(&session) {
                    tracing::warn!("recording a chat's deleted folder failed: {error}");
                }
            }
        }
    });
}

/// Asks the host again which agents it finds, in the background, unless
/// a check began at `since` or later. One check waiting to begin covers
/// every request made before it begins.
pub fn check_startable_later(app: Arc<Pinrail>, since: chrono::DateTime<chrono::Utc>) {
    if app
        .runtime()
        .startable_waiting
        .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return;
    }
    tokio::spawn(async move {
        let _ = app.runtime().check_startable(Some(since)).await;
    });
}

/// Takes the `pinrail` skill the app built, `{files, sha, base}`, for the
/// agents on servers, and brings the skills of the agents connected on each
/// linked server up to date with it.
pub fn share_skill(app: &Arc<Pinrail>, skill: Value) {
    for host in app.runtime().set_skill(skill) {
        update_skills_later(app.clone(), host);
    }
}

/// Brings the skills of the agents on the server `host` up to date in the
/// background, and sets up the agents of a server just added, unless the
/// person turned off setting up and updating agents automatically.
pub fn update_skills_later(app: Arc<Pinrail>, host: String) {
    let follows = app
        .settings()
        .value("/agents/auto_update")
        .as_bool()
        .unwrap_or(true);
    if !follows {
        return;
    }
    // on the runtime's own Tokio runtime, as the caller may be outside one
    let Some(tasks) = app
        .runtime()
        .tasks
        .get()
        .cloned()
        .or_else(|| tokio::runtime::Handle::try_current().ok())
    else {
        return;
    };
    tasks.spawn(async move {
        // a server just added has its agents set up first
        if let Err(error) = app.runtime().set_up_agents(&host).await {
            tracing::warn!("{error}");
        }
        if let Err(error) = app.runtime().update_skills(&host).await {
            tracing::warn!("{error}");
        }
    });
}

/// A second ago: a check begun since covers a connect seen now.
fn just_before() -> chrono::DateTime<chrono::Utc> {
    chrono::Utc::now() - chrono::TimeDelta::seconds(1)
}

async fn reconcile_listed(
    app: &Arc<Pinrail>,
    host: &str,
    link: &pinrail_host_client::link::HostLink,
) {
    // the boot of the host's computer, which ends its agents when it changes
    let boot = if host == LOCAL {
        pinrail_host_client::boot_id()
    } else {
        match link.call("host.info", json!({})).await {
            Ok(info) => {
                if let Some(system) = info["os"].as_str()
                    && let Err(error) = app.runtime().hosts().set_host_system(host, system)
                {
                    tracing::warn!("the system of a server could not be recorded: {error}");
                }
                info["boot_id"].as_str().map(str::to_string)
            }
            Err(_) => return,
        }
    };
    let listing = app.runtime().before_listing();
    if let Ok(terminals) = link.call("terminal.list", json!({})).await {
        app.runtime().note_shells(host, &terminals);
        app.runtime().shells_changed();
        reconcile(app, host, boot, link, &terminals, listing).await;
        deliver_waiting(app, host);
    }
}

/// Delivers the messages that waited for the agents still running on
/// `host`, as those sent while the link to it was down.
fn deliver_waiting(app: &Arc<Pinrail>, host: &str) {
    let live = crate::db::RunFilters {
        live: Some(true),
        host: Some(host.to_string()),
        ..Default::default()
    };
    match app.runtime().runs(&live) {
        Ok(runs) => runs.iter().for_each(|run| deliver_later(app, run)),
        Err(error) => tracing::warn!("reading the runs on host {host} failed: {error}"),
    }
}

/// Reconciles the runs with `terminals`, listed after the mark `listing`,
/// and stops the terminals of runs Pinrail no longer knows as live.
async fn reconcile(
    app: &Arc<Pinrail>,
    host: &str,
    boot: Option<String>,
    link: &pinrail_host_client::link::HostLink,
    terminals: &Value,
    listing: u64,
) {
    let reconciled = match app.runtime().reconcile(host, boot, terminals, listing) {
        Ok(reconciled) => reconciled,
        Err(error) => {
            tracing::warn!("reconciling the runs failed: {error}");
            return;
        }
    };
    for run in &reconciled.ended {
        report_exit(app, run);
        // messages waiting to be typed go to the Queue, as on an exit
        deliver_later(app, run);
    }
    for terminal in reconciled.orphans {
        let _ = link
            .call(
                "terminal.stop",
                json!({"terminal": terminal, "grace_ms": 2_000}),
            )
            .await;
    }
}

/// Delivers the messages waiting for the run's session in the background.
fn deliver_later(app: &Arc<Pinrail>, run: &crate::db::RunRow) {
    if let Some((agent, session)) = run.session.clone() {
        let app = app.clone();
        tokio::spawn(async move {
            let _ = app.runtime().deliver(&agent, &session).await;
        });
    }
}

/// Marks the session of a run whose agent exited as stopped.
fn report_exit(app: &Pinrail, run: &crate::db::RunRow) {
    let reason = match run.end_reason.as_deref() {
        Some("restart") => "restart",
        Some("exited" | "stopped") => "exited",
        // lost with its host, or its resume failed after the spawn: the
        // agent is gone all the same, and the session can be resumed
        Some(_) if run.terminal.is_some() => "exited",
        _ => return,
    };
    let Some((agent, session)) = &run.session else {
        return;
    };
    let now = chrono::Utc::now();
    let report = crate::db::Report {
        event: crate::db::ReportEvent::Ended {
            reason: Some(reason.to_string()),
        },
        at: now,
        process: run.process.clone(),
        origin: Default::default(),
        transcript_path: None,
        agent_turn: None,
        cut: false,
        source: crate::db::Source::Host,
    };
    if let Err(error) = app.reviews().report(agent, session, &report, false, now) {
        tracing::warn!("marking session {session} stopped failed: {error:?}");
    }
}

/// The environment the host and the agents it starts get: the app's, and
/// in a debug build started by `cargo run` (`tauri dev`), the app's without
/// what cargo, rustup, the Tauri CLI and npm set for that run. Left in,
/// they make every cargo build an agent runs rebuild what a build from a
/// terminal made, and the reverse, and pin rustup's toolchain in other
/// projects. A release build hands on its environment as it is.
fn host_env(vars: impl Iterator<Item = (String, String)>) -> Vec<(String, String)> {
    let vars: Vec<(String, String)> = vars.collect();
    if !cfg!(debug_assertions) || !vars.iter().any(|(k, _)| k == "CARGO_MANIFEST_DIR") {
        return vars;
    }
    let set_by_cargo = |key: &str| {
        matches!(
            key,
            "CARGO"
                | "CARGO_MANIFEST_DIR"
                | "CARGO_MANIFEST_PATH"
                | "CARGO_MANIFEST_LINKS"
                | "CARGO_PRIMARY_PACKAGE"
                | "CARGO_BIN_NAME"
                | "CARGO_CRATE_NAME"
                | "CARGO_RUSTC_CURRENT_DIR"
                | "DYLD_FALLBACK_LIBRARY_PATH"
                | "RUSTUP_TOOLCHAIN"
                | "RUSTUP_TOOLCHAIN_SOURCE"
                | "RUST_RECURSION_COUNT"
                | "INIT_CWD"
        ) || key.starts_with("CARGO_PKG_")
            || key.starts_with("CARGO_TERM_PROGRESS_")
            || key.starts_with("TAURI_")
            || key.starts_with("npm_")
    };
    vars.into_iter().filter(|(k, _)| !set_by_cargo(k)).collect()
}

/// The `pinrail-host` the app carries.
pub(crate) fn bundled_host() -> std::path::PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| host_beside(dir, &|p| p.is_file())))
        .unwrap_or_else(|| "pinrail-host".into())
}

/// The host's executable for an app whose binary is in `dir`. On macOS
/// the host is `Pinrail Host.app`: in `Contents/Helpers` of the app's
/// bundle, or beside a development build's binary. Elsewhere, and when
/// there is no bundle, it is `pinrail-host` beside the app's binary.
fn host_beside(
    dir: &std::path::Path,
    exists: &dyn Fn(&std::path::Path) -> bool,
) -> std::path::PathBuf {
    #[cfg(target_os = "macos")]
    {
        let executable = std::path::Path::new("Pinrail Host.app/Contents/MacOS/pinrail-host");
        let in_bundle = dir.join("../Helpers").join(executable);
        let beside = dir.join(executable);
        for candidate in [in_bundle, beside] {
            if exists(&candidate) {
                return candidate;
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = exists;
    dir.join(format!("pinrail-host{}", std::env::consts::EXE_SUFFIX))
}

#[cfg(test)]
mod host_env_tests {
    use super::host_env;

    fn vars(pairs: &[(&str, &str)]) -> impl Iterator<Item = (String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect::<Vec<_>>()
            .into_iter()
    }

    #[test]
    fn a_debug_build_started_by_cargo_hands_on_none_of_its_build_variables() {
        let env = host_env(vars(&[
            ("PATH", "/usr/bin"),
            ("HOME", "/Users/p"),
            ("CARGO_HOME", "/Users/p/.cargo"),
            ("CARGO_TARGET_DIR", "/tmp/target"),
            ("RUSTUP_HOME", "/Users/p/.rustup"),
            ("CARGO", "/bin/cargo"),
            ("CARGO_MANIFEST_DIR", "/work/app/src-tauri"),
            ("CARGO_MANIFEST_PATH", "/work/app/src-tauri/Cargo.toml"),
            ("CARGO_PKG_NAME", "pinrail-desktop"),
            ("CARGO_TERM_PROGRESS_WHEN", "always"),
            ("RUSTUP_TOOLCHAIN", "1.98.1"),
            ("RUST_RECURSION_COUNT", "1"),
            ("DYLD_FALLBACK_LIBRARY_PATH", "/work/target/debug"),
            ("TAURI_ENV_TARGET_TRIPLE", "aarch64-apple-darwin"),
            ("npm_config_local_prefix", "/work/app"),
            ("INIT_CWD", "/work/app"),
        ]));
        let keys: Vec<&str> = env.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(
            keys,
            [
                "PATH",
                "HOME",
                "CARGO_HOME",
                "CARGO_TARGET_DIR",
                "RUSTUP_HOME"
            ]
        );
    }

    #[test]
    fn an_app_not_started_by_cargo_hands_on_its_environment_as_it_is() {
        let given = [
            ("PATH", "/usr/bin"),
            ("RUSTUP_TOOLCHAIN", "nightly"),
            ("DYLD_FALLBACK_LIBRARY_PATH", "/opt/lib"),
        ];
        assert_eq!(host_env(vars(&given)), vars(&given).collect::<Vec<_>>());
    }
}

#[cfg(test)]
mod host_beside_tests {
    use super::host_beside;
    use std::path::{Path, PathBuf};

    fn found(dir: &str, existing: &[&str]) -> PathBuf {
        let existing: Vec<PathBuf> = existing.iter().map(PathBuf::from).collect();
        host_beside(Path::new(dir), &|p| existing.iter().any(|e| e == p))
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_host_bundle_is_found_in_the_app_s_helpers() {
        let helper =
            "/A/Pinrail.app/Contents/MacOS/../Helpers/Pinrail Host.app/Contents/MacOS/pinrail-host";
        assert_eq!(
            found("/A/Pinrail.app/Contents/MacOS", &[helper]),
            PathBuf::from(helper)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_host_bundle_is_found_beside_a_development_build() {
        let beside = "/w/target/debug/Pinrail Host.app/Contents/MacOS/pinrail-host";
        assert_eq!(found("/w/target/debug", &[beside]), PathBuf::from(beside));
    }

    #[test]
    fn without_a_bundle_the_host_is_the_binary_beside_the_app() {
        let binary = format!("pinrail-host{}", std::env::consts::EXE_SUFFIX);
        assert_eq!(
            found("/usr/lib/pinrail", &[]),
            Path::new("/usr/lib/pinrail").join(binary)
        );
    }
}

#[cfg(test)]
mod pending_auth_tests {
    use super::PendingAuth;
    use serde_json::json;
    use std::time::Duration;
    use tokio::time::Instant;

    #[test]
    fn holds_auth_until_grace_window_elapses_and_does_not_starve_on_repeats() {
        let mut pending = PendingAuth::new(Duration::from_secs(2));
        let t0 = Instant::now();
        let first =
            json!({"terminal": "t-1", "state": "blocked", "kind": "auth", "msg": "Sign in"});
        let second = json!({"terminal": "t-1", "state": "blocked", "kind": "auth", "msg": "Sign in required"});

        assert_eq!(pending.handle(first, t0), None);
        assert_eq!(pending.next(), Some(t0 + Duration::from_secs(2)));
        assert!(pending.take_due(t0 + Duration::from_secs(1)).is_empty());

        // A repeat updates the payload without pushing back the original deadline.
        assert_eq!(
            pending.handle(second.clone(), t0 + Duration::from_secs(1)),
            None
        );
        assert_eq!(pending.next(), Some(t0 + Duration::from_secs(2)));

        assert_eq!(pending.take_due(t0 + Duration::from_secs(2)), vec![second]);
        assert_eq!(pending.next(), None);
    }

    #[test]
    fn any_non_auth_top_level_status_cancels_the_held_auth_wait() {
        let mut pending = PendingAuth::new(Duration::from_secs(2));
        let t0 = Instant::now();
        let auth = json!({"terminal": "t-1", "state": "blocked", "kind": "auth"});

        for next in [
            json!({"terminal": "t-1", "state": "idle"}),
            json!({"terminal": "t-1", "state": "clear"}),
            json!({"terminal": "t-1", "state": "blocked", "kind": "permission"}),
        ] {
            assert_eq!(pending.handle(auth.clone(), t0), None);
            assert_eq!(
                pending.handle(next.clone(), t0 + Duration::from_millis(500)),
                Some(next)
            );
            assert_eq!(pending.next(), None);
        }
    }

    #[test]
    fn child_records_neither_hold_nor_cancel_the_parent_auth_wait() {
        let mut pending = PendingAuth::new(Duration::from_secs(2));
        let t0 = Instant::now();
        let auth = json!({"terminal": "t-1", "state": "blocked", "kind": "auth"});
        let child_idle = json!({"terminal": "t-1", "state": "idle", "id": "sub-1"});
        let child_auth =
            json!({"terminal": "t-1", "state": "blocked", "kind": "auth", "id": "sub-1"});

        assert_eq!(pending.handle(child_auth.clone(), t0), Some(child_auth));
        assert_eq!(pending.next(), None);

        assert_eq!(pending.handle(auth.clone(), t0), None);
        assert_eq!(
            pending.handle(child_idle.clone(), t0 + Duration::from_millis(200)),
            Some(child_idle)
        );
        assert_eq!(pending.take_due(t0 + Duration::from_secs(2)), vec![auth]);
    }

    #[test]
    fn cancel_drops_the_held_auth_wait_for_that_terminal() {
        let mut pending = PendingAuth::new(Duration::from_secs(2));
        let t0 = Instant::now();
        let auth = json!({"terminal": "t-1", "state": "blocked", "kind": "auth"});

        assert_eq!(pending.handle(auth, t0), None);
        pending.cancel("t-1");
        assert_eq!(pending.next(), None);
        assert!(pending.take_due(t0 + Duration::from_secs(5)).is_empty());
    }
}
