//! pinrail-core is the review server as a library. The desktop app embeds it,
//! headless mode runs it without a window, and the CLI talks to it over HTTP.
//! [`Pinrail::open`] initializes the application without starting HTTP; the
//! desktop and [`api`] share its review service and settings operations.
//!
//! A requester submits a review using a plugin; the editor returns a
//! decision; a revised submission is a new round of the same review. Nothing
//! is edited after it is written: status is derived from what exists.

pub mod activity;
pub mod announce;
pub mod api;
pub mod app;
pub mod attachments;
pub mod browser;
pub mod browser_link;
pub mod config;
pub mod db;
#[cfg(any(test, feature = "docs"))]
pub mod docs;
pub mod elements;
pub mod error;
pub mod events;
pub mod feedback;
pub mod folders;
pub mod id;
pub mod items;
pub mod log;
pub mod notifications;
pub mod picks;
pub mod recordings;
pub use pinrail_format::markdown;
pub mod person_token;
pub mod plugins;
pub mod preamble;
pub mod presence;
pub mod projects;
pub mod reviews;
pub mod runtime;
pub use pinrail_format::schema;
pub use pinrail_format::skill;
pub mod code_pair;
pub mod server_info;
pub mod session_files;
pub mod settings;
pub mod ssh_config;
pub mod ssh_install;
pub mod ssh_login;
pub mod ssh_pair;
pub mod ssh_probe;
pub mod ssh_uninstall;
pub mod stages;
pub mod telemetry;
pub mod themes;
pub mod uploads;

pub use app::Pinrail;
pub use config::Config;
pub use error::{Error, Violation};

/// The version of this crate, reported by `/api/v1/info`.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
