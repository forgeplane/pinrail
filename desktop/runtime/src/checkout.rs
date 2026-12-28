//! The git checkout a folder is in: its top, the project its remote names,
//! and the branch. The CLI fills an origin from it, and the core a session
//! that Pinrail starts. [`folder_state`] reads the files of the checkout
//! without running git, for the folders the Start an agent dialog offers.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// What a folder's checkout says of where work happens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Checkout {
    /// The top of the checkout.
    pub top: String,
    /// The project its remote names, such as `acme/api`, or without a
    /// remote, the last folder of the top, or of the main checkout's for a
    /// worktree.
    pub repo: Option<String>,
    /// The branch, even before its first commit; none on a detached HEAD.
    pub reference: Option<String>,
}

/// The checkout `folder` is in, or `None` outside one, or without git.
pub fn of(folder: &Path) -> Option<Checkout> {
    let git = |args: &[&str]| git(folder, args);
    let top = git(&["rev-parse", "--show-toplevel"])?;
    let repo = repo_at(folder, &top);
    let reference = git(&["symbolic-ref", "--short", "HEAD"]);
    Some(Checkout {
        top,
        repo,
        reference,
    })
}

/// The project the remote of the checkout at `top`, which holds `folder`,
/// names. Without a remote, the last folder of the top, or of the main
/// checkout's for a worktree, so that one repository has one name.
fn repo_at(folder: &Path, top: &str) -> Option<String> {
    let git = |args: &[&str]| git(folder, args);
    let remote = git(&["remote", "get-url", "origin"]).or_else(|| {
        let first = git(&["remote"])?.lines().next()?.to_string();
        git(&["remote", "get-url", &first])
    });
    remote
        .as_deref()
        .and_then(project_of)
        .or_else(|| {
            let main = main_checkout(Path::new(top));
            let top = main.as_deref().map_or(top.into(), Path::to_string_lossy);
            top.rsplit(['/', '\\']).next().map(str::to_string)
        })
        .filter(|r| !r.is_empty())
}

/// The project of the checkout that `checkout` is nested in, when that is
/// another project, as for a clone in a `vendor` folder. `None` for a
/// submodule and for a worktree of the outer checkout, whose Git folders
/// are inside the outer one's. A checkout at `home`, the home folder, such
/// as one of dotfiles, does not count: every project would be nested in it.
///
/// Git runs only when there is an outer checkout.
pub fn outer_repo(checkout: &Checkout, home: Option<&Path>) -> Option<String> {
    let top = Path::new(&checkout.top);
    let outer = top
        .ancestors()
        .skip(1)
        .find(|dir| dir.join(".git").exists())?;
    let real = |path: &Path| std::fs::canonicalize(path).ok();
    if home.is_some_and(|home| real(home) == real(outer)) {
        return None;
    }
    if real(&git_dir(top)?)?.starts_with(real(&git_dir(outer)?)?) {
        return None;
    }
    repo_at(outer, &outer.to_string_lossy()).filter(|repo| checkout.repo.as_ref() != Some(repo))
}

/// The Git configuration of the repository holding `folder`, which names its
/// remotes: one file for a checkout and all its worktrees.
pub fn config_file(folder: &Path) -> Option<PathBuf> {
    Some(common_dir(&git_dir(folder)?).join("config"))
}

/// The Git folder a worktree's one shares with the main checkout, or
/// `git_dir` itself.
fn common_dir(git_dir: &Path) -> PathBuf {
    match std::fs::read_to_string(git_dir.join("commondir")) {
        Ok(common) => git_dir.join(common.trim()),
        Err(_) => git_dir.to_path_buf(),
    }
}

/// The top of the main checkout of the worktree at `top`, or `None` for a
/// checkout that is no worktree, and for a worktree of a bare repository.
fn main_checkout(top: &Path) -> Option<PathBuf> {
    let own = git_dir(top)?;
    if !own.join("commondir").is_file() {
        return None;
    }
    let common = std::fs::canonicalize(common_dir(&own)).ok()?;
    (common.file_name()? == ".git").then(|| common.parent().map(Path::to_path_buf))?
}

fn git(folder: &Path, args: &[&str]) -> Option<String> {
    let mut command = Command::new("git");
    // the app reads checkouts, and has no console for git to show
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(
        &mut command,
        windows_sys::Win32::System::Threading::CREATE_NO_WINDOW,
    );
    let out = command
        .arg("-C")
        .arg(folder)
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (out.status.success() && !text.is_empty()).then_some(text)
}

/// What the Start an agent dialog shows of a folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderState {
    /// Whether the folder exists.
    pub exists: bool,
    /// Whether it is in a Git repository or worktree.
    pub in_checkout: bool,
    /// The branch checked out there; `None` outside a repository and on a
    /// detached `HEAD`.
    pub branch: Option<String>,
}

/// The state of `folder`, read from its files.
pub fn folder_state(folder: &Path) -> FolderState {
    if !folder.is_dir() {
        return FolderState {
            exists: false,
            in_checkout: false,
            branch: None,
        };
    }
    let git_dir = git_dir(folder);
    FolderState {
        exists: true,
        in_checkout: git_dir.is_some(),
        branch: git_dir.as_deref().and_then(head_branch),
    }
}

/// The branch checked out in the Git repository or worktree that holds
/// `folder`, read from its `HEAD`; `None` outside a repository and on a
/// detached `HEAD`.
pub fn branch(folder: &Path) -> Option<String> {
    head_branch(&git_dir(folder)?)
}

/// Whether `folder` is in a Git repository or worktree.
pub fn in_checkout(folder: &Path) -> bool {
    git_dir(folder).is_some()
}

fn head_branch(git_dir: &Path) -> Option<String> {
    let head = std::fs::read_to_string(git_dir.join("HEAD")).ok()?;
    head.trim()
        .strip_prefix("ref: refs/heads/")
        .map(str::to_string)
}

/// The Git folder of the repository holding `folder`: `.git` itself, or
/// the folder a worktree's `.git` file points to.
fn git_dir(folder: &Path) -> Option<PathBuf> {
    folder.ancestors().find_map(|dir| {
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            return Some(dot_git);
        }
        let pointer = std::fs::read_to_string(&dot_git).ok()?;
        let target = pointer.trim().strip_prefix("gitdir:")?.trim();
        Some(dir.join(target))
    })
}

/// The project a remote names: its path on the host, without `.git`.
/// `git@github.com:acme/api.git` and `https://github.com/acme/api` are
/// `acme/api`; a subgroup stays in (`group/sub/api`); a local path gives its
/// last folder.
pub fn project_of(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches(['/', '\\']);
    let url = url.strip_suffix(".git").unwrap_or(url);
    let path = if let Some((_, rest)) = url.split_once("://") {
        // scheme://[user@]host[:port]/path
        rest.split_once('/').map(|(_, path)| path)?
    } else if url.starts_with('/')
        || url.starts_with('.')
        || url.starts_with('~')
        || windows_path(url)
    {
        url.rsplit(['/', '\\']).next()?
    } else if let Some((_, path)) = url.split_once(':') {
        // [user@]host:path
        path
    } else {
        url
    };
    let path = path.trim_matches('/');
    (!path.is_empty()).then(|| path.to_string())
}

/// Whether `url` is a Windows path, `C:\…`, `C:/…` or `\\server\…`,
/// which git takes for a local remote, not for `host:path`.
fn windows_path(url: &str) -> bool {
    let bytes = url.as_bytes();
    url.starts_with("\\\\")
        || bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'\\' | b'/')
}

#[cfg(test)]
mod tests {

    #[test]
    fn a_windows_folder_ending_in_a_separator_names_its_project() {
        assert_eq!(project_of(r"C:\code\api\").as_deref(), Some("api"));
        assert_eq!(project_of(r"C:\code\api").as_deref(), Some("api"));
    }
    use super::project_of;

    #[test]
    fn a_remote_names_its_project_by_its_path() {
        for (url, project) in [
            ("git@github.com:acme/api.git", "acme/api"),
            ("https://github.com/acme/api.git", "acme/api"),
            ("https://github.com/acme/api", "acme/api"),
            ("https://github.com/acme/api/", "acme/api"),
            (
                "ssh://git@gitlab.example.com:2222/group/sub/api.git",
                "group/sub/api",
            ),
            ("https://token@gitlab.com/group/api.git", "group/api"),
            ("/srv/git/api.git", "api"),
            ("../api", "api"),
            (r"C:\srv\git\api.git", "api"),
            ("C:/srv/git/api.git", "api"),
            (r"\\server\git\api.git", "api"),
        ] {
            assert_eq!(project_of(url).as_deref(), Some(project), "{url}");
        }
        assert_eq!(project_of("https://github.com"), None);
    }
}

#[cfg(test)]
mod folder_tests {
    use std::path::Path;

    use super::{FolderState, branch, folder_state, in_checkout};

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn the_branch_is_read_from_the_repository_s_head() {
        let dir = tempfile::tempdir().unwrap();
        write(&dir.path().join(".git/HEAD"), "ref: refs/heads/fix-login\n");
        assert_eq!(branch(dir.path()).as_deref(), Some("fix-login"));
        // and from a folder inside it
        let inner = dir.path().join("src/app");
        std::fs::create_dir_all(&inner).unwrap();
        assert_eq!(branch(&inner).as_deref(), Some("fix-login"));
    }

    #[test]
    fn a_worktree_s_branch_is_read_from_the_folder_its_git_file_names() {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("app");
        write(
            &main.join(".git/worktrees/feature/HEAD"),
            "ref: refs/heads/feature\n",
        );
        let worktree = dir.path().join("app-feature");
        write(
            &worktree.join(".git"),
            &format!(
                "gitdir: {}\n",
                main.join(".git/worktrees/feature").display()
            ),
        );
        assert_eq!(branch(&worktree).as_deref(), Some("feature"));
    }

    #[test]
    fn a_detached_head_or_a_plain_folder_has_no_branch() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(branch(dir.path()), None);
        write(&dir.path().join(".git/HEAD"), "1f2e3d4c5b6a\n");
        assert_eq!(branch(dir.path()), None);
    }

    #[test]
    fn a_folder_s_state_says_whether_it_exists_is_in_a_checkout_and_its_branch() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("app");
        write(&repo.join(".git/HEAD"), "ref: refs/heads/main\n");
        assert_eq!(
            folder_state(&repo),
            FolderState {
                exists: true,
                in_checkout: true,
                branch: Some("main".into()),
            }
        );
        let plain = dir.path().join("notes");
        std::fs::create_dir_all(&plain).unwrap();
        assert!(!in_checkout(&plain));
        assert_eq!(
            folder_state(&plain),
            FolderState {
                exists: true,
                in_checkout: false,
                branch: None,
            }
        );
        assert_eq!(
            folder_state(&dir.path().join("gone")),
            FolderState {
                exists: false,
                in_checkout: false,
                branch: None,
            }
        );
    }
}

#[cfg(test)]
mod outer_tests {
    use std::path::{Path, PathBuf};
    use std::process::Command;

    use super::{of, outer_repo};

    fn git(folder: &Path, args: &[&str]) {
        let out = Command::new("git")
            .arg("-C")
            .arg(folder)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args(["-c", "commit.gpgsign=false"])
            .args(["-c", "protocol.file.allow=always"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    /// A checkout of `repo`, with a commit, at `folder`.
    fn checkout(folder: PathBuf, repo: &str) -> PathBuf {
        std::fs::create_dir_all(&folder).unwrap();
        git(&folder, &["init", "-q"]);
        let url = format!("git@github.com:{repo}.git");
        git(&folder, &["remote", "add", "origin", &url]);
        git(&folder, &["commit", "-q", "--allow-empty", "-m", "first"]);
        folder
    }

    fn outer(folder: &Path, home: Option<&Path>) -> Option<String> {
        outer_repo(&of(folder).unwrap(), home)
    }

    #[test]
    fn a_clone_in_another_checkout_names_the_outer_repository() {
        let dir = tempfile::tempdir().unwrap();
        let app = checkout(dir.path().join("app"), "acme/app");
        let clone = checkout(app.join("vendor/lib"), "other/lib");
        let inner = clone.join("src");
        std::fs::create_dir_all(&inner).unwrap();
        assert_eq!(outer(&inner, None).as_deref(), Some("acme/app"));
        // the outer checkout itself, and one beside it, are in no other
        assert_eq!(outer(&app, None), None);
        let beside = checkout(dir.path().join("api"), "acme/api");
        assert_eq!(outer(&beside, None), None);
    }

    #[test]
    fn a_worktree_in_its_own_checkout_is_not_nested() {
        let dir = tempfile::tempdir().unwrap();
        let app = checkout(dir.path().join("app"), "acme/app");
        git(&app, &["worktree", "add", "-q", ".claude/worktrees/x"]);
        let worktree = app.join(".claude/worktrees/x");
        assert_eq!(of(&worktree).unwrap().repo.as_deref(), Some("acme/app"));
        assert_eq!(outer(&worktree, None), None);
        // nor is a worktree in another worktree
        git(&worktree, &["worktree", "add", "-q", "inner"]);
        assert_eq!(outer(&worktree.join("inner"), None), None);
        // a clone in the worktree is
        let clone = checkout(worktree.join("vendor/lib"), "other/lib");
        assert_eq!(outer(&clone, None).as_deref(), Some("acme/app"));
    }

    #[test]
    fn a_worktree_without_a_remote_has_the_main_checkout_s_name() {
        let dir = tempfile::tempdir().unwrap();
        let app = checkout(dir.path().join("app"), "acme/app");
        git(&app, &["worktree", "add", "-q", "../motors"]);
        let motors = dir.path().join("motors");
        assert_eq!(of(&motors).unwrap().repo.as_deref(), Some("acme/app"));
        git(&app, &["remote", "remove", "origin"]);
        assert_eq!(of(&motors).unwrap().repo.as_deref(), Some("app"));
        assert_eq!(of(&app).unwrap().repo.as_deref(), Some("app"));
    }

    #[test]
    fn a_submodule_is_not_nested() {
        let dir = tempfile::tempdir().unwrap();
        let app = checkout(dir.path().join("app"), "acme/app");
        let lib = checkout(dir.path().join("lib"), "other/lib");
        let url = lib.to_string_lossy().into_owned();
        git(&app, &["submodule", "--quiet", "add", &url, "lib"]);
        assert_eq!(of(&app.join("lib")).unwrap().repo.as_deref(), Some("lib"));
        assert_eq!(outer(&app.join("lib"), None), None);
    }

    #[test]
    fn a_checkout_at_the_home_folder_holds_no_other() {
        let dir = tempfile::tempdir().unwrap();
        let home = checkout(dir.path().join("home"), "me/dotfiles");
        let app = checkout(home.join("code/app"), "acme/app");
        assert_eq!(outer(&app, Some(&home)), None);
        let clone = checkout(app.join("vendor/lib"), "other/lib");
        assert_eq!(outer(&clone, Some(&home)).as_deref(), Some("acme/app"));
    }
}
