//! Application construction and operations shared by every interface.

use std::fs::{File, OpenOptions, TryLockError};
#[cfg(not(windows))]
use std::io::Write;
use std::path::Path;
use std::sync::Arc;

use crate::Config;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::attachments::{Attachments, UploadError};
use crate::db::Db;
use crate::error::Error;
use crate::events::Events;
use crate::items::Items;
use crate::plugins::{self as plugin_store, Bundles, Catalog, PluginService, Registry};
use crate::projects::Projects;
use crate::reviews::Reviews;
use crate::settings::{SettingsReader, SettingsService};
use crate::telemetry::Telemetry;
use crate::themes::Themes;

/// The running application, shared by the desktop and HTTP interfaces.
/// Opening it initializes local storage and services without starting a
/// server. It holds the configuration, the lock on the data directory and
/// the services, and the services own the storage.
#[derive(Debug)]
pub struct Pinrail {
    config: Config,
    events: Events,
    settings: SettingsService,
    themes: Themes,
    plugins: PluginService,
    reviews: Reviews,
    projects: Projects,
    items: Items,
    notifications: crate::notifications::Notifications,
    browser: crate::browser::Browser,
    browser_link: Arc<crate::browser_link::BrowserLink>,
    attachments: Attachments,
    session_files: crate::session_files::SessionFiles,
    picks: crate::picks::Picks,
    recordings: crate::recordings::Recordings,
    bundles: Bundles,
    telemetry: Arc<Telemetry>,
    runtime: crate::runtime::Runtime,
    logins: crate::hosts::login::Logins,
    /// The data directory's lock, held until the application is dropped
    _lock: File,
}

impl Pinrail {
    /// The configuration this application was opened with.
    pub fn config(&self) -> &Config {
        &self.config
    }

    /// The shared channel for review, settings and plugin events.
    /// Who hears what happened, and what a client that was away missed.
    pub fn events(&self) -> &Events {
        &self.events
    }

    /// Review operations share the application's storage, registry and event bus.
    pub fn reviews(&self) -> &Reviews {
        &self.reviews
    }

    /// The person's projects: named sets of repositories.
    pub fn projects(&self) -> &Projects {
        &self.projects
    }

    /// Work items: what the person and agents record and work through.
    pub fn items(&self) -> &Items {
        &self.items
    }

    /// The person's notifications: the lists, the counts, and their read
    /// and done state.
    pub fn notifications(&self) -> &crate::notifications::Notifications {
        &self.notifications
    }

    /// Browser extensions: pairing, and the paired extensions' tokens.
    pub fn browser(&self) -> &crate::browser::Browser {
        &self.browser
    }

    /// The links of the paired extensions, and the tabs they share with
    /// sessions.
    pub fn browser_link(&self) -> &crate::browser_link::BrowserLink {
        &self.browser_link
    }

    /// The plugin bundles the app holds, by hash.
    pub fn bundles(&self) -> &Bundles {
        &self.bundles
    }

    /// The files sent beside reviews, stored by their hash.
    pub fn attachments(&self) -> &Attachments {
        &self.attachments
    }

    /// The files the person attaches to sessions' prompts.
    pub fn session_files(&self) -> &crate::session_files::SessionFiles {
        &self.session_files
    }

    /// The elements picked in the browser extension, per session.
    pub fn picks(&self) -> &crate::picks::Picks {
        &self.picks
    }

    /// What the person recorded in the browser extension, per session.
    pub fn recordings(&self) -> &crate::recordings::Recordings {
        &self.recordings
    }

    /// Settings reads and changes share validation, persistence and notifications.
    pub fn settings(&self) -> &SettingsService {
        &self.settings
    }

    /// Anonymous usage data: the events recorded, and where they wait.
    pub fn telemetry(&self) -> &Arc<Telemetry> {
        &self.telemetry
    }

    /// The agent runtime: the link to the terminal host.
    pub fn runtime(&self) -> &crate::runtime::Runtime {
        &self.runtime
    }

    /// The logins of the servers reached with SSH.
    pub fn logins(&self) -> &crate::hosts::login::Logins {
        &self.logins
    }

    /// The bundled themes and the person's own.
    pub fn themes(&self) -> &Themes {
        &self.themes
    }

    /// Plugin operations share the registry, persistence and change notifications.
    pub fn plugins(&self) -> &PluginService {
        &self.plugins
    }

    /// Sends a plugin's sample as a new review: its files stored, its
    /// request submitted like any other. `overrides` may name the `sample`
    /// (the first otherwise) and give a `title`, `requested_by` or
    /// `origin`; the sample's are used otherwise.
    pub fn send_sample(
        &self,
        name: &str,
        overrides: &Value,
    ) -> Result<crate::reviews::Review, Error> {
        let which = overrides.get("sample").and_then(Value::as_str);
        let sample = self.plugins.sample(name, which)?;
        let mut stored = Vec::new();
        for file in &sample.files {
            let bytes = std::fs::read(&file.path)?;
            let sha256 = format!("{:x}", Sha256::digest(&bytes));
            if self.attachments.stored(&sha256)?.is_none() {
                let mut upload = self.attachments.begin(&sha256)?;
                let too_large = |_| {
                    Error::invalid(
                        format!("/attachments/{}", file.name),
                        "is larger than the app takes",
                    )
                };
                upload.write(&bytes).map_err(|e| match e {
                    UploadError::Failed(error) => error,
                    other => too_large(other),
                })?;
                upload.finish().map_err(|e| match e {
                    UploadError::Failed(error) => error,
                    other => too_large(other),
                })?;
            }
            stored.push((sha256, bytes.len() as u64));
        }
        let mut body = sample.request(name, &stored);
        for key in ["title", "requested_by", "origin", "session"] {
            if let Some(value) = overrides.get(key).filter(|v| !v.is_null()) {
                body[key] = value.clone();
            }
        }
        self.reviews.submit(&body, None)
    }

    /// Locks the data directory, opens the database, loads the installed
    /// plugins with the catalog of those the app carries, and wires the
    /// services together. The caller decides how the application is held:
    /// serving it over HTTP wants an `Arc`, a one-off operation does not.
    ///
    /// A directory another Pinrail has open is refused with
    /// [`Error::InUse`] before anything in it is touched.
    pub fn open(config: Config) -> Result<Self, Error> {
        let mut catalogs = vec![Catalog::builtin()];
        if let Some(dir) = &config.catalog_dir {
            catalogs.push(Catalog::of_dir(dir)?);
        }
        Self::open_with(config, catalogs)
    }

    /// [`Pinrail::open`] with these catalogs to install and update from.
    pub(crate) fn open_with(config: Config, catalogs: Vec<Catalog>) -> Result<Self, Error> {
        private_dir(&config.data_dir)?;
        let lock = lock_data_dir(&config.data_dir)?;
        let db = Arc::new(Db::open(&config.db_path())?);
        plugin_store::tidy(&config.plugins_dir())?;
        let bundles = Bundles::open(&config.plugin_bundles_dir(), db.clone())?;
        let registry = Arc::new(Registry::open(
            db.clone(),
            bundles.clone(),
            config.plugins_dir(),
            catalogs,
        )?);
        update_official(&db, &registry);
        let events = Events::new(db.clone());
        let settings =
            SettingsService::open(&config.data_dir, db.clone(), registry.clone(), events.bus());
        let telemetry = Arc::new(if config.telemetry_env {
            Telemetry::open(&config.data_dir, settings.reader())
        } else {
            Telemetry::open_with(&config.data_dir, settings.reader(), |_| false)
        });
        let follows = telemetry.clone();
        let reader = settings.reader();
        settings.follow(move |keys| count_settings(&follows, &reader, keys));
        // which notices raise a system notification, by the person's settings
        events.bus().follow_settings(settings.reader());
        // what the inbox shows, as the person sets it
        inbox_hidden(&db, &settings.reader());
        let (inbox_db, inbox_reader) = (db.clone(), settings.reader());
        settings.follow(move |_| inbox_hidden(&inbox_db, &inbox_reader));
        // what waits is in the inbox, whatever the notifications missed
        let notifications = crate::notifications::Notifications::new(db.clone(), events.bus());
        if let Err(error) = notifications.reconcile() {
            tracing::warn!("the notifications could not be reconciled: {error}");
        }
        let browser = crate::browser::Browser::new(db.clone(), events.bus());
        let browser_link = Arc::new(crate::browser_link::BrowserLink::new(
            db.clone(),
            events.bus(),
        ));
        let themes = Themes::open(&config.themes_dir(), db.clone(), events.bus())?;
        let plugins = PluginService::new(
            db.clone(),
            registry.clone(),
            events.bus(),
            telemetry.clone(),
        );
        let attachments = Attachments::open(
            &config.attachments_dir(),
            db.clone(),
            config.max_attachment_bytes,
        )?;
        let projects = Projects::new(db.clone(), events.bus(), attachments.clone());
        let items = Items::new(
            db.clone(),
            events.bus(),
            config.user.clone(),
            attachments.clone(),
            settings.reader(),
            telemetry.clone(),
        );
        let reviews = Reviews::new(
            db.clone(),
            registry.clone(),
            events.bus(),
            config.user.clone(),
            attachments.clone(),
            telemetry.clone(),
        );
        let picks = crate::picks::Picks::new(db.clone());
        let session_files = crate::session_files::SessionFiles::new(
            crate::session_files::root(&config.data_dir),
            db.clone(),
        );
        // the agents it runs, and their hooks and pinrail commands, reach
        // this core through its server.json, whatever other server the
        // computer runs
        let mut run_env = config.run_env.clone();
        run_env.insert(
            "PINRAIL_DATA_DIR".to_string(),
            config.data_dir.to_string_lossy().into_owned(),
        );
        let runtime = crate::runtime::Runtime::new(
            db,
            events.bus(),
            run_env,
            config.session_env.clone(),
            crate::session_files::root(&config.data_dir),
            browser_link.clone(),
            &config.data_dir,
        );
        let logins = crate::hosts::login::Logins::new(config.ssh_program.clone(), &config.data_dir);
        Ok(Self {
            config,
            logins,
            events,
            settings,
            themes,
            plugins,
            reviews,
            projects,
            items,
            notifications,
            browser,
            browser_link,
            attachments,
            session_files,
            picks,
            recordings: crate::recordings::Recordings::default(),
            bundles,
            telemetry,
            runtime,
            _lock: lock,
        })
    }
}

/// Brings telemetry in line with a change of its settings, and counts the
/// changes of other settings that the usage data counts: the first launch,
/// once the notice has been shown, a theme of the person's own chosen, and
/// notifications paused.
fn count_settings(telemetry: &Telemetry, settings: &SettingsReader, keys: &[String]) {
    use crate::telemetry::{self, Event};
    let changed = |key: &str| keys.iter().any(|k| k == key);
    if keys.iter().any(|k| k.starts_with("/telemetry")) {
        telemetry.sync();
    }
    if changed(telemetry::NOTICE_SHOWN) && !settings.value(telemetry::NOTICE_SHOWN).is_null() {
        telemetry.record(Event::AppStarted { first_run: true });
    }
    let own_theme = ["/appearance/dark_theme", "/appearance/light_theme"]
        .into_iter()
        .filter(|key| changed(key))
        .any(|key| {
            settings
                .value(key)
                .as_str()
                .is_some_and(|id| !crate::themes::is_bundled(id))
        });
    if own_theme {
        telemetry.record(Event::FeatureUsed {
            feature: telemetry::CUSTOM_THEME,
        });
    }
    if changed("/notifications/paused_until")
        && !settings.value("/notifications/paused_until").is_null()
    {
        telemetry.record(Event::FeatureUsed {
            feature: telemetry::NOTIFICATIONS_PAUSED,
        });
    }
}

/// Updates each official plugin to the newest version the app's catalogs
/// offer, so a new Pinrail release also updates its plugins. Each
/// review keeps the version it was submitted to. A plugin installed from a
/// folder, a zip or a link is left alone, and an update that fails leaves
/// the version installed before.
fn update_official(db: &Db, registry: &Registry) {
    for plugin in registry.all() {
        let Some(entry) = registry.update_for(&plugin.name) else {
            continue;
        };
        let (id, version) = (entry.id(), entry.version.clone());
        match crate::plugins::install::install_offered(db, registry, &id, Some(&version)) {
            Ok(_) => tracing::info!("{id} updated from {} to {version}", plugin.version),
            Err(error) => tracing::warn!("{id} not updated to {version}: {error}"),
        }
    }
}

/// Takes `pinrail.lock` in the data directory, and writes this process's id
/// into it for the message another open shows; on Windows, which lets no
/// other process read a locked file, into `pinrail.pid` beside it. Opening
/// cleans up what a stopped server left behind, which for a running one is
/// its uploads and installs in progress, so only one application may have
/// the directory open. The operating system releases the lock when the
/// process ends, however it ends.
fn lock_data_dir(dir: &Path) -> Result<File, Error> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("pinrail.lock"))?;
    match file.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            let who = match locked_by(dir) {
                Some(pid) => format!("Another Pinrail (process {pid})"),
                None => "Another Pinrail".to_string(),
            };
            return Err(Error::InUse(format!("{who} is using {}", dir.display())));
        }
        Err(TryLockError::Error(error)) => return Err(error.into()),
    }
    #[cfg(not(windows))]
    {
        file.set_len(0)?;
        (&file).write_all(std::process::id().to_string().as_bytes())?;
    }
    #[cfg(windows)]
    std::fs::write(dir.join(HOLDER_FILE), std::process::id().to_string())?;
    Ok(file)
}

/// The file the process that holds the data directory's lock writes its id
/// into: the lock file itself, or a file beside it on Windows.
const HOLDER_FILE: &str = if cfg!(windows) {
    "pinrail.pid"
} else {
    "pinrail.lock"
};

/// The process that holds the data directory's lock, as it wrote itself
/// into [`HOLDER_FILE`]: the one to stop when [`Pinrail::open`] answers
/// [`Error::InUse`]. `None` when the file is missing or names no process.
pub fn locked_by(dir: &Path) -> Option<u32> {
    std::fs::read_to_string(dir.join(HOLDER_FILE))
        .ok()?
        .trim()
        .parse()
        .ok()
}

/// Creates the data directory readable by its owner only, and closes an
/// existing one that others can read: it holds every review, decision and
/// file, and the person token, and everything in it is created beneath it.
/// On Windows that is an ACL of this user and the system, which the files
/// made in it inherit.
fn private_dir(dir: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if std::fs::metadata(dir)?.permissions().mode() & 0o077 != 0 {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        }
    }
    #[cfg(windows)]
    pinrail_host_client::make_private(dir)?;
    Ok(())
}

/// The inbox's settings, each with the reasons it turns on or off.
const INBOX_SETTINGS: &[(&str, &[&str])] = &[
    ("item_added", &["item_added"]),
    ("item_commented", &["item_commented"]),
    ("item_closed", &["item_closed"]),
    ("item_claimed", &["item_claimed"]),
    ("item_changed", &["item_changed"]),
    ("agent_finished", &["agent_finished", "agent_failed"]),
    ("agent_stopped", &["agent_stopped"]),
    ("agent_note", &["agent_note"]),
    ("review_ended", &["review_withdrawn", "review_expired"]),
];

/// Tells the database what the inbox leaves out: the reasons the person
/// turned off, and the repositories and projects they muted.
fn inbox_hidden(db: &Db, settings: &crate::settings::SettingsReader) {
    let hidden: Vec<&str> = INBOX_SETTINGS
        .iter()
        .filter(|(key, _)| settings.value(&format!("/inbox/show/{key}")) == Value::Bool(false))
        .flat_map(|(_, reasons)| reasons.iter().copied())
        .collect();
    let muted: Vec<String> = settings
        .value("/inbox/muted_repos")
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    if let Err(error) = db.set_inbox_rules(&hidden, &muted) {
        tracing::warn!("the inbox settings could not be applied: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::carried;
    use crate::plugins::{carried_version, later, next_major};
    use serde_json::json;

    /// The version of `list` the app bundles.
    fn carried_list() -> String {
        carried_version("list")
    }

    /// The app's catalog with `list` at another version; `new_line` also
    /// gives its decisions another shape, as a new major version may.
    fn with_list(version: &str, new_line: bool) -> Catalog {
        let plugins = carried()
            .into_iter()
            .map(|(folder, files)| {
                if folder != "list" {
                    return (folder, files);
                }
                let files = files
                    .into_iter()
                    .map(|(path, bytes)| match path.as_str() {
                        "manifest.json" => {
                            // the same bytes with the bundled version, so the bundle is identical
                            let text = String::from_utf8(bytes).unwrap();
                            let bumped = text.replace(
                                &format!("\"{}\"", carried_list()),
                                &format!("\"{version}\""),
                            );
                            (path, bumped.into_bytes())
                        }
                        "schemas/decision.schema.json" if new_line => (
                            path,
                            json!({"type": "object", "required": ["verdict"]})
                                .to_string()
                                .into_bytes(),
                        ),
                        _ => (path, bytes),
                    })
                    .collect();
                (folder, files)
            })
            .collect();
        Catalog::of(plugins)
    }

    fn install(app: &Pinrail, id: &str) -> Value {
        tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(app.plugins().install_offered(id))
            .unwrap()
    }

    /// The catalog's entry for `id`.
    fn offered_entry(app: &Pinrail, id: &str) -> Value {
        app.plugins().catalog()["plugins"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == id)
            .cloned()
            .unwrap_or(Value::Null)
    }

    fn row(app: &Pinrail, name: &str) -> Value {
        app.plugins().listing(&json!({}))["plugins"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == name)
            .cloned()
            .unwrap_or(Value::Null)
    }

    /// The app carries its official plugins and installs none of them:
    /// the person chooses.
    #[test]
    fn nothing_is_installed_until_the_person_chooses_it() {
        let dir = tempfile::tempdir().unwrap();
        let app = Pinrail::open(Config::new(dir.path(), 0)).unwrap();
        assert_eq!(app.plugins().listing(&json!({}))["plugins"], json!([]));
        let catalog = app.plugins().catalog();
        assert_eq!(catalog["format"], 1);
        // every plugin offered, none installed, list and feedback among them
        let offered = catalog["plugins"].as_array().unwrap();
        assert!(
            offered
                .iter()
                .all(|p| p["installed"].is_null() && p["needs"].is_null())
        );
        for id in ["forgeplane/list", "forgeplane/feedback"] {
            assert!(offered.iter().any(|p| p["id"] == id), "{id}");
        }

        let installed = install(&app, "forgeplane/list");
        assert_eq!(installed["install"]["source_kind"], "index");
        assert_eq!(installed["install"]["source"], "forgeplane/list");
        assert_eq!(
            offered_entry(&app, "forgeplane/list")["installed"],
            carried_list()
        );
        // an agent asking with it is told how to install it
        for error in [
            app.reviews()
                .submit(
                    &json!({"plugin": "feedback", "title": "Not installed", "payload": {}}),
                    None,
                )
                .unwrap_err(),
            app.send_sample("feedback", &json!({})).unwrap_err(),
        ] {
            assert!(
                error
                    .to_string()
                    .contains("pinrail plugins install feedback"),
                "{error}"
            );
        }
    }

    /// The next app bundles list 2.0.0 and installs it at startup. New
    /// reviews use it, and each review keeps the version it was submitted
    /// to. An older app that opens the same data installs nothing and
    /// changes nothing.
    #[test]
    fn a_newer_release_in_the_next_app_is_installed_when_it_opens() {
        let dir = tempfile::tempdir().unwrap();
        let config = Config::new(dir.path(), 0);
        let app = Pinrail::open(config.clone()).unwrap();
        install(&app, "list");
        let payload = json!({"groups": [{"title": "g", "items": [{"id": 1, "title": "one"}]}]});
        let submit = |app: &Pinrail, title: &str| {
            app.reviews()
                .submit(
                    &json!({"plugin": "list", "title": title, "payload": payload}),
                    None,
                )
                .unwrap()
        };
        let old = submit(&app, "With the carried release");
        assert_eq!(old.plugin_version, carried_list());
        assert_eq!(row(&app, "list")["update"], Value::Null);
        drop(app);

        let major = next_major(&carried_list());
        let app = Pinrail::open_with(config.clone(), vec![with_list(&major, true)]).unwrap();
        assert_eq!(row(&app, "list")["version"], major);
        assert_eq!(row(&app, "list")["update"], Value::Null);
        let new = submit(&app, "With the next major release");
        assert_eq!(new.plugin_version, major);
        assert_ne!(new.plugin_bundle, old.plugin_bundle);

        // each decided with its own release's schema
        let one = json!({"decisions": [{"id": 1, "action": "accept"}], "undecided": []});
        assert!(
            app.reviews()
                .decide(&new.id, &one, None, None, &crate::reviews::Source::api())
                .is_err()
        );
        app.reviews()
            .decide(&old.id, &one, None, None, &crate::reviews::Source::api())
            .unwrap();
        app.reviews()
            .decide(
                &new.id,
                &json!({"verdict": "ok"}),
                None,
                None,
                &crate::reviews::Source::api(),
            )
            .unwrap();
        let rendered = app
            .plugins()
            .fetch_review(&old.plugin, old.plugin_bundle.as_deref())
            .unwrap();
        assert_eq!(rendered.version, carried_list());
        drop(app);

        let app = Pinrail::open(config).unwrap();
        assert_eq!(row(&app, "list")["version"], major);
        assert_eq!(row(&app, "list")["update"], Value::Null);
    }

    /// The update is the highest version any catalog offers, as it will be
    /// with the registry's index beside the app's catalog; a plugin a
    /// catalog drops stays installed.
    #[test]
    fn the_highest_version_of_any_catalog_is_installed() {
        let dir = tempfile::tempdir().unwrap();
        let config = Config::new(dir.path(), 0);
        let app = Pinrail::open(config.clone()).unwrap();
        let from_one = install(&app, "list")["install"].clone();
        drop(app);

        // the same release from another catalog makes the same record
        let app =
            Pinrail::open_with(config.clone(), vec![with_list(&carried_list(), false)]).unwrap();
        let from_other = install(&app, "forgeplane/list")["install"].clone();
        for key in ["source_kind", "source", "bundle", "link"] {
            assert_eq!(from_one[key], from_other[key], "{key}");
        }
        drop(app);

        let highest = later(&carried_list(), 2);
        let catalogs = vec![
            Catalog::builtin(),
            with_list(&highest, false),
            with_list(&later(&carried_list(), 1), false),
        ];
        let app = Pinrail::open_with(config.clone(), catalogs).unwrap();
        assert_eq!(row(&app, "list")["version"], highest);
        assert_eq!(row(&app, "list")["update"], Value::Null);
        drop(app);

        let app = Pinrail::open_with(config, vec![]).unwrap();
        assert_eq!(row(&app, "list")["version"], highest);
        assert_eq!(row(&app, "list")["update"], Value::Null);
    }

    /// A version a catalog offers can be asked for by its number, an older
    /// one too; one no catalog offers is refused.
    #[test]
    fn an_offered_version_is_installed_when_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        let newer = later(&carried_list(), 1);
        let catalogs = vec![Catalog::builtin(), with_list(&newer, false)];
        let app = Pinrail::open_with(Config::new(dir.path(), 0), catalogs).unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let at = |version: &str| {
            runtime.block_on(app.plugins().install_offered_at("list", Some(version)))
        };
        assert_eq!(at(&carried_list()).unwrap()["version"], carried_list());
        assert_eq!(row(&app, "list")["update"], newer);
        assert!(at(&later(&newer, 1)).is_err());
        assert_eq!(at(&newer).unwrap()["version"], newer);
    }
}
