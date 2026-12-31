//! Projects as an application operation: named sets of repositories the
//! person makes in the app to group the inbox and the sidebar by. Agents
//! and the CLI know nothing of them: a review or a session names only its
//! repository, and its project is looked up when it is read.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use chrono::Utc;
use pinrail_runtime::checkout;
use serde_json::{Value, json};
use sha2::Digest;

use crate::attachments::{Attachments, UploadError};
use crate::db::{Change, Db, Details, NotChanged, WorkspaceChange, WorkspaceRefused};
use crate::error::Error;
use crate::events::{self, Bus, Notice};

/// The longest name a project can have.
pub const MAX_NAME: usize = 80;
/// The longest description a project can have.
pub const MAX_DESCRIPTION: usize = 280;
/// The colours a project's avatar can take, by the names the app draws them by.
pub const COLORS: [&str; 16] = [
    "red", "orange", "amber", "lime", "green", "teal", "cyan", "blue", "indigo", "violet",
    "fuchsia", "pink", "rose", "brown", "slate", "gray",
];
/// The largest PNG a project's avatar takes: the app sends 256 pixels square.
pub const MAX_IMAGE: usize = 512 * 1024;
/// How every PNG file begins.
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

/// The most letters or digits a project's avatar takes in place of the
/// name's first letter.
pub const MAX_LETTERS: usize = 3;
/// The longest emoji a project's avatar takes: one emoji, with its skin tone
/// or the pieces joined into it, runs to several characters.
pub const MAX_EMOJI: usize = 8;
/// The longest repository name a project takes, as origins give it.
pub const MAX_REPO: usize = 200;

#[derive(Debug)]
pub struct Projects {
    db: Arc<Db>,
    bus: Bus,
    /// where the avatars' PNGs are stored, with the files sent beside reviews
    attachments: Attachments,
    /// what each session's folder was read to be, with the state of its
    /// repository's configuration then: Git runs again only once it changes
    checkouts: Mutex<HashMap<String, ReadCheckout>>,
}

/// A folder's checkout, as read when its configuration was `config`.
#[derive(Debug, Clone, PartialEq)]
struct ReadCheckout {
    config: Option<(SystemTime, u64)>,
    /// its top folder and the repository it names; none outside a checkout
    names: Option<(String, String)>,
}

impl Projects {
    pub(crate) fn new(db: Arc<Db>, bus: Bus, attachments: Attachments) -> Self {
        Projects {
            db,
            bus,
            attachments,
            checkouts: Mutex::default(),
        }
    }

    /// Reads which repository the folder of each session on this computer
    /// names now, and moves the sessions of a checkout that has another name
    /// than before. Returns how many checkouts had one.
    pub fn follow_checkouts(&self) -> Result<usize, Error> {
        let mut tops: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
        for folder in self.db.session_folders()? {
            let path = Path::new(&folder);
            let config = checkout::config_file(path)
                .and_then(|file| std::fs::metadata(file).ok())
                .and_then(|m| Some((m.modified().ok()?, m.len())));
            let known = self.checkouts.lock().unwrap().get(&folder).cloned();
            let read = match known {
                Some(known) if known.config == config => known,
                _ => {
                    let names = config
                        .and_then(|_| checkout::of(path))
                        .and_then(|found| Some((found.top, found.repo?)));
                    let read = ReadCheckout { config, names };
                    let mut checkouts = self.checkouts.lock().unwrap();
                    checkouts.insert(folder.clone(), read.clone());
                    read
                }
            };
            if let Some(names) = read.names {
                tops.entry(names).or_default().push(folder);
            }
        }
        let mut renamed = 0;
        for ((top, repo), folders) in tops {
            if let Some(event_id) = self.db.name_checkout(&top, &folders, &repo, Utc::now())? {
                self.announce(event_id);
                renamed += 1;
            }
        }
        Ok(renamed)
    }

    /// What merging the repository `from` into `into` moves.
    pub fn merge_preview(&self, from: &str, into: &str) -> Result<Value, Error> {
        self.db
            .merge_preview(from, into)?
            .map(|holds| holds.to_json())
            .ok_or_else(|| Error::NotFound(format!("repository {from} or {into}")))
    }

    /// Moves everything in the repository `from` to `into`. Returns what
    /// moved.
    pub fn merge(&self, from: &str, into: &str) -> Result<Value, Error> {
        if from == into {
            return Err(Error::invalid("/into", "is the repository itself"));
        }
        let (moved, event_id) = self
            .db
            .merge_repo(from, into, Utc::now())?
            .ok_or_else(|| Error::NotFound(format!("repository {from} or {into}")))?;
        if moved.items > 0 {
            // the lists of items, and what names one, read their keys again
            let prefix = moved.new_prefix.as_ref().or(moved.prefix.as_ref());
            let attrs = json!({"repo": into, "prefix": prefix});
            let kind = events::PREFIX_CHANGED;
            let id = self.db.append_event(None, kind, None, &attrs)?;
            self.bus.publish(Notice::new(id, kind, &attrs));
        }
        self.announce(event_id);
        Ok(moved.to_json())
    }

    /// Stops sending what names a merged repository to the one it was merged
    /// into.
    pub fn release_name(&self, repo: &str) -> Result<(), Error> {
        let event_id = self
            .db
            .release_name(repo)?
            .ok_or_else(|| Error::NotFound(format!("merged repository {repo}")))?;
        self.announce(event_id);
        Ok(())
    }

    /// Stops offering to move what is left in a renamed repository.
    pub fn keep_separate(&self, repo: &str) -> Result<(), Error> {
        if let Some(event_id) = self.db.keep_repo(repo, Utc::now())? {
            self.announce(event_id);
        }
        Ok(())
    }

    /// Every project with its repositories and what they hold, by name,
    /// the repositories in no project, the workspaces, and the prefixes of
    /// old keys that still find an item: `projects`, `loose`, `workspaces`
    /// and `old_prefixes`; and in `renamed`, the repositories with another
    /// name now and what is still under the old one.
    pub fn listing(&self) -> Result<Value, Error> {
        let (projects, loose) = self.db.projects(Utc::now())?;
        Ok(json!({
            "projects": projects.iter().map(|p| p.to_json()).collect::<Vec<_>>(),
            "loose": loose.iter().map(|r| r.to_json()).collect::<Vec<_>>(),
            "workspaces": self.workspaces()?,
            "renamed": self.db.renamed_repos()?.iter().map(|r| r.to_json()).collect::<Vec<_>>(),
            "old_prefixes": self.db.old_prefixes()?.into_iter().collect::<BTreeMap<_, _>>(),
        }))
    }

    /// One project, as the listing gives it.
    pub fn get(&self, id: &str) -> Result<Value, Error> {
        let (projects, _) = self.db.projects(Utc::now())?;
        projects
            .iter()
            .find(|p| p.id == id)
            .map(|p| p.to_json())
            .ok_or_else(|| Error::NotFound(format!("project {id}")))
    }

    /// Creates a project with what `details` gives (a description, a
    /// colour, an emoji, each optional) in a workspace, the default one with
    /// `None`, and these repositories, moving any that are in another
    /// project or workspace. Returns it.
    pub fn create(
        &self,
        name: &str,
        details: &Details,
        workspace: Option<&str>,
        repos: &[String],
    ) -> Result<Value, Error> {
        let name = checked_name(name)?;
        let details = Details {
            description: checked(&details.description, checked_description)?,
            color: checked(&details.color, checked_color)?,
            emoji: checked(&details.emoji, checked_emoji)?,
        };
        let repos = repos
            .iter()
            .enumerate()
            .map(|(i, repo)| checked_repo(repo, &format!("/repos/{i}")))
            .collect::<Result<Vec<_>, _>>()?;
        let id = crate::id::next_project();
        let event_id = self
            .db
            .create_project(&id, &name, &details, workspace, &repos, Utc::now())?
            .map_err(|e| match e {
                NotChanged::NoWorkspace => {
                    Error::NotFound(format!("workspace {}", workspace.unwrap_or_default()))
                }
                e => refused(e, &id),
            })?;
        self.announce(event_id);
        self.get(&id)
    }

    /// Changes what `change` gives of a project: a field left out stays as
    /// it is, and an empty or removed description, colour or emoji goes.
    /// Returns it.
    pub fn update(&self, id: &str, change: &Change) -> Result<Value, Error> {
        let removable = |field: &Option<Option<String>>,
                         check: fn(&str) -> Result<Option<String>, Error>|
         -> Result<Option<Option<String>>, Error> {
            field
                .as_ref()
                .map(|value| checked(value, check))
                .transpose()
        };
        let change = Change {
            name: change.name.as_deref().map(checked_name).transpose()?,
            description: removable(&change.description, checked_description)?,
            color: removable(&change.color, checked_color)?,
            emoji: removable(&change.emoji, checked_emoji)?,
        };
        let event_id = self
            .db
            .update_project(id, &change)?
            .map_err(|e| refused(e, id))?;
        self.announce(event_id);
        self.get(id)
    }

    /// Sets the PNG a project's avatar shows, in place of its emoji or its
    /// letter. Returns the project.
    pub fn set_image(&self, id: &str, png: &[u8]) -> Result<Value, Error> {
        if !png.starts_with(PNG_SIGNATURE) {
            return Err(Error::invalid("", "is not a PNG image"));
        }
        if png.len() > MAX_IMAGE {
            return Err(Error::invalid(
                "",
                format!("is larger than {} KB", MAX_IMAGE / 1024),
            ));
        }
        if self.db.project_image(id)?.is_none() {
            return Err(Error::NotFound(format!("project {id}")));
        }
        let sha256 = format!("{:x}", sha2::Sha256::digest(png));
        if self.attachments.confirm(&sha256)?.is_none() {
            let failed = |error: UploadError| match error {
                UploadError::Failed(error) => error,
                UploadError::TooLarge { .. } => Error::invalid("", "is larger than the app takes"),
                other => Error::Internal(format!("storing a project's image: {other:?}")),
            };
            let mut upload = self.attachments.begin(&sha256)?;
            upload.write(png).map_err(failed)?;
            upload.finish().map_err(failed)?;
        }
        let event_id = self
            .db
            .set_project_image(id, Some(&sha256))?
            .map_err(|e| refused(e, id))?;
        self.announce(event_id);
        self.get(id)
    }

    /// Removes a project's PNG; its avatar shows its emoji or its letter
    /// again. Returns the project.
    pub fn remove_image(&self, id: &str) -> Result<Value, Error> {
        let event_id = self
            .db
            .set_project_image(id, None)?
            .map_err(|e| refused(e, id))?;
        self.announce(event_id);
        self.get(id)
    }

    /// Where a project's PNG is, or `None` when it has none.
    pub fn image_path(&self, id: &str) -> Result<Option<std::path::PathBuf>, Error> {
        let Some(image) = self.db.project_image(id)? else {
            return Err(Error::NotFound(format!("project {id}")));
        };
        Ok(image.map(|sha256| self.attachments.path(&sha256)))
    }

    /// Deletes a project. Its repositories, reviews and sessions stay.
    pub fn delete(&self, id: &str) -> Result<(), Error> {
        let event_id = self.db.delete_project(id)?.map_err(|e| refused(e, id))?;
        self.announce(event_id);
        Ok(())
    }

    /// Puts a repository in a project, taking it out of the one it was in,
    /// or in no project with `None`.
    pub fn set_repo(&self, repo: &str, project: Option<&str>) -> Result<(), Error> {
        let repo = checked_repo(repo, "/repo")?;
        let event_id = self
            .db
            .set_repo_project(&repo, project, Utc::now())?
            .map_err(|e| refused(e, project.unwrap_or_default()))?;
        self.announce(event_id);
        Ok(())
    }

    /// Every workspace, in the person's order.
    pub fn workspaces(&self) -> Result<Vec<Value>, Error> {
        Ok(self.db.workspaces()?.iter().map(|w| w.to_json()).collect())
    }

    fn workspace(&self, id: &str) -> Result<Value, Error> {
        self.db
            .workspaces()?
            .iter()
            .find(|w| w.id == id)
            .map(|w| w.to_json())
            .ok_or_else(|| Error::NotFound(format!("workspace {id}")))
    }

    /// Creates a workspace with a name and, optionally, a colour and an
    /// emoji, after the others. Returns it.
    pub fn create_workspace(
        &self,
        name: &str,
        color: &Option<String>,
        emoji: &Option<String>,
    ) -> Result<Value, Error> {
        let name = checked_name(name)?;
        let color = checked(color, checked_color)?;
        let emoji = checked(emoji, checked_emoji)?;
        let id = crate::id::next_workspace();
        let event_id = self
            .db
            .create_workspace(&id, &name, color.as_deref(), emoji.as_deref(), Utc::now())?
            .map_err(|e| workspace_refused(e, &id))?;
        self.announce(event_id);
        self.workspace(&id)
    }

    /// Changes what `change` gives of a workspace: its name, colour, emoji,
    /// whether it notifies while another is selected, and whether it is the
    /// default. Returns it.
    pub fn update_workspace(&self, id: &str, change: &WorkspaceChange) -> Result<Value, Error> {
        let removable = |field: &Option<Option<String>>,
                         check: fn(&str) -> Result<Option<String>, Error>|
         -> Result<Option<Option<String>>, Error> {
            field
                .as_ref()
                .map(|value| checked(value, check))
                .transpose()
        };
        if let Some(notify) = &change.notify
            && !["all", "none"].contains(&notify.as_str())
        {
            return Err(Error::invalid("/notify", "is not one of all, none"));
        }
        let change = WorkspaceChange {
            name: change.name.as_deref().map(checked_name).transpose()?,
            color: removable(&change.color, checked_color)?,
            emoji: removable(&change.emoji, checked_emoji)?,
            notify: change.notify.clone(),
            default: change.default,
        };
        let event_id = self
            .db
            .update_workspace(id, &change)?
            .map_err(|e| workspace_refused(e, id))?;
        self.announce(event_id);
        self.workspace(id)
    }

    /// Puts the workspaces in this order, which names each of them once.
    pub fn order_workspaces(&self, ids: &[String]) -> Result<(), Error> {
        let event_id = self
            .db
            .order_workspaces(ids)?
            .map_err(|e| workspace_refused(e, ""))?;
        self.announce(event_id);
        Ok(())
    }

    /// Deletes a workspace, moving its projects and repositories to
    /// `move_to`. Nothing else is deleted.
    pub fn delete_workspace(&self, id: &str, move_to: &str) -> Result<(), Error> {
        let event_id = self
            .db
            .delete_workspace(id, move_to)?
            .map_err(|e| workspace_refused(e, if move_to.is_empty() { id } else { move_to }))?;
        self.announce(event_id);
        Ok(())
    }

    /// Moves a project, with its repositories, to a workspace.
    pub fn set_project_workspace(&self, project: &str, workspace: &str) -> Result<(), Error> {
        let event_id = self
            .db
            .set_project_workspace(project, workspace)?
            .map_err(|e| match e {
                WorkspaceRefused::NoProject => workspace_refused(e, project),
                e => workspace_refused(e, workspace),
            })?;
        self.announce(event_id);
        Ok(())
    }

    /// Moves a repository to a workspace, out of its project if the project
    /// is in another one.
    pub fn set_repo_workspace(&self, repo: &str, workspace: &str) -> Result<(), Error> {
        let repo = checked_repo(repo, "/repo")?;
        let event_id = self
            .db
            .set_repo_workspace(&repo, workspace, Utc::now())?
            .map_err(|e| workspace_refused(e, workspace))?;
        self.announce(event_id);
        Ok(())
    }

    fn announce(&self, event_id: i64) {
        self.bus.publish(Notice::new(
            event_id,
            events::PROJECTS_CHANGED,
            &Value::Null,
        ));
    }
}

fn refused(error: NotChanged, id: &str) -> Error {
    match error {
        NotChanged::NameTaken => Error::invalid("/name", "another project has this name"),
        NotChanged::NoProject => Error::NotFound(format!("project {id}")),
        NotChanged::NoWorkspace => Error::NotFound(format!("workspace {id}")),
    }
}

fn workspace_refused(error: WorkspaceRefused, id: &str) -> Error {
    match error {
        WorkspaceRefused::NameTaken => Error::invalid("/name", "another workspace has this name"),
        WorkspaceRefused::NoWorkspace => Error::NotFound(format!("workspace {id}")),
        WorkspaceRefused::NoProject => Error::NotFound(format!("project {id}")),
        WorkspaceRefused::Last => Error::invalid("", "the last workspace cannot be deleted"),
        WorkspaceRefused::MoveToItself => {
            Error::invalid("/move_to", "is the workspace being deleted")
        }
        WorkspaceRefused::NotEveryWorkspace => {
            Error::invalid("/ids", "does not name every workspace once")
        }
    }
}

/// The name trimmed, or why it cannot be one.
fn checked_name(name: &str) -> Result<String, Error> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::invalid("/name", "is empty"));
    }
    if name.chars().count() > MAX_NAME {
        return Err(Error::invalid(
            "/name",
            format!("is longer than {MAX_NAME} characters"),
        ));
    }
    Ok(name.to_string())
}

/// The description trimmed, `None` when it is empty, or why it cannot be one.
fn checked_description(description: &str) -> Result<Option<String>, Error> {
    let description = description.trim();
    if description.chars().count() > MAX_DESCRIPTION {
        return Err(Error::invalid(
            "/description",
            format!("is longer than {MAX_DESCRIPTION} characters"),
        ));
    }
    Ok((!description.is_empty()).then(|| description.to_string()))
}

/// A field checked when it is given, `None` when it is not or is empty.
fn checked(
    value: &Option<String>,
    check: fn(&str) -> Result<Option<String>, Error>,
) -> Result<Option<String>, Error> {
    Ok(match value {
        Some(value) => check(value)?,
        None => None,
    })
}

/// A colour of the palette, `None` for none, or why it is not one.
fn checked_color(color: &str) -> Result<Option<String>, Error> {
    let color = color.trim();
    if color.is_empty() {
        return Ok(None);
    }
    if !COLORS.contains(&color) {
        return Err(Error::invalid(
            "/color",
            format!("is not one of {}", COLORS.join(", ")),
        ));
    }
    Ok(Some(color.to_string()))
}

/// The emoji or letters trimmed, `None` when empty, or why they cannot be one.
/// The icon trimmed, `None` when empty, or why it cannot be one: up to three
/// letters or digits, or one emoji, which holds none.
fn checked_emoji(emoji: &str) -> Result<Option<String>, Error> {
    let emoji = emoji.trim();
    let letters = emoji.chars().filter(|c| c.is_alphanumeric()).count();
    let refused = if letters == emoji.chars().count() {
        letters > MAX_LETTERS
    } else {
        letters > 0 || emoji.chars().count() > MAX_EMOJI
    };
    if refused {
        return Err(Error::invalid(
            "/emoji",
            format!("give one emoji, or up to {MAX_LETTERS} letters or digits"),
        ));
    }
    Ok((!emoji.is_empty()).then(|| emoji.to_string()))
}

/// The repository trimmed, or why it cannot be one.
fn checked_repo(repo: &str, path: &str) -> Result<String, Error> {
    let repo = repo.trim();
    if repo.is_empty() {
        return Err(Error::invalid(path, "is empty"));
    }
    if repo.chars().count() > MAX_REPO {
        return Err(Error::invalid(
            path,
            format!("is longer than {MAX_REPO} characters"),
        ));
    }
    Ok(repo.to_string())
}
