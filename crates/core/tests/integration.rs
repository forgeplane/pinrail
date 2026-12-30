//! The core's integration tests, as one test binary: each file here is
//! a module of it, so the crate's tests are linked once.

mod common;

mod announce;
mod api;
mod app;
mod attach;
mod browser;
mod browser_link;
mod crashes;
mod db;
mod delivery;
mod events;
mod feedback;
mod hosts_api;
mod item_search;
mod items;
mod items_api;
mod notifications;
mod notifications_api;
mod person;
mod picks;
mod plugins;
mod presence;
mod projects;
mod questions;
mod recordings;
mod remote;
mod renames;
mod repos;
mod runs;
mod runs_api;
mod runtime;
mod search_quality;
mod server;
mod session_files;
mod sessions;
mod settings;
mod shells;
mod sse;
mod stages;
mod stars;
mod telemetry;
mod themes;
mod upgrade;
mod workspaces;
