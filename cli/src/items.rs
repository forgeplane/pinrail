//! `pinrail items`: work items, as an agent records, takes and closes them.
//! Each subcommand prints Markdown for an agent, or the app's JSON with
//! --json.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use clap::{Args, Subcommand};
use serde_json::{Value, json};

use crate::api::{ApiError, Client, segment};
use crate::{Output, agent, attachments, origin};

#[derive(Args, Debug)]
pub struct ItemsArgs {
    #[command(subcommand)]
    command: ItemsCommand,
}

#[derive(Subcommand, Debug)]
enum ItemsCommand {
    /// Add a work item, or a whole breakdown of them with --file
    ///
    /// An item belongs to the repository of the git checkout, or to the one
    /// --repo names. It prints the item's key, such as PIN-42, which every
    /// other command takes, as does the number alone inside the checkout.
    ///
    ///     pinrail items add "Load themes in the core" \
    ///       --body "Read the theme files when the app starts." \
    ///       --parent PIN-40 --depends-on PIN-41
    ///
    /// A breakdown is a JSON file of items, each with a ref of its own that
    /// the others name it by, as a parent or in depends_on, before it has a
    /// key. An item's fields are ref, title, body, parent, depends_on and
    /// link, and a file with any other field is refused. Pinrail adds the
    /// items all or none:
    ///
    ///     {"items": [
    ///       {"ref": "themes", "title": "Custom themes"},
    ///       {"ref": "format", "parent": "themes", "title": "Theme file format"},
    ///       {"ref": "load", "parent": "themes", "title": "Load themes",
    ///        "depends_on": ["format", "PIN-38"]}
    ///     ]}
    #[command(verbatim_doc_comment, alias = "create")]
    Add(AddArgs),
    /// List the work items that are open, in progress or on hold
    List(ListArgs),
    /// Find work items by what they are about, open and closed, best match
    /// first
    ///
    /// Matches the words in each item's title, description and comments,
    /// in any of their forms, and ranks the items by how well they match.
    /// Any word may match; words in double quotes must match as a phrase.
    /// A number or a key, such as 42 or PIN-42, finds that item first.
    ///
    /// Give several phrasings of the same question to find more: the items
    /// that several of them find come first.
    ///
    ///     pinrail items search "slow session" "thread takes long to open"
    #[command(verbatim_doc_comment)]
    Search(SearchArgs),
    /// Print the next work item that is ready, and claim it with --claim
    ///
    /// Ready means open, not on hold nor under an item on hold, waiting for
    /// no item it depends on, and with no open sub-item. The next is a
    /// sub-item of an item the session holds, if any, then the first ready
    /// item of the person's queue, then the item that unblocks the most
    /// others, then the oldest. --claim takes it for this session: it is
    /// in progress, and
    /// the reviews and questions the session sends belong to it.
    #[command(verbatim_doc_comment)]
    Next(NextArgs),
    /// Print work items: each one's description, what it depends on and
    /// blocks, its sub-items, reviews, comments and sessions
    ///
    /// Its files, and those of its comments, are saved under their own names
    /// in a folder in the system's temporary folder, and listed with their
    /// paths, so you can open them there. With --brief, only the key, the
    /// title, the status, the parent and the description are printed.
    Show(ShowArgs),
    /// Change a work item: its title, description, status, claim, parent,
    /// dependencies, link, repository or files
    Edit(EditArgs),
    /// Claim a work item for this session, as edit --claim does
    Claim(ClaimArgs),
    /// Cancel a work item, with a comment that says why
    Cancel(CancelArgs),
    /// Comment on a work item
    Comment(CommentArgs),
    /// Mark a work item done, with a comment that says what was done
    ///
    /// An agent can mark an item done only when no review or question of it
    /// waits on the person and its sub-items are done or cancelled; the
    /// command says what is still open otherwise, and exits with 2. It
    /// prints the items that are ready now.
    #[command(verbatim_doc_comment)]
    Done(DoneArgs),
}

/// Where the command works, and who runs it.
#[derive(Args, Debug)]
struct Common {
    /// The repository, outside its git checkout [default: the checkout's]
    #[arg(long)]
    repo: Option<String>,
    /// Who is working [default: the agent the command runs under]
    #[arg(long, env = "PINRAIL_REQUESTED_BY")]
    requested_by: Option<String>,
}

#[derive(Args, Debug)]
struct AddArgs {
    /// The item's title, one line
    #[arg(required_unless_present = "file", conflicts_with = "file")]
    title: Option<String>,
    /// The description, in Markdown: the goal, the context and what done means
    #[arg(long, conflicts_with_all = ["body_file", "file"])]
    body: Option<String>,
    /// Read the description from a file, or from stdin with -
    #[arg(long, value_name = "FILE", conflicts_with = "file")]
    body_file: Option<PathBuf>,
    /// The item it is part of
    #[arg(long, value_name = "ITEM")]
    parent: Option<String>,
    /// Items that must be done first; several, or separated by commas
    #[arg(
        long,
        value_name = "ITEM",
        value_delimiter = ',',
        conflicts_with = "file"
    )]
    depends_on: Vec<String>,
    /// A link, such as the issue elsewhere
    #[arg(long, value_name = "URL", conflicts_with = "file")]
    link: Option<String>,
    /// A file the description shows as attachment:NAME
    #[arg(
        long = "attach",
        value_name = "PATH[=NAME]",
        value_parser = attachments::parse_flag,
        conflicts_with = "file"
    )]
    attachments: Vec<(String, PathBuf)>,
    /// A breakdown: a JSON file of items, or - for stdin
    #[arg(long, value_name = "FILE")]
    file: Option<PathBuf>,
    #[command(flatten)]
    common: Common,
}

#[derive(Args, Debug)]
struct ListArgs {
    /// Only the items that are ready
    #[arg(long)]
    ready: bool,
    /// Only the items that wait for an item they depend on
    #[arg(long)]
    blocked: bool,
    /// Only these: open, in_progress, on_hold, done, cancelled, ready or
    /// blocked, separated by commas
    #[arg(long)]
    status: Option<String>,
    /// Only the sub-items of this item
    #[arg(long, value_name = "ITEM")]
    parent: Option<String>,
    /// Words that must all be in the title or the description; a number
    /// such as 42, #42 or PIN-42 also matches the item with that number
    #[arg(long, value_name = "WORDS")]
    search: Option<String>,
    /// Only the person's queue, in its order: the items next offers first
    #[arg(long)]
    queued: bool,
    /// Every item with its sub-items at every depth, indented, or only the
    /// sub-items of --parent, keeping the items above each one the other
    /// filters keep
    #[arg(long, conflicts_with = "queued")]
    tree: bool,
    #[command(flatten)]
    common: Common,
}

#[derive(Args, Debug)]
struct SearchArgs {
    /// What to look for, in one or more phrasings
    #[arg(required = true, num_args = 1.., value_name = "WORDS")]
    phrasings: Vec<String>,
    /// Only these: open, in_progress, on_hold, done, cancelled, ready or
    /// blocked, separated by commas [default: every status]
    #[arg(long)]
    status: Option<String>,
    /// The most items to print, from 1 to 100
    #[arg(long, default_value_t = 10, value_parser = clap::value_parser!(u8).range(1..=100))]
    limit: u8,
    #[command(flatten)]
    common: Common,
}

#[derive(Args, Debug)]
struct NextArgs {
    /// Claim it for this session
    #[arg(long)]
    claim: bool,
    #[command(flatten)]
    common: Common,
}

#[derive(Args, Debug)]
struct ShowArgs {
    /// The items: each a key, such as PIN-42, or a number in the checkout
    #[arg(required = true, num_args = 1.., value_name = "ITEM")]
    items: Vec<String>,
    /// Only the key, the title, the status, the parent and the description
    #[arg(long)]
    brief: bool,
    #[command(flatten)]
    common: Common,
}

#[derive(Args, Debug)]
struct EditArgs {
    /// The item: its key, such as PIN-42, or its number in the checkout
    item: String,
    #[arg(long)]
    title: Option<String>,
    /// The description, in Markdown, which replaces the one it has
    #[arg(long, conflicts_with = "body_file")]
    body: Option<String>,
    /// Read the description from a file, or from stdin with -
    #[arg(long, value_name = "FILE")]
    body_file: Option<PathBuf>,
    /// open, in_progress, done or cancelled; an agent cancels with
    /// --comment. Only the person puts an item on hold (on_hold) or takes
    /// it off
    #[arg(long)]
    status: Option<String>,
    /// Claim it for this session
    #[arg(long, conflicts_with = "release")]
    claim: bool,
    /// With --claim, take it from the session that holds it
    #[arg(long, requires = "claim")]
    take: bool,
    /// Give up this session's claim: the item is open again
    #[arg(long)]
    release: bool,
    /// Put it under this item
    #[arg(long, value_name = "ITEM", conflicts_with = "no_parent")]
    parent: Option<String>,
    /// Take it out from under its parent
    #[arg(long)]
    no_parent: bool,
    /// Items it must wait for; several, or separated by commas
    #[arg(long, value_name = "ITEM", value_delimiter = ',')]
    depends_on: Vec<String>,
    /// Items it no longer waits for
    #[arg(long, value_name = "ITEM", value_delimiter = ',')]
    no_depends_on: Vec<String>,
    #[arg(long, value_name = "URL", conflicts_with = "no_link")]
    link: Option<String>,
    /// Remove its link
    #[arg(long)]
    no_link: bool,
    /// Move it to another repository, where it takes the next number; its
    /// old key still finds it
    #[arg(long, value_name = "REPO")]
    move_to: Option<String>,
    /// A file the description shows as attachment:NAME
    #[arg(long = "attach", value_name = "PATH[=NAME]", value_parser = attachments::parse_flag)]
    attachments: Vec<(String, PathBuf)>,
    /// Remove a file from the description, by name
    #[arg(long, value_name = "NAME")]
    detach: Vec<String>,
    /// A comment that goes with the change
    #[arg(long)]
    comment: Option<String>,
    #[command(flatten)]
    common: Common,
}

#[derive(Args, Debug)]
struct ClaimArgs {
    /// The item: its key, such as PIN-42, or its number in the checkout
    item: String,
    /// Take it from the session that holds it
    #[arg(long)]
    take: bool,
    #[command(flatten)]
    common: Common,
}

#[derive(Args, Debug)]
struct CancelArgs {
    /// The item: its key, such as PIN-42, or its number in the checkout
    item: String,
    /// Why it is cancelled, such as a duplicate of another item
    #[arg(long)]
    comment: String,
    #[command(flatten)]
    common: Common,
}

#[derive(Args, Debug)]
struct CommentArgs {
    /// The item: its key, such as PIN-42, or its number in the checkout
    item: String,
    /// The comment, in Markdown
    #[arg(required_unless_present = "file", conflicts_with = "file")]
    text: Option<String>,
    /// Read the comment from a file, or from stdin with -
    #[arg(long, value_name = "FILE")]
    file: Option<PathBuf>,
    /// A file the comment shows as attachment:NAME
    #[arg(long = "attach", value_name = "PATH[=NAME]", value_parser = attachments::parse_flag)]
    attachments: Vec<(String, PathBuf)>,
    /// Replace the text of one of your comments, named by the id that
    /// `pinrail items show` prints
    #[arg(long, value_name = "COMMENT", conflicts_with = "attachments")]
    edit: Option<String>,
    #[command(flatten)]
    common: Common,
}

#[derive(Args, Debug)]
struct DoneArgs {
    /// The item: its key, such as PIN-42, or its number in the checkout
    item: String,
    /// What was done and where, for whoever continues from it
    #[arg(long)]
    comment: Option<String>,
    #[command(flatten)]
    common: Common,
}

/// The context of a command: the repository it works in, and who runs it.
struct Scope {
    repo: Option<String>,
    /// The checkout the repository was read from, unless `--repo` names it.
    found: Option<pinrail_runtime::checkout::Checkout>,
    by: String,
    session: Option<String>,
}

impl Scope {
    fn of(common: &Common) -> Self {
        let found = match &common.repo {
            Some(_) => None,
            None => origin::from_git(),
        };
        Scope {
            repo: common.repo.clone().or_else(|| found.as_ref()?.repo.clone()),
            found,
            by: common
                .requested_by
                .clone()
                .or_else(agent::detect)
                .unwrap_or_else(|| "pinrail-cli".to_string()),
            session: agent::session(),
        }
    }

    /// The repository, which adding an item and taking the next one need.
    fn repo(&self) -> Result<&str> {
        self.repo.as_deref().ok_or_else(|| {
            anyhow::anyhow!(
                "this is not a git checkout: name the repository with --repo, such as --repo forgeplane/pinrail"
            )
        })
    }

    /// The body with who asks, and in which session.
    fn sign(&self, mut body: Value) -> Value {
        body["by"] = json!(self.by);
        if let Some(session) = &self.session {
            body["session"] = json!(session);
        }
        body
    }

    /// The item's path, with the repository for a number alone.
    fn path(&self, item: &str, rest: &str) -> String {
        let query = match &self.repo {
            Some(repo) => format!("?repo={}", segment(repo)),
            None => String::new(),
        };
        format!("/api/v1/items/{}{rest}{query}", segment(item.trim()))
    }
}

pub fn run(client: &Client, args: ItemsArgs, output: Output) -> Result<u8> {
    match args.command {
        ItemsCommand::Add(args) => add(client, args, output),
        ItemsCommand::List(args) => list(client, args, output),
        ItemsCommand::Search(args) => search(client, args, output),
        ItemsCommand::Next(args) => next(client, args, output),
        ItemsCommand::Show(args) => {
            let cx = Scope::of(&args.common);
            let mut items = Vec::new();
            let mut pages = Vec::new();
            for key in &args.items {
                let mut item = client.get(&cx.path(key, ""), &[])?;
                if !args.brief {
                    save_files(client, &mut item);
                }
                pages.push(show(client, &item, args.brief));
                items.push(item);
            }
            let markdown = pages.join("\n---\n\n");
            // one item as an object, several as a list
            let data = if items.len() == 1 {
                items.remove(0)
            } else {
                Value::Array(items)
            };
            output.data(&data, |_| markdown);
            Ok(0)
        }
        ItemsCommand::Edit(args) => edit(client, args, output),
        ItemsCommand::Claim(args) => claim(client, args, output),
        ItemsCommand::Cancel(args) => cancel(client, args, output),
        ItemsCommand::Comment(args) => comment(client, args, output),
        ItemsCommand::Done(args) => done(client, args, output),
    }
}

/// Text from a file, or from stdin for -.
fn read_text(path: &Path) -> Result<String> {
    if path == Path::new("-") {
        return std::io::read_to_string(std::io::stdin()).context("reading stdin");
    }
    std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))
}

/// The files given with --attach, uploaded unless the app has them, as the
/// `attachments` a request declares them by.
fn send_files(client: &Client, flags: &[(String, PathBuf)]) -> Result<Option<Value>> {
    let files = attachments::read(&attachments::collect(None, Path::new(""), flags)?)?;
    if files.is_empty() {
        return Ok(None);
    }
    attachments::upload(client, &files)?;
    Ok(Some(attachments::declare(&files)))
}

fn add(client: &Client, args: AddArgs, output: Output) -> Result<u8> {
    let cx = Scope::of(&args.common);
    let repo = cx.repo()?.to_string();
    // from a clone nested in the checkout the session works in, the app
    // adds the item to the session's repository, unless --repo names one
    let inside = cx.found.as_ref().and_then(origin::inside);
    if let Some(file) = &args.file {
        let text = read_text(file)?;
        let plan: Value = serde_json::from_str(&text)
            .with_context(|| format!("{} is not JSON", file.display()))?;
        let mut body =
            json!({"repo": repo, "items": plan.get("items").cloned().unwrap_or(plan.clone())});
        // --parent, or the file's own, puts every top item under one
        let parent = args.parent.clone().or_else(|| {
            plan.get("parent")
                .and_then(Value::as_str)
                .map(str::to_string)
        });
        if let Some(parent) = parent {
            body["parent"] = json!(parent);
        }
        if let Some(inside) = &inside {
            body["inside"] = json!(inside);
        }
        let added = client.post("/api/v1/items", Some(&cx.sign(body)))?;
        output.data(&added, |v| {
            breakdown_md(v, v["items"][0]["item"]["repo"].as_str().unwrap_or(&repo))
        });
        return Ok(0);
    }
    let description = match (&args.body, &args.body_file) {
        (Some(text), _) => text.clone(),
        (None, Some(file)) => read_text(file)?,
        (None, None) => String::new(),
    };
    let mut body = json!({
        "repo": repo,
        "title": args.title.unwrap_or_default(),
        "body": description,
        "depends_on": args.depends_on,
    });
    if let Some(parent) = &args.parent {
        body["parent"] = json!(parent);
    }
    if let Some(link) = &args.link {
        body["link"] = json!(link);
    }
    if let Some(inside) = &inside {
        body["inside"] = json!(inside);
    }
    if let Some(files) = send_files(client, &args.attachments)? {
        body["attachments"] = files;
    }
    let item = client.post("/api/v1/items", Some(&cx.sign(body)))?;
    output.data(&item, |v| {
        format!(
            "Added {} {}.\n",
            v["key"].as_str().unwrap_or_default(),
            v["title"].as_str().unwrap_or_default()
        )
    });
    if output.markdown
        && let Some(text) = similar(
            client,
            item["repo"].as_str().unwrap_or(&repo),
            &item,
            &description,
        )
    {
        print!("{}", crate::out::terminal_safe(&text));
    }
    Ok(0)
}

/// The three items most like a new one, by its title and by its title with
/// its description, for the agent to check that none already covers it.
/// None when there is none, or the search fails: the item is added anyway.
fn similar(client: &Client, repo: &str, item: &Value, description: &str) -> Option<String> {
    let title = s(&item["title"]);
    let mut query: Vec<(&str, String)> = vec![("q", title.to_string())];
    if !description.trim().is_empty() {
        query.push(("q", format!("{title} {description}")));
    }
    query.push(("repo", repo.to_string()));
    query.push(("limit", "4".into()));
    let found = client.get("/api/v1/items/search", &query).ok()?;
    let others: Vec<Value> = found["items"]
        .as_array()?
        .iter()
        .filter(|f| f["key"] != item["key"])
        .take(3)
        .cloned()
        .collect();
    if others.is_empty() {
        return None;
    }
    Some(format!(
        "\nSimilar work items, in case one already covers it:\n{}",
        list_md(&Value::Array(others), false)
    ))
}

fn search(client: &Client, args: SearchArgs, output: Output) -> Result<u8> {
    let cx = Scope::of(&args.common);
    let mut query: Vec<(&str, String)> = args.phrasings.iter().map(|p| ("q", p.clone())).collect();
    if let Some(status) = &args.status {
        query.push(("status", status.clone()));
    }
    if let Some(repo) = &cx.repo {
        query.push(("repo", repo.clone()));
    }
    query.push(("limit", args.limit.to_string()));
    let found = client.get("/api/v1/items/search", &query)?;
    let everywhere = cx.repo.is_none();
    output.data(&found, |v| search_md(&v["items"], everywhere));
    Ok(0)
}

fn list(client: &Client, args: ListArgs, output: Output) -> Result<u8> {
    let cx = Scope::of(&args.common);
    if args.tree {
        return tree(client, &args, &cx, output);
    }
    let mut states: Vec<String> = args
        .status
        .as_deref()
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if args.ready {
        states.push("ready".into());
    }
    if args.blocked {
        states.push("blocked".into());
    }
    let mut query: Vec<(&str, String)> = Vec::new();
    if !states.is_empty() {
        query.push(("status", states.join(",")));
    }
    if let Some(repo) = &cx.repo {
        query.push(("repo", repo.clone()));
    }
    if let Some(parent) = &args.parent {
        query.push(("parent", parent.clone()));
    }
    if let Some(words) = &args.search {
        query.push(("q", words.clone()));
    }
    if args.queued {
        query.push(("queued", "true".into()));
    }
    let listed = client.get("/api/v1/items", &query)?;
    let everywhere = cx.repo.is_none();
    output.data(&listed, |v| list_md(&v["items"], everywhere));
    Ok(0)
}

/// `list --tree`: every item with its sub-items at every depth, or with
/// `--parent`, that item and its sub-items, read in one request of every
/// item without their bodies, and with `--search`, a second request for
/// the items the words match. With no filter it keeps the items not
/// closed; with filters, those they match; and in both cases every item
/// above one it keeps. Without `--parent`, an item whose parent is not
/// listed, such as one in another repository, is shown at the top.
fn tree(client: &Client, args: &ListArgs, cx: &Scope, output: Output) -> Result<u8> {
    let root = match args.parent.as_deref() {
        Some(key) => Some(client.get(&cx.path(key, ""), &[])?),
        None => None,
    };
    let mut query: Vec<(&str, String)> = vec![
        ("status", "open,in_progress,on_hold,done,cancelled".into()),
        ("fields", "summary".into()),
    ];
    let repo = cx
        .repo
        .clone()
        .or_else(|| root.as_ref()?["repo"].as_str().map(str::to_string));
    if let Some(repo) = &repo {
        query.push(("repo", repo.clone()));
    }
    let listed = client.get("/api/v1/items", &query)?;
    let all = listed["items"].as_array().cloned().unwrap_or_default();
    // the core matches the words, in titles and descriptions the tree does
    // not read; the tree keeps what it matched and the items above it
    let matched: Option<std::collections::HashSet<String>> = match &args.search {
        Some(words) => {
            query.push(("q", words.clone()));
            let found = client.get("/api/v1/items", &query)?;
            Some(
                found["items"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|item| s(&item["key"]).to_string())
                    .collect(),
            )
        }
        None => None,
    };
    let mut states: Vec<String> = args
        .status
        .as_deref()
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if args.ready {
        states.push("ready".into());
    }
    if args.blocked {
        states.push("blocked".into());
    }
    let keeps = |item: &Value| -> bool {
        if let Some(matched) = &matched
            && !matched.contains(s(&item["key"]))
        {
            return false;
        }
        let status = item["status"].as_str().unwrap_or_default();
        if states.is_empty() {
            return status != "done" && status != "cancelled";
        }
        states.iter().any(|s| match s.as_str() {
            "ready" => item["ready"] == true,
            "blocked" => {
                item["blocked"] == true
                    || item["blocked_by"].as_array().is_some_and(|b| !b.is_empty())
            }
            other => status == other,
        })
    };
    let parent = match &root {
        Some(root) => Parent::Key(s(&root["key"]).to_string()),
        None => Parent::Top,
    };
    let mut lines = Vec::new();
    tree_lines(&all, &parent, 0, &keeps, &mut lines);
    let mut kept = Vec::new();
    collect_kept(&all, &parent, &keeps, &mut kept);
    let markdown = match &root {
        Some(root) => format!("{}\n{}", tree_line(root), lines.concat()),
        None => lines.concat(),
    };
    let data = match root {
        Some(root) => json!({ "item": root, "items": kept }),
        None => json!({ "items": kept }),
    };
    output.data(&data, |_| markdown);
    Ok(0)
}

/// Where the tree starts: under an item, or at the top, with the items
/// that have no parent among those listed.
enum Parent {
    Key(String),
    Top,
}

/// The items directly under `parent`.
fn children<'a>(all: &'a [Value], parent: &'a Parent) -> impl Iterator<Item = &'a Value> {
    all.iter().filter(move |c| match parent {
        Parent::Key(key) => c["parent"] == key.as_str(),
        Parent::Top => c["parent"]
            .as_str()
            .is_none_or(|p| !all.iter().any(|i| i["key"] == p)),
    })
}

/// Whether the item, or one of its sub-items at any depth, is kept.
fn kept_below(all: &[Value], item: &Value, keeps: &dyn Fn(&Value) -> bool) -> bool {
    let key = Parent::Key(s(&item["key"]).to_string());
    keeps(item) || children(all, &key).any(|c| kept_below(all, c, keeps))
}

/// The lines of `parent`'s kept sub-items, indented two spaces a level.
fn tree_lines(
    all: &[Value],
    parent: &Parent,
    depth: usize,
    keeps: &dyn Fn(&Value) -> bool,
    out: &mut Vec<String>,
) {
    for child in children(all, parent) {
        if !kept_below(all, child, keeps) {
            continue;
        }
        out.push(format!("{}- {}\n", "  ".repeat(depth), tree_line(child)));
        let key = Parent::Key(s(&child["key"]).to_string());
        tree_lines(all, &key, depth + 1, keeps, out);
    }
}

/// The items the tree shows, in its order, for --json.
fn collect_kept(
    all: &[Value],
    parent: &Parent,
    keeps: &dyn Fn(&Value) -> bool,
    out: &mut Vec<Value>,
) {
    for child in children(all, parent) {
        if kept_below(all, child, keeps) {
            out.push(child.clone());
            let key = Parent::Key(s(&child["key"]).to_string());
            collect_kept(all, &key, keeps, out);
        }
    }
}

/// An item in the tree: as in the list, without the parent, which the
/// indentation shows.
fn tree_line(item: &Value) -> String {
    let mut parts = vec![status_words(&item["status"])];
    if let Some(agent) = item["claim"]["agent"].as_str() {
        parts[0] = format!("{} by {agent}", parts[0]);
    }
    if item["ready"] == true {
        parts.push("ready".into());
    }
    let blocked: Vec<&str> = item["blocked_by"]
        .as_array()
        .map(|b| b.iter().map(s).collect())
        .unwrap_or_default();
    if !blocked.is_empty() {
        parts.push(format!("blocked by {}", blocked.join(", ")));
    }
    if let Some(text) = sub_items_text(item) {
        parts.push(text);
    }
    format!(
        "{} {} · {}",
        s(&item["key"]),
        s(&item["title"]),
        parts.join(" · ")
    )
}

fn next(client: &Client, args: NextArgs, output: Output) -> Result<u8> {
    let cx = Scope::of(&args.common);
    let repo = cx.repo()?.to_string();
    let answer = client.post(
        "/api/v1/items/next",
        Some(&cx.sign(json!({"repo": repo, "claim": args.claim}))),
    )?;
    let item = &answer["item"];
    let markdown = if item.is_null() {
        format!("No work item is ready in {repo}.\n")
    } else {
        let mut text = show(client, item, false);
        if args.claim {
            text.push_str(&format!(
                "\nYou hold {} now: the reviews and questions you send belong to it until you mark it done or release it.\n",
                item["key"].as_str().unwrap_or_default()
            ));
        }
        text
    };
    output.data(&answer, |_| markdown);
    Ok(0)
}

fn edit(client: &Client, args: EditArgs, output: Output) -> Result<u8> {
    let cx = Scope::of(&args.common);
    let mut body = json!({});
    if let Some(title) = &args.title {
        body["title"] = json!(title);
    }
    match (&args.body, &args.body_file) {
        (Some(text), _) => body["body"] = json!(text),
        (None, Some(file)) => body["body"] = json!(read_text(file)?),
        (None, None) => {}
    }
    if let Some(status) = &args.status {
        body["status"] = json!(status);
    }
    if args.claim {
        body["claim"] = json!(if args.take { "take" } else { "claim" });
    }
    if args.release {
        body["claim"] = json!("release");
    }
    if let Some(parent) = &args.parent {
        body["parent"] = json!(parent);
    }
    if args.no_parent {
        body["parent"] = Value::Null;
    }
    if !args.depends_on.is_empty() {
        body["depends_on"] = json!(args.depends_on);
    }
    if !args.no_depends_on.is_empty() {
        body["no_depends_on"] = json!(args.no_depends_on);
    }
    if let Some(link) = &args.link {
        body["link"] = json!(link);
    }
    if args.no_link {
        body["link"] = Value::Null;
    }
    if let Some(to) = &args.move_to {
        body["repo"] = json!(to);
    }
    if !args.detach.is_empty() {
        body["detach"] = json!(args.detach);
    }
    if let Some(comment) = &args.comment {
        body["comment"] = json!(comment);
    }
    if let Some(files) = send_files(client, &args.attachments)? {
        body["attachments"] = files;
    }
    let Value::Object(fields) = &body else {
        unreachable!()
    };
    anyhow::ensure!(
        !fields.is_empty(),
        "say what to change, such as --title, --status or --depends-on; pinrail items edit --help lists them all"
    );
    let edited = client.patch(&cx.path(&args.item, ""), &cx.sign(body))?;
    output.data(&edited, |v| edited_md("Changed", v));
    Ok(0)
}

fn comment(client: &Client, args: CommentArgs, output: Output) -> Result<u8> {
    let cx = Scope::of(&args.common);
    let text = match (&args.text, &args.file) {
        (_, Some(file)) => read_text(file)?,
        (Some(text), None) if text == "-" => read_text(Path::new("-"))?,
        (Some(text), None) => text.clone(),
        (None, None) => String::new(),
    };
    let mut body = json!({"body": text});
    if let Some(id) = &args.edit {
        let path = cx.path(&args.item, &format!("/comments/{}", segment(id)));
        let edited = client.patch(&path, &cx.sign(body))?;
        let key = args.item.clone();
        output.data(&edited, |_| format!("Edited comment {id} on {key}.\n"));
        return Ok(0);
    }
    if let Some(files) = send_files(client, &args.attachments)? {
        body["attachments"] = files;
    }
    let comment = client.post(&cx.path(&args.item, "/comments"), Some(&cx.sign(body)))?;
    let key = args.item.clone();
    output.data(&comment, |_| format!("Commented on {key}.\n"));
    Ok(0)
}

fn done(client: &Client, args: DoneArgs, output: Output) -> Result<u8> {
    let cx = Scope::of(&args.common);
    let mut body = json!({});
    if let Some(comment) = &args.comment {
        body["comment"] = json!(comment);
    }
    let answer = client.post(&cx.path(&args.item, "/done"), Some(&cx.sign(body)));
    let edited = match answer {
        Ok(edited) => edited,
        Err(error) => {
            // what to do about a review that still waits
            if let Some(api) = error.downcast_ref::<ApiError>()
                && api.status == 409
                && api.body["message"]
                    .as_str()
                    .is_some_and(|m| m.contains("still waits on the person"))
            {
                return Err(ApiError {
                    status: api.status,
                    body: api.body.clone(),
                    hint: Some(
                        "Wait for each one with pinrail wait <id>, then mark the item done.".into(),
                    ),
                }
                .into());
            }
            return Err(error);
        }
    };
    output.data(&edited, |v| edited_md("Done:", v));
    Ok(0)
}

// --- Markdown

fn s(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

/// A place in the queue as words: `1st`, `2nd`, `11th`.
fn ordinal(n: u64) -> String {
    let suffix = match (n % 10, n % 100) {
        (_, 11..=13) => "th",
        (1, _) => "st",
        (2, _) => "nd",
        (3, _) => "rd",
        _ => "th",
    };
    format!("{n}{suffix}")
}

/// A status as words: `in progress`.
fn status_words(v: &Value) -> String {
    s(v).replace('_', " ")
}

/// A day, from a time the app gives: `2026-11-05`.
fn day(v: &Value) -> &str {
    s(v).get(..10).unwrap_or_default()
}

fn who(author: &str) -> &str {
    if author == "person" {
        "the person"
    } else {
        author
    }
}

fn list_md(items: &Value, everywhere: bool) -> String {
    let items = items.as_array().map(Vec::as_slice).unwrap_or_default();
    if items.is_empty() {
        return "No work items match.\n".to_string();
    }
    let mut out = String::new();
    for item in items {
        let mut parts = vec![status_words(&item["status"])];
        if let Some(agent) = item["claim"]["agent"].as_str() {
            parts[0] = format!("{} by {agent}", parts[0]);
        }
        if item["ready"] == true {
            parts.push("ready".into());
        }
        if let Some(place) = item["queue"].as_u64() {
            parts.push(format!("queued {}", ordinal(place)));
        }
        let blocked: Vec<&str> = item["blocked_by"]
            .as_array()
            .map(|b| b.iter().map(s).collect())
            .unwrap_or_default();
        if !blocked.is_empty() {
            parts.push(format!("blocked by {}", blocked.join(", ")));
        }
        if let Some(text) = sub_items_text(item) {
            parts.push(text);
        }
        if let Some(parent) = item["parent"].as_str() {
            parts.push(format!("part of {parent}"));
        }
        if everywhere {
            parts.push(s(&item["repo"]).to_string());
        }
        out.push_str(&format!(
            "- {} {} · {}\n",
            s(&item["key"]),
            s(&item["title"]),
            parts.join(" · ")
        ));
    }
    out
}

/// The items a search found, each as `list` prints it, with where it
/// matched under it.
fn search_md(items: &Value, everywhere: bool) -> String {
    let found = items.as_array().map(Vec::as_slice).unwrap_or_default();
    if found.is_empty() {
        return "No work items match.\n".to_string();
    }
    let mut out = String::new();
    for item in found {
        out.push_str(&list_md(&Value::Array(vec![item.clone()]), everywhere));
        if let Some(snippet) = item["snippet"].as_str() {
            out.push_str(&format!("  {}: {snippet}\n", s(&item["matched"])));
        }
    }
    out
}

fn breakdown_md(added: &Value, repo: &str) -> String {
    let items = added["items"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut out = format!(
        "Added {} work item{} in {repo}:\n",
        items.len(),
        if items.len() == 1 { "" } else { "s" }
    );
    for entry in items {
        let item = &entry["item"];
        let mut line = format!(
            "- {}: {} {}",
            s(&entry["ref"]),
            s(&item["key"]),
            s(&item["title"])
        );
        let blocked: Vec<&str> = item["blocked_by"]
            .as_array()
            .map(|b| b.iter().map(s).collect())
            .unwrap_or_default();
        if !blocked.is_empty() {
            line.push_str(&format!(" · depends on {}", blocked.join(", ")));
        }
        if let Some(parent) = item["parent"].as_str() {
            line.push_str(&format!(" · part of {parent}"));
        }
        out.push_str(&line);
        out.push('\n');
    }
    out
}

fn claim(client: &Client, args: ClaimArgs, output: Output) -> Result<u8> {
    let cx = Scope::of(&args.common);
    let body = json!({ "claim": if args.take { "take" } else { "claim" } });
    let edited = client.patch(&cx.path(&args.item, ""), &cx.sign(body))?;
    output.data(&edited, |v| edited_md("Claimed", v));
    Ok(0)
}

fn cancel(client: &Client, args: CancelArgs, output: Output) -> Result<u8> {
    let cx = Scope::of(&args.common);
    let body = json!({ "status": "cancelled", "comment": args.comment });
    let edited = client.patch(&cx.path(&args.item, ""), &cx.sign(body))?;
    output.data(&edited, |v| edited_md("Cancelled", v));
    Ok(0)
}

fn edited_md(verb: &str, edited: &Value) -> String {
    let item = &edited["item"];
    let mut out = format!("{verb} {} {}.\n", s(&item["key"]), s(&item["title"]));
    for gone in edited["cancelled_with"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        out.push_str(&format!(
            "Cancelled with it: {} {}\n",
            s(&gone["key"]),
            s(&gone["title"])
        ));
    }
    for ready in edited["now_ready"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        out.push_str(&format!(
            "Now ready: {} {}\n",
            s(&ready["key"]),
            s(&ready["title"])
        ));
    }
    for parent in edited["parents_closed"].as_array().into_iter().flatten() {
        out.push_str(&format!(
            "{} {} is done too: none of its sub-items is open now.\n",
            s(&parent["key"]),
            s(&parent["title"])
        ));
    }
    if let Some(parent) = edited["parent_left_open"].as_object() {
        out.push_str(&format!(
            "{} {} has no open sub-item left but stays open: mark it done when its work is complete.\n",
            s(&parent["key"]),
            s(&parent["title"])
        ));
    }
    out
}

/// The comment an item was closed with, and who closed it: the comment
/// made with the change of status to done, if any.
fn closing(item: &Value) -> Option<(String, String)> {
    let timeline = item["timeline"].as_array()?;
    let at = timeline
        .iter()
        .rposition(|e| e["kind"] == "status" && e["attrs"]["to"] == "done")?;
    let by = s(&timeline[at]["actor"]).to_string();
    let comment = timeline[at..]
        .iter()
        .find(|e| e["type"] == "comment")
        .map(|c| s(&c["body"]).to_string())
        .unwrap_or_default();
    Some((by, comment))
}

/// Saves the item's files, and those of its comments, under their own
/// names in a folder for the item in the system's temporary folder, so an
/// agent can read them, and puts each file's `path` on its entry. A file
/// saved before with the same content is kept as it is. A file that cannot
/// be saved gets an `error` instead.
fn save_files(client: &Client, item: &mut Value) {
    let id = s(&item["id"]).to_string();
    // the key names the folder; a key is letters, digits and a hyphen
    let folder: String = s(&item["key"])
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    if id.is_empty() || folder.is_empty() {
        return;
    }
    let dir = items_folder(&std::env::temp_dir()).map(|items| items.join(folder));
    let mut save = |file: &mut Value| {
        let name = s(&file["name"]).to_string();
        let path = format!("/api/v1/items/{}/files/{}", segment(&id), segment(&name));
        let saved = match &dir {
            Ok(dir) => save_file(client, dir, &name, s(&file["sha256"]), &path),
            Err(error) => Err(anyhow::anyhow!("{error:#}")),
        };
        match saved {
            Ok(saved) => file["path"] = json!(saved.display().to_string()),
            Err(error) => file["error"] = json!(format!("{error:#}")),
        }
    };
    if let Some(files) = item["files"].as_array_mut() {
        files.iter_mut().for_each(&mut save);
    }
    if let Some(timeline) = item["timeline"].as_array_mut() {
        for entry in timeline.iter_mut().filter(|e| e["type"] == "comment") {
            if let Some(files) = entry["files"].as_array_mut() {
                files.iter_mut().for_each(&mut save);
            }
        }
    }
}

/// The folder the files of work items are saved in, under `temp`: on Unix
/// `pinrail-<uid>/items`, in a folder of this user's that others cannot
/// open, since the temporary folder may be the shared `/tmp`.
#[cfg(unix)]
#[allow(unsafe_code)]
fn items_folder(temp: &Path) -> Result<PathBuf> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
    // SAFETY: getuid has no preconditions and cannot fail.
    let uid = unsafe { libc::getuid() };
    let own = temp.join(format!("pinrail-{uid}"));
    match std::fs::DirBuilder::new().mode(0o700).create(&own) {
        Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => {
            return Err(error).with_context(|| format!("creating {}", own.display()));
        }
        _ => {}
    }
    // another user could have made it first, or put a link there
    let metadata = std::fs::symlink_metadata(&own)?;
    if !metadata.is_dir() || metadata.uid() != uid || metadata.permissions().mode() & 0o077 != 0 {
        anyhow::bail!(
            "{} must be a folder of this user that others cannot open",
            own.display()
        );
    }
    Ok(own.join("items"))
}

/// The folder the files of work items are saved in, under `temp`, which
/// is this user's own on Windows.
#[cfg(not(unix))]
fn items_folder(temp: &Path) -> Result<PathBuf> {
    Ok(temp.join("pinrail").join("items"))
}

/// A file as `show` lists it: its name and size, and where it was saved.
fn file_line(f: &Value) -> String {
    let named = format!("{} ({} bytes)", s(&f["name"]), f["size"]);
    match (f["path"].as_str(), f["error"].as_str()) {
        (Some(path), _) => format!("{named}: {path}"),
        (None, Some(error)) => format!("{named}, not saved: {error}"),
        (None, None) => named,
    }
}

/// Saves one file as `dir/name`, unless a file with that content is there
/// already, and returns where it is.
fn save_file(client: &Client, dir: &Path, name: &str, sha256: &str, path: &str) -> Result<PathBuf> {
    use sha2::{Digest, Sha256};
    // a name is a file's name, never a path out of the folder
    if name.is_empty()
        || name.starts_with('.')
        || Path::new(name).file_name() != Some(name.as_ref())
    {
        anyhow::bail!("the name {name:?} is not a plain file name");
    }
    let target = dir.join(name);
    let same = |p: &Path| {
        std::fs::read(p)
            .map(|bytes| format!("{:x}", Sha256::digest(&bytes)) == sha256)
            .unwrap_or(false)
    };
    if !sha256.is_empty() && same(&target) {
        return Ok(target);
    }
    std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    // written beside it, then moved in place, so a reader never sees half
    let part = dir.join(format!(".{name}.{}.part", std::process::id()));
    let result = std::fs::File::create(&part)
        .with_context(|| format!("creating {}", part.display()))
        .and_then(|mut out| client.download(path, &mut out))
        .and_then(|_| {
            std::fs::rename(&part, &target).with_context(|| format!("saving {}", target.display()))
        });
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    result.map(|_| target)
}

/// An item as an agent reads it before working on it; `brief`, only up to
/// its description.
pub fn show(client: &Client, item: &Value, brief: bool) -> String {
    let mut out = format!("{} {}\n", s(&item["key"]), s(&item["title"]));
    let mut line = vec![status_words(&item["status"])];
    if let Some(agent) = item["claim"]["agent"].as_str() {
        // the session as its agent knows it, else Pinrail's id
        let claim = &item["claim"];
        line[0] = match claim["agent_session"]
            .as_str()
            .or(claim["session"].as_str())
        {
            Some(session) => format!("{} · claimed by {agent} (session {session})", line[0]),
            None => format!("{} · claimed by {agent}", line[0]),
        };
    }
    if item["ready"] == true {
        line.push("ready".into());
    }
    if let Some(place) = item["queue"].as_u64() {
        line.push(format!("queued {}", ordinal(place)));
    }
    line.push(s(&item["repo"]).to_string());
    out.push_str(&line.join(" · "));
    out.push('\n');
    if let Some(parent) = item["parent"].as_str() {
        let title = item["ancestors"]
            .as_array()
            .and_then(|a| a.last())
            .map(|p| s(&p["title"]).to_string())
            .unwrap_or_default();
        let progress = client
            .get(&format!("/api/v1/items/{}", segment(parent)), &[])
            .ok()
            .map(|p| {
                format!(
                    " ({} of {} done)",
                    p["sub_items"]["closed"].as_u64().unwrap_or(0),
                    p["sub_items"]["total"].as_u64().unwrap_or(0)
                )
            })
            .unwrap_or_default();
        out.push_str(&format!("part of {parent} {title}{progress}\n"));
    }
    if let Some(link) = item["link"].as_str() {
        out.push_str(&format!("link: {link}\n"));
    }
    let body = s(&item["body"]).trim();
    if !body.is_empty() {
        out.push_str(&format!("\n## Description\n{body}\n"));
    }
    if brief {
        return out;
    }
    let files = item["files"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if !files.is_empty() {
        out.push_str("\n## Files\n");
        for f in files {
            out.push_str(&format!("- {}\n", file_line(f)));
        }
    }
    let depends = item["depends_on"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if !depends.is_empty() {
        out.push_str("\n## Depends on\n");
        for d in depends {
            let mut entry = format!(
                "- {} {}, {}",
                s(&d["key"]),
                s(&d["title"]),
                status_words(&d["status"])
            );
            if d["status"] == "done"
                && let Ok(full) =
                    client.get(&format!("/api/v1/items/{}", segment(s(&d["id"]))), &[])
                && let Some((by, comment)) = closing(&full)
            {
                entry = format!(
                    "- {} {}, done by {}",
                    s(&d["key"]),
                    s(&d["title"]),
                    who(&by)
                );
                if !comment.is_empty() {
                    entry.push_str(&format!(": \"{comment}\""));
                }
            }
            if d["status"] == "cancelled" {
                entry.push_str(": the work it was to do will not happen");
            }
            out.push_str(&entry);
            out.push('\n');
        }
    }
    let blocks = item["blocks"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if !blocks.is_empty() {
        out.push_str("\n## Blocks\n");
        for b in blocks {
            out.push_str(&format!(
                "- {} {}, {}\n",
                s(&b["key"]),
                s(&b["title"]),
                status_words(&b["status"])
            ));
        }
    }
    let subs = item["sub_items_list"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if !subs.is_empty() {
        out.push_str("\n## Sub-items\n");
        for c in subs {
            out.push_str(&format!(
                "- {} {}, {}\n",
                s(&c["key"]),
                s(&c["title"]),
                status_words(&c["status"])
            ));
        }
    }
    let reviews = item["reviews"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    // how each review ended, from the timeline, which keeps it after a sweep
    let ended: Vec<&Value> = item["timeline"]
        .as_array()
        .map(|t| t.iter().filter(|e| e["kind"] == "review_ended").collect())
        .unwrap_or_default();
    if !reviews.is_empty() || !ended.is_empty() {
        out.push_str("\n## Reviews\n");
        for r in reviews {
            let kind = if r["kind"] == "question" {
                "question".to_string()
            } else {
                s(&r["plugin"]).to_string()
            };
            out.push_str(&format!(
                "- {} \"{}\" ({kind}), {}\n",
                s(&r["id"]),
                s(&r["title"]),
                s(&r["status"])
            ));
        }
        for e in ended {
            let id = s(&e["attrs"]["review"]);
            if reviews.iter().any(|r| r["id"] == id) {
                continue;
            }
            out.push_str(&format!(
                "- {id} \"{}\", {} on {}\n",
                s(&e["attrs"]["title"]),
                s(&e["attrs"]["outcome"]),
                day(&e["at"])
            ));
        }
    }
    let comments: Vec<&Value> = item["timeline"]
        .as_array()
        .map(|t| t.iter().filter(|e| e["type"] == "comment").collect())
        .unwrap_or_default();
    if !comments.is_empty() {
        out.push_str("\n## Comments\n");
        for c in comments {
            // the id names the comment to `items comment --edit`
            let id = match (c["id"].as_str(), c["edited_at"].is_string()) {
                (Some(id), true) => format!(" [{id}, edited]"),
                (Some(id), false) => format!(" [{id}]"),
                (None, _) => String::new(),
            };
            out.push_str(&format!(
                "- {}, {}{id}: {}\n",
                who(s(&c["author"])),
                day(&c["created_at"]),
                s(&c["body"]).trim()
            ));
            for f in c["files"].as_array().map(Vec::as_slice).unwrap_or_default() {
                out.push_str(&format!("  - {}\n", file_line(f)));
            }
        }
    }
    let sessions = item["sessions"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if !sessions.is_empty() {
        out.push_str("\n## Sessions\n");
        for x in sessions {
            // the session as its agent knows it, else Pinrail's id
            let id = x["agent_session"].as_str().unwrap_or(s(&x["session"]));
            let mut line = format!("- {} {}", s(&x["agent"]), id);
            if let Some(status) = x["status"].as_str() {
                line.push_str(&format!(": \"{status}\""));
            }
            out.push_str(&line);
            out.push('\n');
        }
    }
    out
}

/// How many of an item's sub-items are closed, and of every item under it
/// when some of its sub-items have sub-items too; `None` without any.
fn sub_items_text(item: &Value) -> Option<String> {
    let counts = &item["sub_items"];
    let total = counts["total"].as_u64().unwrap_or(0);
    if total == 0 {
        return None;
    }
    let closed = counts["closed"].as_u64().unwrap_or(0);
    let mut text = format!("{closed} of {total} sub-items closed");
    if let Some(all) = counts["all"]["total"].as_u64() {
        let all_closed = counts["all"]["closed"].as_u64().unwrap_or(0);
        text.push_str(&format!(" ({all_closed} of {all} at every level)"));
    }
    Some(text)
}

#[cfg(test)]
mod sub_items_tests {
    use super::sub_items_text;
    use serde_json::json;

    #[test]
    fn the_count_adds_every_level_when_it_differs() {
        let direct = json!({"sub_items": {"total": 3, "closed": 1, "in_progress": 0}});
        assert_eq!(sub_items_text(&direct).unwrap(), "1 of 3 sub-items closed");
        let nested = json!({"sub_items": {"total": 3, "closed": 1, "in_progress": 0,
                                          "all": {"total": 15, "closed": 6, "in_progress": 2}}});
        assert_eq!(
            sub_items_text(&nested).unwrap(),
            "1 of 3 sub-items closed (6 of 15 at every level)"
        );
        assert_eq!(sub_items_text(&json!({"sub_items": {"total": 0}})), None);
    }
}

#[cfg(all(test, unix))]
mod items_folder_tests {
    use super::items_folder;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};

    /// A new, empty folder of the test's, removed when it is dropped.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("pinrail-cli-test-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn item_files_go_in_a_folder_only_this_user_can_open() {
        let temp = Scratch::new("private");
        let items = items_folder(temp.path()).unwrap();
        let own = items.parent().unwrap();
        assert!(own.starts_with(temp.path()));
        let mode = std::fs::metadata(own).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        // and again, once it is there
        assert_eq!(items_folder(temp.path()).unwrap(), items);
    }

    #[test]
    fn a_folder_others_can_open_or_a_link_is_refused() {
        let temp = Scratch::new("refused");
        let items = items_folder(temp.path()).unwrap();
        let own = items.parent().unwrap().to_path_buf();
        std::fs::set_permissions(&own, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert!(items_folder(temp.path()).is_err());

        std::fs::remove_dir(&own).unwrap();
        let elsewhere = Scratch::new("elsewhere");
        std::os::unix::fs::symlink(elsewhere.path(), &own).unwrap();
        assert!(items_folder(temp.path()).is_err());
    }
}
