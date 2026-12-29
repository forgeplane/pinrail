//! `pinrail browser`: what an agent reads of the browser tabs the person
//! shared with its session, through the Pinrail extension. The console and
//! the network come from what the app holds of a tab; the elements, the
//! styles, a screenshot and a reload go to the page itself.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use clap::{Args, Subcommand, ValueEnum};
use serde_json::{Value, json};

use crate::Output;
use crate::api::{ApiError, Client};
use crate::attachments;
use pinrail_format::attachments::MAX_PAGE_FILES_BYTES;
use pinrail_runtime::detect as agent;

#[derive(Args, Debug)]
pub struct BrowserArgs {
    /// The tab to read, by its id from `pinrail browser tabs`, when several
    /// are shared with the session. The default is the tab shared last
    #[arg(long, global = true, value_name = "ID")]
    tab: Option<String>,
    /// What the command does, in a few words, such as "List the open merge
    /// requests". The person sees it in the side panel's list of what you
    /// did in the tab, for the commands that run in the tab
    #[arg(long, global = true, value_name = "TEXT")]
    title: Option<String>,
    #[command(subcommand)]
    command: BrowserCommand,
}

/// How a tab you opened is read.
#[derive(clap::ValueEnum, Clone, Copy, Debug)]
enum CaptureMode {
    /// through the browser's debugger, with the bodies of requests
    Full,
    /// through scripts in the page, without the debugger
    Light,
}

#[derive(Subcommand, Debug)]
enum BrowserCommand {
    /// List the tabs shared with this session
    Tabs,
    /// Print the console messages and uncaught errors of the shared tab
    ///
    /// The messages are printed oldest first: the last 50, or the first 50
    /// after --since. The output ends with the cursor for the next call,
    /// so that a later call prints only what is new:
    ///
    ///     pinrail browser console --level error,warn
    ///     pinrail browser console --since c_1042
    ///     pinrail browser console --wait-for "server ready" --timeout 30
    ///
    /// With --wait-for, the command waits until a message contains the
    /// text, and exits with 4 when --timeout runs out.
    #[command(verbatim_doc_comment)]
    Console {
        /// Only the messages of these levels, separated by commas: error,
        /// warn, info, log and debug
        #[arg(long, value_delimiter = ',')]
        level: Vec<String>,
        /// Only the messages after this cursor, which an earlier call printed
        #[arg(long, value_name = "CURSOR")]
        since: Option<String>,
        /// How many messages to print, at most 500
        #[arg(long, default_value_t = 50)]
        limit: usize,
        /// Only the messages that contain this text, whatever its case
        #[arg(long, value_name = "TEXT")]
        grep: Option<String>,
        /// Also what the browser's other extensions logged, which is left out
        #[arg(long)]
        extensions: bool,
        /// Wait until a message contains this text, then print it
        #[arg(long, value_name = "TEXT", conflicts_with_all = ["grep", "level"])]
        wait_for: Option<String>,
        /// With --wait-for, how many seconds to wait
        #[arg(long, default_value_t = 30, requires = "wait_for")]
        timeout: u64,
    },
    /// List the network requests of the shared tab, one per line
    ///
    /// Each line has the request's id, method, address, status, type, size
    /// and duration. The requests are printed in the order they last
    /// changed, and the output ends with the cursor for the next call:
    ///
    ///     pinrail browser network --failed
    ///     pinrail browser network --grep /api/ --method POST
    #[command(verbatim_doc_comment)]
    Network {
        /// Only the requests that failed or were answered with 400 or more
        #[arg(long)]
        failed: bool,
        /// Only the requests whose address contains this text
        #[arg(long, value_name = "TEXT")]
        grep: Option<String>,
        /// Only the requests of this method, such as POST
        #[arg(long)]
        method: Option<String>,
        /// Only the requests that started or changed after this cursor
        #[arg(long, value_name = "CURSOR")]
        since: Option<String>,
        /// How many requests to print, at most 500
        #[arg(long, default_value_t = 50)]
        limit: usize,
        /// Also the requests for the browser's extensions' own files
        #[arg(long)]
        extensions: bool,
    },
    /// Print one network request in full
    Request {
        /// The request's id from `pinrail browser network`, such as r_12
        id: String,
        /// Also print the request and response headers. The values of
        /// cookies and credentials are hidden unless the person shows them
        #[arg(long)]
        headers: bool,
        /// Also print the request and response bodies, while the browser
        /// still holds them
        #[arg(long)]
        body: bool,
    },
    /// Print the messages a WebSocket sent and received, oldest first
    ///
    /// Takes the socket's id from `pinrail browser network`. Pinrail keeps
    /// the last 200 messages of each socket, and the first 4 KB of each
    /// message's text, while the person has full capture on for the tab.
    /// The output ends with the cursor for the next call:
    ///
    ///     pinrail browser network --grep ws
    ///     pinrail browser frames r_12
    #[command(verbatim_doc_comment)]
    Frames {
        /// The socket's id from `pinrail browser network`, such as r_12
        id: String,
        /// Only the messages after this cursor
        #[arg(long, value_name = "CURSOR")]
        since: Option<String>,
        /// How many messages to print, at most 500
        #[arg(long, default_value_t = 50)]
        limit: usize,
    },
    /// Print an outline of the page's elements
    ///
    /// The outline starts at `body`, or at the first element the selector
    /// matches, and goes four levels deep:
    ///
    ///     pinrail browser dom
    ///     pinrail browser dom "form.settings" --depth 6
    ///     pinrail browser dom "button.save" --html
    ///     pinrail browser dom nav --a11y
    #[command(verbatim_doc_comment)]
    Dom {
        /// A CSS selector. A selector from a pick may join shadow roots
        /// with >>>
        selector: Option<String>,
        /// How many levels of elements to print
        #[arg(long, default_value_t = 4)]
        depth: u32,
        /// Print the element's HTML instead of the outline
        #[arg(long, conflicts_with = "a11y")]
        html: bool,
        /// Print the accessibility tree instead of the outline
        #[arg(long)]
        a11y: bool,
        /// With --html, save all of the HTML to this file instead of
        /// printing its first 64 KB
        #[arg(long, value_name = "PATH", requires = "html")]
        out: Option<PathBuf>,
        /// Read the page as it lays out at this screen width, in CSS pixels
        /// or as phone (390), tablet (768) or desktop (1280). The tab goes
        /// back as it was after
        #[arg(long, value_name = "WIDTH", value_parser = screen_width)]
        width: Option<u32>,
    },
    /// Print an element's computed styles and the CSS rules that match it
    ///
    /// Without --property, the computed styles cover the properties that
    /// the page's own rules set, together with any custom properties
    /// (`--*`) they reference. Inherited rules that define those custom
    /// properties, or an inheritable property requested with --property,
    /// are printed after the matched rules.
    Styles {
        /// A CSS selector
        selector: String,
        /// Only these properties, separated by commas, such as color,display
        #[arg(long, value_delimiter = ',')]
        property: Vec<String>,
        /// Read the page as it lays out at this screen width, in CSS pixels
        /// or as phone (390), tablet (768) or desktop (1280). The tab goes
        /// back as it was after
        #[arg(long, value_name = "WIDTH", value_parser = screen_width)]
        width: Option<u32>,
    },
    /// Check the accessibility of the page, or of one element, with axe-core
    ///
    /// Prints the problems, the worst first, such as low contrast, missing
    /// labels, wrong roles and focus order, with the elements that have each
    /// one and how to fix it. What axe-core cannot decide, such as the
    /// contrast of text over an image, is listed apart, for you to check.
    /// With a selector, only that element and what is inside it are
    /// checked. The content of frames is not checked.
    ///
    ///     pinrail browser a11y
    ///     pinrail browser a11y "form.settings"
    #[command(verbatim_doc_comment)]
    A11y {
        /// A CSS selector, such as a pick's, to check the first element it
        /// matches (default: the page)
        selector: Option<String>,
        /// How many elements to print for each problem, at most 100 (default: 5)
        #[arg(long)]
        limit: Option<usize>,
    },
    /// Print the component and source file that rendered an element
    ///
    /// Reads the framework metadata a development build attaches to the
    /// element (React, Preact, Vue, Svelte, Angular, Qwik, SolidJS with
    /// the solid-devtools locator, Astro, Phoenix LiveView, Rails, or
    /// `data-source` attributes), or names the component without a file
    /// (Lit and other custom elements, Laravel Livewire). For a LiveView
    /// component, it also prints the template line that uses it.
    ///
    /// With --debugger, or in full capture, it also asks the browser's
    /// debugger. It gives the file and line where a React component is
    /// defined when React records no file, and the files and lines of the
    /// element's event listeners when no file is found, as on a page of
    /// plain HTML and scripts.
    Source {
        /// A CSS selector. A selector from a pick may join shadow roots
        /// with >>>
        selector: String,
        /// Ask the browser's debugger too, attaching it for the command in
        /// light capture
        #[arg(long)]
        debugger: bool,
    },
    /// Print the shared tab's cookies, localStorage, sessionStorage and IndexedDB stores
    ///
    /// Cookie values and token-like storage entries are replaced with
    /// `[redacted]` while the person hides cookie and authorization headers
    /// for this session. HttpOnly cookies are included in full capture.
    ///
    ///     pinrail browser storage
    ///     pinrail browser storage --kind cookies,local
    ///     pinrail browser storage --grep theme
    #[command(verbatim_doc_comment)]
    Storage {
        /// Only these kinds, separated by commas: cookies, local, session, indexeddb
        #[arg(long, value_delimiter = ',')]
        kind: Vec<String>,
        /// Only entries whose name, key or database contains this text, whatever its case
        #[arg(long, value_name = "TEXT")]
        grep: Option<String>,
        /// How many entries to print per kind, at most 500 (default: 100)
        #[arg(long)]
        limit: Option<usize>,
    },
    /// Save a screenshot of the page, or of one element, as a PNG, at other
    /// screen widths or in other color schemes when asked
    ///
    /// With --width or --scheme, the tab shows the page at that width or in
    /// that scheme while the screenshot is taken, then goes back as it was.
    /// Several widths and schemes take a screenshot of each combination,
    /// written to the folder --out names as <width>-<scheme>.png.
    Screenshot {
        /// A CSS selector, for a screenshot of the first element it matches
        selector: Option<String>,
        /// The whole page, not only the part the window shows
        #[arg(long, conflicts_with = "selector")]
        full_page: bool,
        /// The screen widths to take it at, in CSS pixels or as phone (390),
        /// tablet (768) or desktop (1280), separated by commas
        #[arg(long, value_name = "WIDTHS", value_delimiter = ',', value_parser = screen_width)]
        width: Vec<u32>,
        /// The color schemes to take it in, separated by commas
        #[arg(long, value_name = "SCHEMES", value_delimiter = ',')]
        scheme: Vec<ColorScheme>,
        /// The file to write, or with several widths or schemes, the folder
        #[arg(long, value_name = "PATH")]
        out: PathBuf,
    },
    /// Print what the person did in the shared tab in the last minutes
    ///
    /// Prints each of the person's steps, such as a click, typing, a key or
    /// a page change, with its time and the path of the screenshot taken
    /// after it, and the console errors and warnings and the failed
    /// requests in between. It reads the two minutes before the person's
    /// last message from the Pinrail side panel, or the last two minutes.
    /// The person turns recording on for the tab in the side panel.
    Replay {
        /// How much to read, such as 90s or 3m, at most 5m
        #[arg(long, value_name = "DURATION", value_parser = replay_span)]
        last: Option<u64>,
        /// The folder to write the screenshots to, by default a new one in
        /// the system's temporary folder
        #[arg(long, value_name = "PATH")]
        out: Option<PathBuf>,
    },
    /// Print what the person recorded in a tab and sent you
    ///
    /// The person records a tab with the Record button of the Pinrail side
    /// panel and sends the recording with a message, which names it by its
    /// number. This prints its steps by time, each with the path of its
    /// screenshot. When the tab is shared with this session, the console
    /// errors and failed requests of the time are printed between them. The
    /// last recording is printed, or the one with the number given.
    Recording {
        /// The recording's number, as the message names it
        number: Option<u64>,
    },
    /// Reload the shared tab
    Reload {
        /// Reload without the browser's cache
        #[arg(long)]
        hard: bool,
        /// Wait until the page has loaded, then print the errors it logged
        #[arg(long)]
        wait: bool,
    },
    /// Wait until an element or text appears on (or disappears from) the shared tab
    ///
    /// Exits with 4 when --timeout runs out.
    ///
    ///     pinrail browser wait ".toast"
    ///     pinrail browser wait --text "Saved" --timeout 15
    ///     pinrail browser wait ".spinner" --gone
    ///     pinrail browser wait "button.save" --visible
    #[command(verbatim_doc_comment)]
    Wait {
        /// A CSS selector to wait for (shadow roots may be joined with >>>)
        #[arg(required_unless_present = "text")]
        selector: Option<String>,
        /// Wait until the page (or the matched element) contains this text
        #[arg(long, value_name = "TEXT")]
        text: Option<String>,
        /// Require the matched element to be visible
        #[arg(long)]
        visible: bool,
        /// Wait until the element or text is gone (or no longer visible with --visible)
        #[arg(long)]
        gone: bool,
        /// How many seconds to wait before timing out
        #[arg(long, default_value_t = 10)]
        timeout: u64,
    },
    /// Scroll the shared tab, to an element, by an amount, or to an end
    ///
    /// Scrolling only moves the view, so it needs no permission for
    /// actions. It prints the new scroll position.
    ///
    ///     pinrail browser scroll "#comments"
    ///     pinrail browser scroll --by 800
    ///     pinrail browser scroll --to bottom
    ///     pinrail browser scroll ".feed" --by 600
    #[command(verbatim_doc_comment)]
    Scroll {
        /// An element to scroll into view, or with --by or --to, the
        /// scrollable element to scroll (shadow roots may be joined with >>>)
        #[arg(required_unless_present_any = ["by", "to"])]
        selector: Option<String>,
        /// Scroll by this many CSS pixels, down, or up when negative
        #[arg(long, allow_hyphen_values = true, conflicts_with = "to")]
        by: Option<i64>,
        /// Scroll to the top or the bottom
        #[arg(long, value_enum)]
        to: Option<ScrollEnd>,
    },
    /// Open a tab of your own in the person's browser
    ///
    /// The tab opens in the background, in a tab group named after this
    /// session, and is shared with this session with actions allowed. It
    /// prints the tab's id: pass it with --tab to the other commands. Needs
    /// the person to let agents open tabs, on the Browser page of Pinrail's
    /// settings.
    Open {
        /// The address, such as http://localhost:5173/
        #[arg(value_name = "URL")]
        address: String,
    },
    /// Close a tab you opened with pinrail browser open
    Close,
    /// Turn full capture on or off in a tab you opened
    ///
    /// A tab you open uses light capture when Pinrail has access to its
    /// site, and full capture otherwise. Full capture keeps the bodies of
    /// requests and responses, for pinrail browser request --body, and
    /// shows Chrome's debugging bar while it is on: turn it on only while
    /// you need it.
    Capture {
        /// full or light
        mode: CaptureMode,
    },
    /// Open a web address in the shared tab
    ///
    /// Needs the person's permission for actions on the tab, which they
    /// give in the Pinrail side panel.
    Navigate {
        /// The address, such as http://localhost:5173/settings. Not named
        /// `url`, which is the global option of the app's address
        #[arg(value_name = "URL")]
        address: String,
    },
    /// Click an element in the shared tab with trusted browser input events
    ///
    /// Needs the person's permission for actions on the tab.
    ///
    ///     pinrail browser click "button.save"
    ///     pinrail browser click ".row" --button right
    ///     pinrail browser click "h2.title" --double
    #[command(verbatim_doc_comment)]
    Click {
        /// A CSS selector (shadow roots may be joined with >>>)
        selector: String,
        /// Which mouse button to click
        #[arg(long, value_enum, default_value_t = MouseButton::Left)]
        button: MouseButton,
        /// Double-click the element
        #[arg(long, conflicts_with = "count")]
        double: bool,
        /// Click count (1 to 3)
        #[arg(long)]
        count: Option<u8>,
        /// Modifier keys held during the click, separated by commas (Alt, Control, Meta, Shift)
        #[arg(long, value_delimiter = ',')]
        modifiers: Vec<String>,
    },
    /// Move the pointer over an element with trusted browser input events
    ///
    /// Opens menus and tooltips that appear under the pointer, and applies
    /// :hover styles. The pointer stays there until another command moves
    /// it. Needs the person's permission for actions on the tab.
    ///
    ///     pinrail browser hover "nav .account"
    #[command(verbatim_doc_comment)]
    Hover {
        /// A CSS selector (shadow roots may be joined with >>>)
        selector: String,
    },
    /// Focus an element and type text into it with trusted keyboard events
    ///
    /// Needs the person's permission for actions on the tab.
    ///
    ///     pinrail browser type "input#email" "alex@example.com" --clear
    ///     pinrail browser type "input.search" "notebook" --submit
    #[command(verbatim_doc_comment)]
    Type {
        /// A CSS selector for the input, textarea or editable element
        selector: String,
        /// The text to type
        text: String,
        /// Clear the field's existing contents before typing
        #[arg(long)]
        clear: bool,
        /// Press Enter after typing
        #[arg(long)]
        submit: bool,
    },
    /// Press a key or keyboard shortcut in the shared tab
    ///
    /// Needs the person's permission for actions on the tab.
    ///
    ///     pinrail browser press Enter
    ///     pinrail browser press Escape
    ///     pinrail browser press "Control+a" --selector "input#coupon"
    #[command(verbatim_doc_comment)]
    Press {
        /// Key name or chord, such as Enter, Escape, Tab, ArrowDown, Shift+Tab, Control+a, Meta+k
        key: String,
        /// Focus this element before pressing the key
        #[arg(long)]
        selector: Option<String>,
    },
    /// Choose one or more options in a <select> element
    ///
    /// Needs the person's permission for actions on the tab.
    ///
    ///     pinrail browser select "select#plan" pro
    ///     pinrail browser select "select#country" "United States" --by label
    #[command(verbatim_doc_comment)]
    Select {
        /// A CSS selector for the <select> element
        selector: String,
        /// Option values, labels or zero-based indices to select
        #[arg(required = true)]
        values: Vec<String>,
        /// How to match each value (default: value, then visible label)
        #[arg(long, value_enum)]
        by: Option<SelectBy>,
    },
    /// Attach local file(s) to an <input type="file"> element
    ///
    /// Needs the person's permission for actions on the tab. In Firefox, the
    /// files can be 20 MB together at most. From a remote host, each file can
    /// be 2.5 MB at most.
    ///
    ///     pinrail browser upload "input[type=file]" ./report.pdf
    #[command(verbatim_doc_comment)]
    Upload {
        /// A CSS selector for the file input element
        selector: String,
        /// One or more local file paths to attach
        #[arg(required = true, value_name = "FILE")]
        files: Vec<PathBuf>,
    },
    /// Drag an element onto another element with trusted pointer/drag events
    ///
    /// Needs the person's permission for actions on the tab.
    ///
    ///     pinrail browser drag ".card[data-id='1']" ".column.done"
    #[command(verbatim_doc_comment)]
    Drag {
        /// A CSS selector for the element to drag
        source: String,
        /// A CSS selector for the drop target element
        target: String,
        /// Intermediate pointer steps between source and target (default: 10)
        #[arg(long)]
        steps: Option<u32>,
    },
    /// Slow the shared tab's network or CPU, to reproduce loading states, timeouts and races
    ///
    /// Each call replaces the last: a network or CPU you leave out runs at
    /// full speed. It stays on until you turn it off, the person stops it in
    /// the side panel, or sharing stops, and Chrome shows its debugging bar
    /// meanwhile. Needs the person's permission for actions on the tab.
    ///
    ///     pinrail browser throttle --network slow-4g
    ///     pinrail browser throttle --network offline
    ///     pinrail browser throttle --cpu 4
    ///     pinrail browser throttle --off
    #[command(verbatim_doc_comment)]
    Throttle {
        /// The network to emulate
        #[arg(long, value_enum, required_unless_present_any = ["cpu", "off"])]
        network: Option<Network>,
        /// How many times slower the CPU runs, from 2 to 20
        #[arg(long, value_parser = clap::value_parser!(u32).range(2..=20))]
        cpu: Option<u32>,
        /// Set the network and the CPU back to full speed
        #[arg(long, conflicts_with_all = ["network", "cpu"])]
        off: bool,
    },
    /// Answer an open JavaScript alert, confirm, prompt or beforeunload dialog
    ///
    /// Needs the person's permission for actions on the tab.
    ///
    ///     pinrail browser dialog accept
    ///     pinrail browser dialog accept --text "Alice"
    ///     pinrail browser dialog dismiss
    #[command(verbatim_doc_comment)]
    Dialog {
        /// Whether to accept (OK) or dismiss (Cancel) the dialog
        #[arg(value_enum)]
        action: DialogAction,
        /// Text to enter into a prompt() dialog before accepting
        #[arg(long, value_name = "TEXT")]
        text: Option<String>,
    },
    /// Run JavaScript in the shared tab's page and print the result as JSON
    ///
    /// A promise is awaited. A script of several statements prints the
    /// value of its last one. Needs the person's permission for actions on
    /// the tab, which they give in the Pinrail side panel.
    Eval {
        /// The expression, such as document.title, or - to read the script
        /// from stdin
        #[arg(required_unless_present = "file", conflicts_with = "file")]
        expression: Option<String>,
        /// Read the script from this file
        #[arg(long, value_name = "PATH")]
        file: Option<std::path::PathBuf>,
        /// Save all of the value to this file instead of printing its first
        /// 64 KB: a string as it is, and any other value as JSON
        #[arg(long, value_name = "PATH")]
        out: Option<PathBuf>,
        /// Read the page as it lays out at this screen width, in CSS pixels
        /// or as phone (390), tablet (768) or desktop (1280). The tab goes
        /// back as it was after
        #[arg(long, value_name = "WIDTH", value_parser = screen_width)]
        width: Option<u32>,
    },
    /// Print the elements the person picked on a page and sent you
    ///
    /// The person picks elements with the Pinrail browser extension and
    /// sends them with a message, which names each pick by its number. This
    /// prints them in full: the selector, the person's comment, the
    /// element's component and source file when the page says, its styles
    /// and HTML, and the paths of its screenshots. A pick needs no shared
    /// tab. The picks of the last message are printed, or every pick with
    /// --all. A pick's number counts across the session, so a number finds
    /// a pick of an earlier message too.
    #[command(verbatim_doc_comment)]
    Picks {
        /// Every pick the session keeps, not only the last batch
        #[arg(long)]
        all: bool,
        /// Only the pick with this number, from any message
        number: Option<u64>,
    },
}

#[derive(Copy, Clone, Debug, ValueEnum)]
enum ColorScheme {
    Light,
    Dark,
}

impl ColorScheme {
    fn as_str(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }
}

/// The width a command read the page at, when it was asked for one.
fn at_width(answer: &Value) -> String {
    match answer["screen_width"].as_u64() {
        Some(width) => format!("At {width} px wide:\n"),
        None => String::new(),
    }
}

/// A screen width: a number of CSS pixels, or the name of a common one.
fn screen_width(value: &str) -> Result<u32, String> {
    match value {
        "phone" => Ok(390),
        "tablet" => Ok(768),
        "desktop" => Ok(1280),
        _ => match value.parse::<u32>() {
            Ok(width) if (100..=4000).contains(&width) => Ok(width),
            _ => Err(
                "a width is a number of CSS pixels from 100 to 4000, or phone, tablet or desktop"
                    .into(),
            ),
        },
    }
}

/// The networks `pinrail browser throttle` emulates, as Chrome's DevTools set them.
#[derive(Copy, Clone, Debug, ValueEnum)]
enum Network {
    /// 9 Mbit/s down, 1.5 Mbit/s up, 165 ms latency
    #[value(name = "fast-4g")]
    Fast4g,
    /// 1.6 Mbit/s down, 750 kbit/s up, 563 ms latency
    #[value(name = "slow-4g")]
    Slow4g,
    /// 400 kbit/s each way, 2 s latency
    #[value(name = "3g")]
    ThreeG,
    /// no network at all
    Offline,
}

impl Network {
    fn name(self) -> &'static str {
        match self {
            Network::Fast4g => "fast-4g",
            Network::Slow4g => "slow-4g",
            Network::ThreeG => "3g",
            Network::Offline => "offline",
        }
    }
}

#[derive(Copy, Clone, Debug, ValueEnum)]
enum ScrollEnd {
    Top,
    Bottom,
}

#[derive(Copy, Clone, Debug, ValueEnum)]
enum MouseButton {
    Left,
    Right,
    Middle,
}

impl MouseButton {
    fn as_str(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Right => "right",
            Self::Middle => "middle",
        }
    }
}

#[derive(Copy, Clone, Debug, ValueEnum)]
enum SelectBy {
    Auto,
    Value,
    Label,
    Index,
}

impl SelectBy {
    fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Value => "value",
            Self::Label => "label",
            Self::Index => "index",
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, ValueEnum)]
enum DialogAction {
    Accept,
    Dismiss,
}

impl DialogAction {
    fn as_str(self) -> &'static str {
        match self {
            Self::Accept => "accept",
            Self::Dismiss => "dismiss",
        }
    }
}

/// How long a read of what the app holds may take, a read that waits for a
/// console message, and a command that goes to the page.
const READ_WITHIN: Duration = Duration::from_secs(15);
const WAIT_WITHIN: Duration = Duration::from_secs(Client::POLL_SECS + 5);
const COMMAND_WITHIN: Duration = Duration::from_secs(40);

/// The agent's session, and how the commands reach its tabs.
struct Session<'a> {
    client: &'a Client,
    agent: String,
    id: String,
    tab: Option<String>,
    title: Option<String>,
}

impl Session<'_> {
    fn query(&self, mut query: Vec<(&'static str, String)>) -> Vec<(&'static str, String)> {
        if let Some(tab) = &self.tab {
            query.push(("tab", tab.clone()));
        }
        query
    }

    fn get(
        &self,
        rest: &str,
        query: Vec<(&'static str, String)>,
        within: Duration,
    ) -> Result<Value> {
        self.client
            .browser_get(&self.agent, &self.id, rest, &self.query(query), within)
    }

    fn command(&self, command: &str, params: Value) -> Result<(Value, Option<Vec<u8>>)> {
        let mut body = json!({ "command": command, "params": params });
        if let Some(tab) = &self.tab {
            body["tab"] = json!(tab);
        }
        if let Some(title) = &self.title {
            body["title"] = json!(title);
        }
        self.client
            .browser_command(&self.agent, &self.id, &body, COMMAND_WITHIN)
    }
}

pub fn run(client: &Client, args: BrowserArgs, output: Output) -> Result<u8> {
    let Some(id) = agent::session() else {
        anyhow::bail!(
            "pinrail browser needs an agent session, and none was found: run it from \
             an agent that sets its session id, such as CLAUDE_CODE_SESSION_ID"
        );
    };
    let session = Session {
        client,
        agent: agent::detect().unwrap_or_else(|| "pinrail-cli".to_string()),
        id,
        tab: args.tab,
        title: args.title,
    };
    match args.command {
        BrowserCommand::Tabs => {
            output.data(&session.get("tabs", vec![], READ_WITHIN)?, tabs);
        }
        BrowserCommand::Console {
            wait_for: Some(text),
            since,
            timeout,
            ..
        } => return wait_for(&session, &text, since, timeout, output),
        BrowserCommand::Console {
            level,
            since,
            limit,
            grep,
            extensions,
            ..
        } => {
            let mut query = vec![("limit", limit.to_string())];
            if extensions {
                query.push(("extensions", "true".to_string()));
            }
            if !level.is_empty() {
                query.push(("level", level.join(",")));
            }
            query.extend(since.map(|since| ("after", since)));
            query.extend(grep.map(|grep| ("grep", grep)));
            output.data(&session.get("console", query, READ_WITHIN)?, console);
        }
        BrowserCommand::Network {
            failed,
            grep,
            method,
            since,
            limit,
            extensions,
        } => {
            let mut query = vec![("limit", limit.to_string())];
            if extensions {
                query.push(("extensions", "true".to_string()));
            }
            if failed {
                query.push(("failed", "true".to_string()));
            }
            query.extend(grep.map(|grep| ("url", grep)));
            query.extend(method.map(|method| ("method", method)));
            query.extend(since.map(|since| ("after", since)));
            output.data(&session.get("network", query, READ_WITHIN)?, network);
        }
        BrowserCommand::Request { id, headers, body } => {
            let path = format!("network/{}", crate::api::segment(&id));
            let mut request = session.get(&path, vec![], READ_WITHIN)?;
            if body {
                let (bodies, _) = session.command("body", json!({ "request": id }))?;
                request["request_body"] = bodies["request_body"].clone();
                request["response_body"] = bodies["response_body"].clone();
            }
            if !headers {
                for key in ["request_headers", "response_headers"] {
                    request.as_object_mut().map(|fields| fields.remove(key));
                }
            }
            output.data(&request, self::request);
        }
        BrowserCommand::Frames { id, since, limit } => {
            let path = format!("network/{}/frames", crate::api::segment(&id));
            let mut query = vec![("limit", limit.to_string())];
            query.extend(since.map(|since| ("after", since)));
            output.data(&session.get(&path, query, READ_WITHIN)?, frames);
        }
        BrowserCommand::Dom {
            selector,
            depth,
            html,
            a11y,
            out,
            width,
        } => {
            let mut params =
                json!({ "selector": selector, "depth": depth, "html": html, "a11y": a11y });
            if let Some(width) = width {
                params["width"] = json!(width);
            }
            let Some(out) = out else {
                output.data(&session.command("dom", params)?.0, |answer| {
                    at_width(answer) + &dom(answer)
                });
                return Ok(0);
            };
            params["full"] = json!(true);
            let mut answer = session.command("dom", params)?.0;
            let html = answer["html"].take();
            save(&mut answer, text(&html), out)?;
            output.data(&answer, |answer| {
                matched(answer) + &saved(answer, "The HTML")
            });
        }
        BrowserCommand::Styles {
            selector,
            property,
            width,
        } => {
            let mut params = json!({ "selector": selector });
            if !property.is_empty() {
                params["properties"] = json!(property);
            }
            if let Some(width) = width {
                params["width"] = json!(width);
            }
            output.data(&session.command("styles", params)?.0, |answer| {
                at_width(answer) + &styles(answer)
            });
        }
        BrowserCommand::A11y { selector, limit } => {
            let mut params = json!({});
            if let Some(selector) = selector {
                params["selector"] = json!(selector);
            }
            if let Some(limit) = limit {
                params["limit"] = json!(limit);
            }
            output.data(&session.command("a11y", params)?.0, a11y);
        }
        BrowserCommand::Replay { last, out } => {
            let mut params = json!({});
            if let Some(ms) = last {
                params["last_ms"] = json!(ms);
            }
            let (mut replay, _) = session.command("replay", params)?;
            save_shots(&mut replay, out)?;
            let (from, to) = (
                replay["from"].as_i64().unwrap_or(0),
                replay["to"].as_i64().unwrap_or(i64::MAX),
            );
            let within = |entry: &&Value| {
                entry["at"]
                    .as_i64()
                    .is_some_and(|at| at >= from && at <= to)
            };
            let console = session.get(
                "console",
                vec![
                    ("limit", "500".to_string()),
                    ("level", "error,warn".to_string()),
                ],
                READ_WITHIN,
            )?;
            let failed = session.get(
                "network",
                vec![("limit", "500".to_string()), ("failed", "true".to_string())],
                READ_WITHIN,
            )?;
            let pick = |listed: &Value, key: &str| -> Vec<Value> {
                listed[key]
                    .as_array()
                    .map(|all| all.iter().filter(within).cloned().collect())
                    .unwrap_or_default()
            };
            replay["console"] = json!(pick(&console, "entries"));
            replay["requests"] = json!(
                pick(&failed, "requests")
                    .into_iter()
                    .filter(|r| r.get("marker").is_none())
                    .collect::<Vec<_>>()
            );
            replay["tab"] = console["tab"].clone();
            output.data(&replay, replay_text);
        }
        BrowserCommand::Source { selector, debugger } => {
            let mut params = json!({ "selector": selector });
            if debugger {
                params["debugger"] = json!(true);
            }
            output.data(&session.command("source", params)?.0, source);
        }
        BrowserCommand::Storage { kind, grep, limit } => {
            let mut params = json!({});
            if !kind.is_empty() {
                params["kind"] = json!(kind);
            }
            if let Some(grep) = grep {
                params["grep"] = json!(grep);
            }
            if let Some(limit) = limit {
                params["limit"] = json!(limit);
            }
            output.data(&session.command("storage", params)?.0, storage);
        }
        BrowserCommand::Screenshot {
            selector,
            full_page,
            width,
            scheme,
            out,
        } => {
            // each width in each scheme, or the page as the tab shows it
            let widths: Vec<Option<u32>> = if width.is_empty() {
                vec![None]
            } else {
                width.into_iter().map(Some).collect()
            };
            let schemes: Vec<Option<ColorScheme>> = if scheme.is_empty() {
                vec![None]
            } else {
                scheme.into_iter().map(Some).collect()
            };
            let shots: Vec<(Option<u32>, Option<ColorScheme>)> = widths
                .iter()
                .flat_map(|w| schemes.iter().map(move |s| (*w, *s)))
                .collect();
            let several = shots.len() > 1;
            if several {
                std::fs::create_dir_all(&out)
                    .with_context(|| format!("creating {}", out.display()))?;
            }
            let mut all = Vec::new();
            for (width, scheme) in shots {
                let params = json!({
                    "selector": selector,
                    "full_page": full_page,
                    "width": width,
                    "scheme": scheme.map(ColorScheme::as_str),
                });
                let file = if several {
                    let name: Vec<String> = [
                        width.map(|w| w.to_string()),
                        scheme.map(|s| s.as_str().to_string()),
                    ]
                    .into_iter()
                    .flatten()
                    .collect();
                    out.join(format!("{}.png", name.join("-")))
                } else {
                    out.clone()
                };
                let (mut taken, png) = session.command("screenshot", params)?;
                let png = png.context("the app answered without the screenshot")?;
                std::fs::write(&file, png)
                    .with_context(|| format!("writing {}", file.display()))?;
                let path = std::path::absolute(&file).unwrap_or(file);
                taken["path"] = json!(path.display().to_string());
                all.push(taken);
            }
            if several {
                output.data(&Value::Array(all), |all| {
                    all.as_array()
                        .into_iter()
                        .flatten()
                        .map(screenshot)
                        .collect()
                });
            } else {
                output.data(&all[0], screenshot);
            }
        }
        BrowserCommand::Reload { hard, wait } => {
            let params = json!({ "hard": hard, "wait": wait });
            output.data(&session.command("reload", params)?.0, reload);
        }
        BrowserCommand::Wait {
            selector,
            text,
            visible,
            gone,
            timeout,
        } => return wait_in_page(&session, selector, text, visible, gone, timeout, output),
        BrowserCommand::Open { address } => {
            let answer = session.command("open", json!({ "url": address }))?.0;
            output.data(&answer, |a: &Value| {
                format!(
                    "Opened tab {tab} at {url}. It is shared with this session, with actions \
                     allowed and {capture} capture: pass --tab {tab} to the other commands, and \
                     close it with pinrail browser close --tab {tab} when you are done.\n",
                    tab = a["tab"],
                    url = text(&a["url"]),
                    capture = text(&a["capture"]),
                )
            });
        }
        BrowserCommand::Capture { mode } => {
            let full = matches!(mode, CaptureMode::Full);
            let answer = session.command("capture", json!({ "full": full }))?.0;
            output.data(&answer, |a: &Value| {
                format!(
                    "Tab {} now uses {} capture.\n",
                    a["tab"],
                    text(&a["capture"])
                )
            });
        }
        BrowserCommand::Throttle { network, cpu, off } => {
            let params = if off {
                json!({})
            } else {
                json!({ "network": network.map(Network::name), "cpu": cpu })
            };
            let answer = session.command("throttle", params)?.0;
            output.data(&answer, throttled);
        }
        BrowserCommand::Close => {
            let answer = session.command("close", json!({}))?.0;
            output.data(&answer, |a: &Value| format!("Closed tab {}.\n", a["tab"]));
        }
        BrowserCommand::Navigate { address } => {
            let answer = session.command("navigate", json!({ "url": address }))?.0;
            output.data(&answer, |a: &Value| {
                let loaded = if a["loaded"] == true {
                    ""
                } else {
                    ", still loading"
                };
                format!("Opened {}{loaded}.\n", text(&a["navigated"]))
            });
        }
        BrowserCommand::Click {
            selector,
            button,
            double,
            count,
            modifiers,
        } => {
            let mut params = json!({ "selector": selector });
            if !matches!(button, MouseButton::Left) {
                params["button"] = json!(button.as_str());
            }
            if double {
                params["double"] = json!(true);
            } else if let Some(clicks) = count {
                params["count"] = json!(clicks);
            }
            if !modifiers.is_empty() {
                params["modifiers"] = json!(modifiers);
            }
            output.data(&session.command("click", params)?.0, clicked);
        }
        BrowserCommand::Hover { selector } => {
            let params = json!({ "selector": selector });
            output.data(&session.command("hover", params)?.0, hovered);
        }
        BrowserCommand::Scroll { selector, by, to } => {
            let mut params = json!({});
            if let Some(selector) = selector {
                params["selector"] = json!(selector);
            }
            if let Some(by) = by {
                params["by"] = json!(by);
            }
            if let Some(to) = to {
                params["to"] = json!(match to {
                    ScrollEnd::Top => "top",
                    ScrollEnd::Bottom => "bottom",
                });
            }
            output.data(&session.command("scroll", params)?.0, scrolled);
        }
        BrowserCommand::Type {
            selector,
            text,
            clear,
            submit,
        } => {
            let mut params = json!({ "selector": selector, "text": text });
            if clear {
                params["clear"] = json!(true);
            }
            if submit {
                params["submit"] = json!(true);
            }
            output.data(&session.command("type", params)?.0, typed);
        }
        BrowserCommand::Press { key, selector } => {
            let mut params = json!({ "key": key });
            if let Some(selector) = selector {
                params["selector"] = json!(selector);
            }
            output.data(&session.command("press", params)?.0, pressed);
        }
        BrowserCommand::Select {
            selector,
            values,
            by,
        } => {
            let mut params = json!({ "selector": selector, "values": values });
            if let Some(by) = by {
                params["by"] = json!(by.as_str());
            }
            output.data(&session.command("select", params)?.0, selected);
        }
        BrowserCommand::Upload { selector, files } => {
            let mut resolved = Vec::with_capacity(files.len());
            for path in &files {
                let abs = std::path::absolute(path)
                    .with_context(|| format!("resolving {}", path.display()))?;
                if !abs.is_file() {
                    anyhow::bail!("{} is not an existing file", path.display());
                }
                resolved.push(abs.display().to_string());
            }
            let params = json!({ "selector": selector, "files": resolved });
            let answer = match session.command("upload", params.clone()) {
                Err(e) if needs_files(&e) => {
                    session.command("upload", with_content(client, &files, params)?)?
                }
                answered => answered?,
            };
            output.data(&answer.0, uploaded);
        }
        BrowserCommand::Drag {
            source,
            target,
            steps,
        } => {
            let mut params = json!({ "source": source, "target": target });
            if let Some(steps) = steps {
                params["steps"] = json!(steps);
            }
            output.data(&session.command("drag", params)?.0, dragged);
        }
        BrowserCommand::Dialog { action, text } => {
            if action == DialogAction::Dismiss && text.is_some() {
                anyhow::bail!("--text applies only when accepting a prompt dialog");
            }
            let mut params = json!({ "action": action.as_str() });
            if let Some(text) = text {
                params["text"] = json!(text);
            }
            output.data(&session.command("dialog", params)?.0, dialog_handled);
        }
        BrowserCommand::Eval {
            expression,
            file,
            out,
            width,
        } => {
            let expression = match (expression, file) {
                (_, Some(path)) => std::fs::read_to_string(&path)
                    .with_context(|| format!("reading {}", path.display()))?,
                (Some(text), None) if text == "-" => {
                    std::io::read_to_string(std::io::stdin()).context("reading stdin")?
                }
                (Some(text), None) => text,
                (None, None) => unreachable!("clap requires the expression or --file"),
            };
            let mut params = json!({ "expression": expression });
            if let Some(width) = width {
                params["width"] = json!(width);
            }
            let Some(out) = out else {
                output.data(&session.command("eval", params)?.0, |answer| {
                    at_width(answer) + &evaluated(answer)
                });
                return Ok(0);
            };
            params["full"] = json!(true);
            let mut answer = session.command("eval", params)?.0;
            if answer.get("threw").is_some() {
                output.data(&answer, evaluated);
                return Ok(0);
            }
            let value = answer["text"].take();
            save(&mut answer, text(&value), out)?;
            output.data(&answer, |answer| saved(answer, "The value"));
        }
        BrowserCommand::Recording { number } => {
            let query = number
                .map(|n| vec![("number", n.to_string())])
                .unwrap_or_default();
            // a recording is the session's, whatever tab is shared
            let mut recording = session.client.browser_get(
                &session.agent,
                &session.id,
                "recordings",
                &query,
                READ_WITHIN,
            )?;
            let tab = vec![("tab", recording["tab_id"].to_string())];
            let read = |rest: &str, mut query: Vec<(&'static str, String)>| {
                query.extend(tab.clone());
                session
                    .client
                    .browser_get(&session.agent, &session.id, rest, &query, READ_WITHIN)
                    .ok()
            };
            let console = read(
                "console",
                vec![
                    ("limit", "500".to_string()),
                    ("level", "error,warn".to_string()),
                ],
            );
            let failed = read(
                "network",
                vec![("limit", "500".to_string()), ("failed", "true".to_string())],
            );
            if let (Some(console), Some(failed)) = (console, failed) {
                let (from, to) = (
                    recording["started_at"].as_i64().unwrap_or(0),
                    recording["ended_at"].as_i64().unwrap_or(i64::MAX),
                );
                let within = |entry: &&Value| {
                    entry["at"]
                        .as_i64()
                        .is_some_and(|at| at >= from && at <= to)
                };
                let pick = |listed: &Value, key: &str| -> Vec<Value> {
                    listed[key]
                        .as_array()
                        .map(|all| all.iter().filter(within).cloned().collect())
                        .unwrap_or_default()
                };
                recording["console"] = json!(pick(&console, "entries"));
                recording["requests"] = json!(
                    pick(&failed, "requests")
                        .into_iter()
                        .filter(|r| r.get("marker").is_none())
                        .collect::<Vec<_>>()
                );
                recording["tab"] = console["tab"].clone();
                recording["shared"] = json!(true);
            } else {
                recording["tab"] = recording["page"].clone();
            }
            output.data(&recording, recording_text);
        }
        BrowserCommand::Picks { all, number } => {
            // a number names one pick of the session, which an earlier message may have sent
            let query = if all || number.is_some() {
                vec![("all", "true".to_string())]
            } else {
                vec![]
            };
            // the picks are the session's, whatever tab is shared
            let mut listed = session.client.browser_get(
                &session.agent,
                &session.id,
                "picks",
                &query,
                READ_WITHIN,
            )?;
            if let (Some(number), Some(picks)) = (number, listed["picks"].as_array_mut()) {
                picks.retain(|p| p["number"].as_u64() == Some(number));
            }
            output.data(&listed, picks);
        }
    }
    Ok(0)
}

/// Writes `content` to the file `out`, and adds its absolute path to the
/// answer.
fn save(answer: &mut Value, content: &str, out: PathBuf) -> Result<()> {
    std::fs::write(&out, content).with_context(|| format!("writing {}", out.display()))?;
    let path = std::path::absolute(&out).unwrap_or(out);
    answer["path"] = json!(path.display().to_string());
    answer["saved"] = json!(content.chars().count());
    Ok(())
}

/// Where `what` was saved, and how much of it when it was cut.
fn saved(answer: &Value, what: &str) -> String {
    let path = text(&answer["path"]);
    let length = answer["length"].as_u64().unwrap_or(0);
    if answer["cut"] == true {
        let kept = answer["saved"].as_u64().unwrap_or(0);
        format!(
            "{what} has {length} characters, too many for one answer: the first {kept} are \
             saved to {path}.\n"
        )
    } else {
        format!("{what} is saved to {path} ({length} characters).\n")
    }
}

/// What an evaluation gave: its value as JSON, or what it threw.
fn evaluated(answer: &Value) -> String {
    if let Some(thrown) = answer["threw"].as_str() {
        return format!("The expression threw:\n{thrown}\n");
    }
    if answer["cut"] == true {
        return format!(
            "{}… (cut at 64 KB; save all of it with --out)\n",
            text(&answer["json"])
        );
    }
    format!(
        "{}\n",
        serde_json::to_string_pretty(&answer["value"]).unwrap_or_default()
    )
}

/// The picks the person sent, each in full, grouped by page when they span several tabs or pages.
fn picks(listed: &Value) -> String {
    let Some(picks) = listed["picks"].as_array().filter(|p| !p.is_empty()) else {
        return "The person has sent no picks to this session. They pick elements with the \
                Pinrail browser extension.\n"
            .to_string();
    };
    type PageKey<'a> = (&'a str, Option<i64>);
    let mut groups: Vec<(PageKey<'_>, Vec<&Value>)> = Vec::new();
    for pick in picks {
        let key = (text(&pick["page"]["url"]), pick["tab_id"].as_i64());
        if let Some((_, list)) = groups.iter_mut().find(|(k, _)| *k == key) {
            list.push(pick);
        } else {
            groups.push((key, vec![pick]));
        }
    }
    let multi_page = groups.len() > 1;
    let mut out = if multi_page {
        format!(
            "{} across {}:\n",
            plural(picks.len(), "pick", "picks"),
            plural(groups.len(), "page", "pages")
        )
    } else {
        let tab = picks[0]["tab_id"]
            .as_i64()
            .map(|id| format!(", tab {id}"))
            .unwrap_or_default();
        format!(
            "{} on {}{tab}:\n",
            plural(picks.len(), "pick", "picks"),
            page(&picks[0]["page"])
        )
    };
    if let Some(dropped) = listed["dropped"].as_u64().filter(|n| *n > 0) {
        out.push_str(&format!(
            "{dropped} older picks were dropped: Pinrail keeps the last 50 of a session.\n"
        ));
    }
    let size = |r: &Value| {
        format!(
            "{}×{} at ({}, {})",
            r["width"].as_f64().unwrap_or(0.0).round(),
            r["height"].as_f64().unwrap_or(0.0).round(),
            r["x"].as_f64().unwrap_or(0.0).round(),
            r["y"].as_f64().unwrap_or(0.0).round()
        )
    };
    for ((_, tab_id), group) in groups {
        if multi_page {
            let tab = tab_id.map(|id| format!(", tab {id}")).unwrap_or_default();
            out.push_str(&format!("\nOn {}{tab}:\n", page(&group[0]["page"])));
        }
        for pick in group {
            out.push('\n');
            let number = pick["number"].as_u64().unwrap_or(0);
            if pick["kind"] == "region" {
                let around: Vec<&str> = pick["elements"]
                    .as_array()
                    .map(|e| e.iter().map(|e| text(&e["selector"])).collect())
                    .unwrap_or_default();
                out.push_str(&format!("{number}. Region {}", size(&pick["rect"])));
                if !around.is_empty() {
                    out.push_str(&format!(", around {}", around.join(", ")));
                }
                out.push('\n');
            } else {
                out.push_str(&format!("{number}. {}\n", text(&pick["selector"])));
            }
            let line = |out: &mut String, label: &str, value: String| {
                if !value.is_empty() {
                    out.push_str(&format!("   {label}{value}\n"));
                }
            };
            line(
                &mut out,
                "The person said: ",
                text(&pick["comment"]).to_string(),
            );
            if pick["kind"] == "element" {
                let classes: Vec<&str> = pick["classes"]
                    .as_array()
                    .map(|c| c.iter().map(text).collect())
                    .unwrap_or_default();
                let mut tag = format!("<{}", text(&pick["tag"]));
                if !classes.is_empty() {
                    tag.push_str(&format!(" class=\"{}\"", classes.join(" ")));
                }
                tag.push('>');
                if !text(&pick["text"]).is_empty() {
                    tag.push_str(&format!(" \"{}\"", text(&pick["text"])));
                }
                line(&mut out, "", format!("{tag}, {}", size(&pick["rect"])));
                let c = &pick["component"];
                if c.is_object() {
                    let names: Vec<&str> = c["names"]
                        .as_array()
                        .map(|n| n.iter().map(text).collect())
                        .unwrap_or_default();
                    let mut what = names.join(" in ");
                    if let Some(file) = c["file"].as_str() {
                        let mut place = file.to_string();
                        if let Some(l) = c["line"].as_u64() {
                            place.push_str(&format!(":{l}"));
                            if let Some(col) = c["column"].as_u64() {
                                place.push_str(&format!(":{col}"));
                            }
                        }
                        what = if what.is_empty() {
                            place
                        } else {
                            format!("{what}, {place}")
                        };
                    }
                    if let Some(used) = caller(&c["caller"]) {
                        what.push_str(&format!(", used at {used}"));
                    }
                    line(&mut out, "Component: ", what);
                }
                let styles: Vec<String> = pick["styles"]
                    .as_object()
                    .map(|s| s.iter().map(|(k, v)| format!("{k}: {}", text(v))).collect())
                    .unwrap_or_default();
                line(&mut out, "Styles: ", styles.join("; "));
                line(&mut out, "HTML: ", text(&pick["html"]).to_string());
            }
            line(
                &mut out,
                "Screenshot as sent: ",
                text(&pick["screenshot"]).to_string(),
            );
            let checked = &pick["checked"];
            if checked["lost"] == true {
                line(
                    &mut out,
                    "Checked again: ",
                    "the selector matches nothing on the page".to_string(),
                );
            } else {
                line(
                    &mut out,
                    "Checked again: ",
                    text(&checked["screenshot"]).to_string(),
                );
            }
        }
    }
    out.push_str(
        "\nThe person may have changed the page since: pinrail browser dom <selector> shows it now.\n",
    );
    out
}

/// Waits until a console message after the cursor contains `text`, asking
/// the app again each time its own wait ends, for `timeout` seconds.
fn wait_for(
    session: &Session,
    text: &str,
    since: Option<String>,
    timeout: u64,
    output: Output,
) -> Result<u8> {
    let until = Instant::now() + Duration::from_secs(timeout);
    let mut after = since;
    loop {
        // whole seconds, rounded up, so the last second is one request
        let left = until.saturating_duration_since(Instant::now());
        let seconds = left.as_secs() + u64::from(left.subsec_nanos() > 0);
        let mut query = vec![
            ("wait_for", text.to_string()),
            ("timeout", seconds.min(Client::POLL_SECS).to_string()),
        ];
        query.extend(after.clone().map(|after| ("after", after)));
        let waited = session.get("console", query, WAIT_WITHIN)?;
        if waited["matched"] == true {
            output.data(&waited, console);
            return Ok(0);
        }
        after = waited["cursor"].as_str().map(str::to_string);
        if Instant::now() >= until {
            eprintln!("pinrail: no console message contained {text:?} within {timeout} seconds");
            output.data(&waited, console);
            return Ok(crate::EXIT_TIMEOUT);
        }
    }
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

/// The origin of an address, such as `http://localhost:5173`.
fn origin(url: &str) -> Option<&str> {
    let after = url.find("://")? + 3;
    let end = url[after..].find('/').map_or(url.len(), |at| after + at);
    Some(&url[..end])
}

/// Text with the addresses on the page's own origin shortened to their
/// paths.
fn shorten(text: &str, tab: &Value) -> String {
    match origin(self::text(&tab["url"])) {
        Some(origin) => text.replace(&format!("{origin}/"), "/"),
        None => text.to_string(),
    }
}

/// The page a listing is of: its title and its address.
fn page(tab: &Value) -> String {
    match text(&tab["title"]) {
        "" => text(&tab["url"]).to_string(),
        title => format!("{title} ({})", text(&tab["url"])),
    }
}

fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

/// What a listing left out, said above it.
fn left_out(listed: &Value, what: &str, kept: &str) -> String {
    let mut notes = String::new();
    if let Some(earlier) = listed["earlier"].as_u64().filter(|n| *n > 0) {
        notes.push_str(&format!(
            "{earlier} earlier {what} are not shown; --limit prints more.\n"
        ));
    }
    if let Some(dropped) = listed["dropped"].as_u64().filter(|n| *n > 0) {
        notes.push_str(&format!(
            "{dropped} older {what} were dropped: Pinrail keeps the last {kept} of a tab.\n"
        ));
    }
    if let Some(hidden) = listed["from_extensions"].as_u64().filter(|n| *n > 0) {
        notes.push_str(&format!(
            "{hidden} {what} of the browser's other extensions are left out; --extensions shows them.\n"
        ));
    }
    notes
}

fn tabs(answer: &Value) -> String {
    let Some(tabs) = answer["tabs"].as_array().filter(|tabs| !tabs.is_empty()) else {
        return "No tab is shared with this session. Ask the person to share one from the \
                Pinrail side panel in their browser.\n"
            .to_string();
    };
    let mut out = format!(
        "{} shared with this session:\n",
        plural(tabs.len(), "tab is", "tabs are")
    );
    for tab in tabs {
        let capture = if tab["capture"] == "full" {
            "full capture"
        } else {
            "light capture"
        };
        let state = if tab["state"] == "paused" {
            "paused: the tab moved to another site".to_string()
        } else if tab["connected"] == false {
            "the browser is not connected".to_string()
        } else if tab["actions"] == true {
            format!("actions allowed, {capture}")
        } else {
            format!("read only, {capture}")
        };
        let state = match tab["browser"].as_str() {
            Some(browser) => format!("{state}, in {browser}"),
            None => state,
        };
        out.push_str(&format!(
            "- {}  {}  {}  ({state})\n",
            text(&tab["id"]),
            text(&tab["title"]),
            text(&tab["url"]),
        ));
    }
    out
}

/// Where a console entry came from, as `file:line:column`.
fn location(entry: &Value) -> Option<String> {
    let url = entry["url"].as_str()?;
    Some(match (entry["line"].as_u64(), entry["column"].as_u64()) {
        (Some(line), Some(column)) => format!("{url}:{line}:{column}"),
        (Some(line), None) => format!("{url}:{line}"),
        _ => url.to_string(),
    })
}

/// How many frames of a stack trace a listing prints.
const STACK_SHOWN: usize = 5;

/// The console entries, one per line, with repeats counted.
fn console_lines(entries: &[Value], tab: &Value) -> String {
    let mut out = String::new();
    let mut at = 0;
    while at < entries.len() {
        let entry = &entries[at];
        let same = |other: &Value| {
            ["kind", "level", "text", "url", "line", "column"]
                .iter()
                .all(|key| other[key] == entry[key])
        };
        let repeats = entries[at..].iter().take_while(|e| same(e)).count();
        at += repeats;
        let message = shorten(text(&entry["text"]), tab);
        if matches!(text(&entry["kind"]), "navigation" | "load") {
            out.push_str(&format!("-- {message} --\n"));
            continue;
        }
        let mut lines = message.lines();
        let times = if repeats > 1 {
            format!(" ×{repeats}")
        } else {
            String::new()
        };
        out.push_str(&format!(
            "- {}{times}  {}",
            text(&entry["level"]),
            lines.next().unwrap_or_default()
        ));
        if entry["cut"] == true {
            out.push_str(" … (cut at 8 KB)");
        }
        if let Some(location) = location(entry) {
            out.push_str(&format!("  ({})", shorten(&location, tab)));
        }
        out.push('\n');
        for line in lines {
            out.push_str(&format!("    {line}\n"));
        }
        let frames = entry["stack"].as_array().map(Vec::as_slice).unwrap_or(&[]);
        for frame in frames.iter().take(STACK_SHOWN) {
            let function = match text(&frame["function"]) {
                "" => "(anonymous)",
                function => function,
            };
            let place = location(frame).unwrap_or_default();
            out.push_str(&format!("    at {function} ({})\n", shorten(&place, tab)));
        }
        if frames.len() > STACK_SHOWN {
            out.push_str(&format!(
                "    … {} more frames; --json has them all\n",
                frames.len() - STACK_SHOWN
            ));
        }
    }
    out
}

fn console(listed: &Value) -> String {
    let entries = listed["entries"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let tab = &listed["tab"];
    let mut out = match listed.get("matched") {
        Some(Value::Bool(true)) => format!("A console message of {} matched:\n", page(tab)),
        Some(_) => format!("No console message of {} matched.\n", page(tab)),
        None if entries.is_empty() => format!("No console messages from {}.\n", page(tab)),
        None => format!(
            "{} from {}:\n",
            plural(entries.len(), "console message", "console messages"),
            page(tab)
        ),
    };
    out.push_str(&left_out(listed, "messages", "2,000"));
    out.push_str(&console_lines(entries, tab));
    if listed["more"] == true {
        out.push_str("More messages follow.\n");
    }
    out.push_str(&format!(
        "Next: pinrail browser console --since {}\n",
        text(&listed["cursor"])
    ));
    out
}

/// A size in bytes, as `512 B`, `2.0 kB` or `1.3 MB`.
fn size(bytes: u64) -> String {
    match bytes {
        0..1_000 => format!("{bytes} B"),
        1_000..1_000_000 => format!("{:.1} kB", bytes as f64 / 1_000.0),
        _ => format!("{:.1} MB", bytes as f64 / 1_000_000.0),
    }
}

/// How a request was answered: its status, why it failed, or that it has
/// not been answered yet.
fn outcome(request: &Value) -> String {
    match (request["status"].as_u64(), request["failed"].as_str()) {
        // answered, and then cut short
        (Some(status), Some(failed)) => format!("{status} ({failed})"),
        (Some(status), None) => status.to_string(),
        (None, Some(failed)) => format!("failed: {failed}"),
        (None, None) => "pending".to_string(),
    }
}

/// A request on one line: its id, method, address, outcome, type, size and
/// duration.
fn request_line(request: &Value, tab: &Value) -> String {
    let mut line = format!(
        "- {}  {}  {}  {}  {}",
        text(&request["id"]),
        text(&request["method"]),
        shorten(text(&request["url"]), tab),
        outcome(request),
        text(&request["type"]),
    );
    if let Some(bytes) = request["size"].as_u64() {
        line.push_str(&format!("  {}", size(bytes)));
    }
    if let Some(ms) = request["duration_ms"].as_u64() {
        line.push_str(&format!("  {ms} ms"));
    }
    line.push('\n');
    line
}

fn network(listed: &Value) -> String {
    let requests = listed["requests"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let tab = &listed["tab"];
    let count = requests
        .iter()
        .filter(|r| r.get("marker").is_none())
        .count();
    let mut out = if count == 0 {
        format!("No requests from {}.\n", page(tab))
    } else {
        format!(
            "{} from {}:\n",
            plural(count, "request", "requests"),
            page(tab)
        )
    };
    out.push_str(&left_out(listed, "requests", "1,000"));
    for request in requests {
        if let Some(marker) = request["marker"].as_str() {
            match marker {
                "navigation" => out.push_str(&format!(
                    "-- Navigated to {} --\n",
                    shorten(text(&request["url"]), tab)
                )),
                _ => out.push_str("-- The page finished loading --\n"),
            }
            continue;
        }
        out.push_str(&request_line(request, tab));
    }
    if listed["more"] == true {
        out.push_str("More requests follow.\n");
    }
    out.push_str(&format!(
        "Next: pinrail browser network --since {}\n",
        text(&listed["cursor"])
    ));
    out
}

fn headers(title: &str, headers: &Value) -> String {
    let Some(headers) = headers.as_object() else {
        return String::new();
    };
    let mut out = format!("\n{title}:\n");
    for (name, value) in headers {
        out.push_str(&format!("  {name}: {}\n", text(value)));
    }
    out
}

/// A body in a fence longer than any run of backticks inside it.
fn body(title: &str, body: &Value) -> String {
    if let Some(why) = body["unavailable"].as_str() {
        return format!("\n{title}: the browser no longer holds it ({why}).\n");
    }
    if body["binary"] == true {
        let bytes = body["bytes"].as_u64().unwrap_or(0);
        return format!("\n{title}: {} that are not text.\n", size(bytes));
    }
    let Some(content) = body["text"].as_str() else {
        return String::new();
    };
    let mut longest = 0;
    let mut run = 0;
    for c in content.chars() {
        run = if c == '`' { run + 1 } else { 0 };
        longest = longest.max(run);
    }
    let fence = "`".repeat(longest.max(2) + 1);
    let cut = if body["cut"] == true {
        format!(
            " (the first 256 KB of {} characters)",
            body["length"].as_u64().unwrap_or(0)
        )
    } else {
        String::new()
    };
    format!("\n{title}{cut}:\n\n{fence}\n{content}\n{fence}\n")
}

fn request(request: &Value) -> String {
    let mut out = format!(
        "{}  {} {}\n",
        text(&request["id"]),
        text(&request["method"]),
        text(&request["url"])
    );
    let status = match text(&request["status_text"]) {
        "" => outcome(request),
        said => format!("{} {said}", outcome(request)),
    };
    out.push_str(&format!("Status: {status}\n"));
    let mut facts = Vec::new();
    for (label, key) in [
        ("Type", "type"),
        ("Content type", "mime"),
        ("Protocol", "protocol"),
    ] {
        if let Some(value) = request[key].as_str().filter(|v| !v.is_empty()) {
            facts.push(format!("{label}: {value}"));
        }
    }
    if let Some(bytes) = request["size"].as_u64() {
        facts.push(format!("Size: {}", size(bytes)));
    }
    if let Some(ms) = request["duration_ms"].as_u64() {
        facts.push(format!("Duration: {ms} ms"));
    }
    if request["from_cache"] == true {
        facts.push("From the browser's cache".to_string());
    }
    for fact in facts {
        out.push_str(&fact);
        out.push('\n');
    }
    for redirect in request["redirects"].as_array().into_iter().flatten() {
        out.push_str(&format!(
            "Redirected from: {} ({})\n",
            text(&redirect["url"]),
            redirect["status"]
        ));
    }
    out.push_str(&headers("Request headers", &request["request_headers"]));
    out.push_str(&headers("Response headers", &request["response_headers"]));
    out.push_str(&body("Request body", &request["request_body"]));
    out.push_str(&body("Response body", &request["response_body"]));
    out
}

/// A WebSocket's messages, a line each: its number, direction, time and
/// text, or the size of binary data.
fn frames(listed: &Value) -> String {
    let frames = listed["frames"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let socket = &listed["request"];
    let name = format!("{} {}", text(&socket["id"]), text(&socket["url"]));
    let mut out = if frames.is_empty() {
        format!("No messages of {name}.\n")
    } else {
        format!(
            "{} of {name}:\n",
            plural(frames.len(), "message", "messages")
        )
    };
    if frames.is_empty() && listed["capture"] == "light" {
        out.push_str(
            "Pinrail keeps a WebSocket's messages in full capture only: the person turns it on for the tab in the Pinrail side panel.\n",
        );
    }
    out.push_str(&left_out(listed, "messages", "200"));
    for frame in frames {
        let direction = if frame["direction"] == "sent" {
            "sent    "
        } else {
            "received"
        };
        let at = frame["at"]
            .as_i64()
            .and_then(chrono::DateTime::from_timestamp_millis)
            .map(|at| {
                at.with_timezone(&chrono::Local)
                    .format("%H:%M:%S%.3f")
                    .to_string()
            })
            .unwrap_or_default();
        let content = match frame["text"].as_str() {
            Some(said) => {
                let mut said = said.replace('\n', "\n    ");
                if frame["cut"] == true {
                    said.push_str(&format!(
                        " … (the first 4 KB of {} characters)",
                        frame["length"].as_u64().unwrap_or(0)
                    ));
                }
                said
            }
            None => format!(
                "binary data, {}",
                size(frame["bytes"].as_u64().unwrap_or(0))
            ),
        };
        out.push_str(&format!(
            "- {}  {direction}  {at}  {content}\n",
            frame["seq"]
        ));
    }
    if listed["more"] == true {
        out.push_str("More messages follow.\n");
    }
    out.push_str(&format!(
        "Next: pinrail browser frames {} --since {}\n",
        text(&socket["id"]),
        text(&listed["cursor"])
    ));
    out
}

/// An element of an outline on one line: its tag with its id, classes and
/// telling attributes, and its own text.
fn element(node: &Value) -> String {
    let mut line = text(&node["tag"]).to_string();
    if let Some(id) = node["id"].as_str() {
        line.push_str(&format!("#{id}"));
    }
    for class in node["classes"].as_array().into_iter().flatten() {
        line.push_str(&format!(".{}", text(class)));
    }
    for (name, value) in node["attributes"].as_object().into_iter().flatten() {
        match text(value) {
            "" => line.push_str(&format!("[{name}]")),
            value => line.push_str(&format!("[{name}={value}]")),
        }
    }
    if let Some(own) = node["text"].as_str() {
        line.push_str(&format!(" \"{own}\""));
    }
    if let Some(more) = node["more"].as_u64() {
        let children = if more == 1 { "child" } else { "children" };
        line.push_str(&format!(" (+{more} {children} not shown)"));
    }
    line
}

fn outline(node: &Value, depth: usize, line: &dyn Fn(&Value) -> String, out: &mut String) {
    out.push_str(&format!("{}{}\n", "  ".repeat(depth), line(node)));
    for child in node["children"].as_array().into_iter().flatten() {
        outline(child, depth + 1, line, out);
    }
}

/// A node of the accessibility tree on one line: its role, its name, its
/// value and the states that are on.
fn accessible(node: &Value) -> String {
    let mut line = text(&node["role"]).to_string();
    if let Some(name) = node["name"].as_str() {
        line.push_str(&format!(" \"{name}\""));
    }
    if let Some(value) = node["value"].as_str() {
        line.push_str(&format!(" = {value}"));
    }
    let states: Vec<&str> = node["states"]
        .as_array()
        .into_iter()
        .flatten()
        .map(text)
        .collect();
    if !states.is_empty() {
        line.push_str(&format!(" ({})", states.join(", ")));
    }
    line
}

/// What a selector matched, said above what is printed of the element.
fn matched(answer: &Value) -> String {
    match answer["matches"].as_u64() {
        Some(matches) if matches > 1 => format!(
            "`{}` matches {matches} elements; this is the first.\n",
            text(&answer["selector"])
        ),
        _ => String::new(),
    }
}

fn dom(answer: &Value) -> String {
    let mut out = matched(answer);
    if let Some(html) = answer["html"].as_str() {
        out.push_str(html);
        out.push('\n');
        if answer["cut"] == true {
            out.push_str(&format!(
                "The HTML is cut at 64 KB of {} characters. Ask for an element inside it, or save \
                 all of it with --out.\n",
                answer["length"].as_u64().unwrap_or(0)
            ));
        }
        return out;
    }
    if let Some(tree) = answer.get("a11y") {
        for root in tree["roots"].as_array().into_iter().flatten() {
            outline(root, 0, &accessible, &mut out);
        }
        if tree["cut"] == true {
            out.push_str("The tree stops at 400 nodes. Ask for an element inside it.\n");
        }
        return out;
    }
    outline(&answer["root"], 0, &element, &mut out);
    let deeper: Vec<String> = answer["deeper"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|selector| format!("pinrail browser dom \"{}\"", text(selector)))
        .collect();
    if answer["cut"] == true {
        out.push_str("The outline stops at 400 elements.\n");
    }
    if !deeper.is_empty() {
        out.push_str(&format!("To go deeper: {}\n", deeper.join(", ")));
    }
    out
}

fn properties(properties: &Value, indent: &str) -> String {
    properties
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, value)| format!("{indent}{name}: {}\n", text(value)))
        .collect()
}

fn style_rules(rules: &[Value], out: &mut String) {
    for rule in rules {
        let selector = text(&rule["selector"]);
        let source = text(&rule["source"]);
        if selector.is_empty() {
            out.push_str(&format!(
                "- {source}\n{}",
                properties(&rule["properties"], "    ")
            ));
        } else {
            out.push_str(&format!(
                "- `{selector}`  {source}\n{}",
                properties(&rule["properties"], "    ")
            ));
        }
    }
}

fn styles(answer: &Value) -> String {
    let mut out = matched(answer);
    out.push_str(&format!(
        "Computed styles of `{}`:\n",
        text(&answer["selector"])
    ));
    let computed = properties(&answer["computed"], "  ");
    out.push_str(if computed.is_empty() {
        "  (none of the properties asked for)\n"
    } else {
        &computed
    });
    let rules = answer["rules"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let inline = properties(&answer["inline"], "    ");
    let inherited = answer["inherited"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    if rules.is_empty() && inline.is_empty() && inherited.is_empty() {
        out.push_str("\nNo rule of the page sets them.\n");
        return out;
    }
    if !rules.is_empty() || !inline.is_empty() {
        out.push_str("\nMatched rules, the later ones winning:\n");
        style_rules(rules, &mut out);
        if !inline.is_empty() {
            out.push_str(&format!("- the element's own style attribute\n{inline}"));
        }
    }
    if !inherited.is_empty() {
        out.push_str("\nInherited rules, the later ones winning:\n");
        style_rules(inherited, &mut out);
    }
    out
}

/// One problem of an accessibility check, with its elements.
fn a11y_problem(problem: &Value, out: &mut String) {
    let mut about = vec![text(&problem["rule"]).to_string()];
    about.extend(problem["impact"].as_str().map(str::to_string));
    let wcag: Vec<&str> = problem["wcag"]
        .as_array()
        .into_iter()
        .flatten()
        .map(text)
        .collect();
    about.push(if wcag.is_empty() {
        "best practice".to_string()
    } else {
        format!("WCAG {}", wcag.join(", "))
    });
    out.push_str(&format!(
        "\n- {} ({})\n  {}\n",
        text(&problem["summary"]),
        about.join("; "),
        text(&problem["help_url"])
    ));
    let elements = problem["elements"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    for element in elements {
        out.push_str(&format!("  - `{}`\n", text(&element["selector"])));
        let html = text(&element["html"]).replace('\n', " ");
        out.push_str(&format!("    {html}\n"));
        for line in text(&element["fix"]).lines().filter(|l| !l.is_empty()) {
            out.push_str(&format!("    {line}\n"));
        }
    }
    let count = problem["count"].as_u64().unwrap_or(0) as usize;
    if count > elements.len() {
        out.push_str(&format!(
            "  … showing {} of {count} elements; pass --limit for more.\n",
            elements.len()
        ));
    }
}

fn a11y(answer: &Value) -> String {
    let mut out = matched(answer);
    let of = match answer["selector"].as_str() {
        Some(selector) => format!("`{selector}`"),
        None => "the page".to_string(),
    };
    let list = |key: &str| answer[key].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let (problems, to_check) = (list("problems"), list("to_check"));
    if problems.is_empty() {
        out.push_str(&format!(
            "axe-core found no accessibility problems in {of}.\n"
        ));
    } else {
        out.push_str(&format!(
            "Accessibility problems in {of} ({}):\n",
            problems.len()
        ));
        for problem in problems {
            a11y_problem(problem, &mut out);
        }
    }
    if !to_check.is_empty() {
        out.push_str(&format!(
            "\nTo check yourself, as axe-core could not decide ({}):\n",
            to_check.len()
        ));
        for problem in to_check {
            a11y_problem(problem, &mut out);
        }
    }
    if let Some(frames) = answer["frames"].as_u64().filter(|frames| *frames > 0) {
        out.push_str(&format!(
            "\nThe content of {} was not checked.\n",
            plural(frames as usize, "frame", "frames")
        ));
    }
    out
}

fn source(answer: &Value) -> String {
    let mut out = matched(answer);
    let selector = text(&answer["selector"]);
    let component = &answer["component"];
    let listeners = answer["listeners"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if !component.is_object() {
        out.push_str(&format!(
            "No component or source file was found for `{selector}`.\n"
        ));
        listener_lines(listeners, &mut out);
        return out;
    }
    out.push_str(&format!("Component of `{selector}`:\n"));
    let names: Vec<&str> = component["names"]
        .as_array()
        .map(|n| n.iter().map(text).filter(|s| !s.is_empty()).collect())
        .unwrap_or_default();
    if !names.is_empty() {
        out.push_str(&format!("  Component: {}\n", names.join(" in ")));
    }
    if let Some(file) = component["file"].as_str().filter(|f| !f.is_empty()) {
        let mut place = file.to_string();
        if let Some(line) = component["line"].as_u64() {
            place.push_str(&format!(":{line}"));
            if let Some(col) = component["column"].as_u64() {
                place.push_str(&format!(":{col}"));
            }
        }
        out.push_str(&format!("  Source: {place}\n"));
    }
    if let Some(used) = caller(&component["caller"]) {
        out.push_str(&format!("  Used at: {used}\n"));
    }
    let framework = text(&component["framework"]);
    if !framework.is_empty() {
        out.push_str(&format!("  Framework: {framework}\n"));
    }
    listener_lines(listeners, &mut out);
    out
}

/// The element's event listeners, as the debugger found them.
fn listener_lines(listeners: &[Value], out: &mut String) {
    if listeners.is_empty() {
        return;
    }
    out.push_str("Event listeners:\n");
    for l in listeners {
        out.push_str(&format!(
            "  {}: {}:{}:{}\n",
            text(&l["type"]),
            text(&l["file"]),
            l["line"],
            l["column"]
        ));
    }
}

/// Where a component is used, as `file:line`, when its framework records it.
fn caller(caller: &Value) -> Option<String> {
    let file = caller["file"].as_str().filter(|f| !f.is_empty())?;
    Some(match caller["line"].as_u64() {
        Some(line) => format!("{file}:{line}"),
        None => file.to_string(),
    })
}

fn storage_value(entry: &Value) -> String {
    let raw = text(&entry["value"]).replace('\n', "\\n");
    if entry["cut"] == true {
        format!(
            "{raw}… ({} chars)",
            entry["length"].as_u64().unwrap_or(raw.len() as u64)
        )
    } else {
        raw
    }
}

fn storage_kv_section(title: &str, section: &Value, key_field: &str, out: &mut String) -> bool {
    let mut any_redacted = false;
    if let Some(error) = section["error"].as_str() {
        out.push_str(&format!("\n{title}: unavailable ({error})\n"));
        return false;
    }
    let entries = section["entries"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let total = section["total"].as_u64().unwrap_or(entries.len() as u64);
    if entries.is_empty() {
        out.push_str(&format!("\n{title} (0): none\n"));
        return false;
    }
    out.push_str(&format!("\n{title} ({total}):\n"));
    for entry in entries {
        if entry["redacted"] == true {
            any_redacted = true;
        }
        let mut flags = Vec::new();
        if entry["http_only"] == true {
            flags.push("HttpOnly".to_string());
        }
        if entry["secure"] == true {
            flags.push("Secure".to_string());
        }
        if let Some(same_site) = entry["same_site"].as_str().filter(|s| !s.is_empty()) {
            flags.push(format!("SameSite={same_site}"));
        }
        let suffix = if flags.is_empty() {
            String::new()
        } else {
            format!("  ({})", flags.join(", "))
        };
        out.push_str(&format!(
            "  {} = {}{suffix}\n",
            text(&entry[key_field]),
            storage_value(entry)
        ));
    }
    if section["more"] == true {
        let shown = entries.len() as u64;
        out.push_str(&format!(
            "  … showing {shown} of {total}; pass --grep or --limit to narrow.\n"
        ));
    }
    any_redacted
}

fn storage(answer: &Value) -> String {
    let origin = text(&answer["origin"]);
    let mut notes = Vec::new();
    if answer["redacted"] == true {
        notes.push("redacted");
    }
    if answer.get("cookies").is_some() && answer["http_only_included"] == false {
        notes.push("HttpOnly cookies need full capture");
    }
    let header_note = if notes.is_empty() {
        String::new()
    } else {
        format!(" ({})", notes.join("; "))
    };
    let mut out = if origin.is_empty() {
        format!("Storage{header_note}:\n")
    } else {
        format!("Storage of {origin}{header_note}:\n")
    };
    let mut any_redacted = false;
    if let Some(cookies) = answer.get("cookies") {
        any_redacted |= storage_kv_section("Cookies", cookies, "name", &mut out);
    }
    if let Some(local) = answer.get("local") {
        any_redacted |= storage_kv_section("localStorage", local, "key", &mut out);
    }
    if let Some(session) = answer.get("session") {
        any_redacted |= storage_kv_section("sessionStorage", session, "key", &mut out);
    }
    if let Some(idb) = answer.get("indexeddb") {
        if let Some(error) = idb["error"].as_str() {
            out.push_str(&format!("\nIndexedDB: unavailable ({error})\n"));
        } else {
            let dbs = idb["databases"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let total = idb["total"].as_u64().unwrap_or(dbs.len() as u64);
            if dbs.is_empty() {
                out.push_str("\nIndexedDB (0): none\n");
            } else {
                out.push_str(&format!("\nIndexedDB ({total}):\n"));
                for db in dbs {
                    let name = text(&db["name"]);
                    let version = db["version"]
                        .as_u64()
                        .map(|v| format!(" v{v}"))
                        .unwrap_or_default();
                    let stores: Vec<String> = db["stores"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|s| match s["count"].as_u64() {
                            Some(n) => format!("{} ({n})", text(&s["name"])),
                            None => text(&s["name"]).to_string(),
                        })
                        .collect();
                    if stores.is_empty() {
                        out.push_str(&format!("  {name}{version}: (no object stores)\n"));
                    } else {
                        out.push_str(&format!("  {name}{version}: {}\n", stores.join(", ")));
                    }
                }
                if idb["more"] == true {
                    out.push_str(&format!(
                        "  … showing {} of {total}; pass --grep or --limit to narrow.\n",
                        dbs.len()
                    ));
                }
            }
        }
    }
    if answer["redacted"] == true && any_redacted {
        out.push_str(
            "\nHidden values are [redacted]. Turn off \"Hide cookie and authorization headers\" (the crossed-out eye icon) in the side panel to show them.\n",
        );
    }
    out
}

fn screenshot(taken: &Value) -> String {
    let scaled = if taken["scaled_down"] == true {
        ", scaled down to stay under 4 MB"
    } else {
        ""
    };
    // the width and the scheme it was taken at, when it was asked for one
    let mut at = String::new();
    if let Some(width) = taken["screen_width"].as_u64() {
        at.push_str(&format!(", at {width} px wide"));
    }
    if let Some(scheme) = taken["scheme"].as_str() {
        at.push_str(&format!(
            "{} the {scheme} scheme",
            if at.is_empty() { ", in" } else { " in" }
        ));
    }
    let mut saved = format!(
        "Saved the screenshot to {} ({} × {} CSS pixels{at}{scaled}).\n",
        text(&taken["path"]),
        taken["width"],
        taken["height"],
    );
    if taken["cut"] == true {
        saved.push_str(
            "The element is taller than 16,000 CSS pixels, so the screenshot shows its top only.\n",
        );
    }
    if let Some(loading) = taken["images_loading"].as_u64() {
        saved.push_str(&format!(
            "{loading} {} of the element had not loaded after 3 seconds, so {} blank in the screenshot.\n",
            if loading == 1 { "image" } else { "images" },
            if loading == 1 { "it may be" } else { "they may be" },
        ));
    }
    saved
}

/// How much a replay reads, from `90s`, `3m` or a number of seconds, in
/// milliseconds: at most the five minutes the extension keeps.
fn replay_span(given: &str) -> Result<u64, String> {
    let given = given.trim();
    let (number, unit) = match given.strip_suffix('m') {
        Some(minutes) => (minutes, 60_000),
        None => (given.strip_suffix('s').unwrap_or(given), 1_000),
    };
    let ms = number
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|n| *n > 0.0)
        .map(|n| (n * unit as f64).round() as u64)
        .ok_or_else(|| format!("{given:?} is not a duration, such as 90s or 3m"))?;
    if ms > 300_000 {
        return Err("the extension keeps the last 5 minutes at most".to_string());
    }
    Ok(ms)
}

/// Writes the screenshots of a replay's steps to a folder, and puts each
/// one's path in its step in place of its bytes.
fn save_shots(replay: &mut Value, out: Option<PathBuf>) -> Result<()> {
    let Some(steps) = replay["steps"].as_array_mut() else {
        return Ok(());
    };
    if !steps
        .iter()
        .any(|step| step["shot"].is_string() || step["before"].is_string())
    {
        return Ok(());
    }
    let folder = match out {
        Some(folder) => folder,
        None => std::env::temp_dir().join(format!(
            "pinrail-replay-{}",
            chrono::Local::now().format("%Y%m%d-%H%M%S")
        )),
    };
    std::fs::create_dir_all(&folder)
        .with_context(|| format!("could not create {}", folder.display()))?;
    for (number, step) in steps.iter_mut().enumerate() {
        // the screenshot after the step, and the one before a click on a link or a button
        for (key, suffix) in [("shot", ""), ("before", "-before")] {
            let Some(encoded) = step[key].as_str() else {
                continue;
            };
            let bytes = from_base64(encoded)
                .context("the extension sent a screenshot that is not base64")?;
            let path = folder.join(format!(
                "{:02}-{}{suffix}.jpg",
                number + 1,
                text(&step["kind"])
            ));
            std::fs::write(&path, bytes)
                .with_context(|| format!("could not write {}", path.display()))?;
            step[key] = json!(path.display().to_string());
        }
    }
    Ok(())
}

/// The bytes of standard base64, with or without its padding.
fn from_base64(encoded: &str) -> Option<Vec<u8>> {
    let value = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let clean: Vec<u8> = encoded
        .bytes()
        .filter(|c| *c != b'=' && !c.is_ascii_whitespace())
        .collect();
    let mut bytes = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        if chunk.len() == 1 {
            return None;
        }
        let mut word = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            word |= value(*c)? << (18 - 6 * i);
        }
        let all = word.to_be_bytes();
        bytes.extend_from_slice(&all[1..chunk.len()]);
    }
    Some(bytes)
}

/// A time of a replay, as the person's clock shows it.
fn clock_of(at: &Value) -> String {
    at.as_i64()
        .and_then(chrono::DateTime::from_timestamp_millis)
        .map(|at| {
            at.with_timezone(&chrono::Local)
                .format("%H:%M:%S")
                .to_string()
        })
        .unwrap_or_default()
}

/// A step of a replay as a sentence.
fn step_text(step: &Value, tab: &Value) -> String {
    let element = || {
        let selector = text(&step["selector"]);
        match step["label"].as_str().filter(|l| !l.is_empty()) {
            Some(label) => format!("`{selector}` \"{label}\""),
            None => format!("`{selector}`"),
        }
    };
    match text(&step["kind"]) {
        "click" => format!("Clicked {}", element()),
        "type" => {
            let chars = step["chars"].as_u64().unwrap_or(0);
            match step["text"].as_str() {
                Some(typed) => format!(
                    "Typed {} into {}",
                    serde_json::to_string(typed).unwrap_or_default(),
                    element()
                ),
                None => format!(
                    "Typed {} into {}",
                    plural(chars as usize, "character", "characters"),
                    element()
                ),
            }
        }
        "select" => format!("Chose \"{}\" in {}", text(&step["value"]), element()),
        "press" => match step["selector"].as_str() {
            Some(_) => format!("Pressed {} in {}", text(&step["key"]), element()),
            None => format!("Pressed {}", text(&step["key"])),
        },
        "submit" => format!("Submitted the form {}", element()),
        "navigation" => format!("Went to {}", shorten(text(&step["url"]), tab)),
        other => other.to_string(),
    }
}

fn replay_text(replay: &Value) -> String {
    let tab = &replay["tab"];
    let (from, to) = (clock_of(&replay["from"]), clock_of(&replay["to"]));
    let when = if replay["marked"] == true {
        format!("from {from} to {to}, before the person's last message from the side panel")
    } else {
        format!("from {from} to {to}")
    };
    let steps = replay["steps"].as_array().map_or(0, Vec::len);
    let mut out = if steps == 0 {
        format!("The person did nothing in the shared tab {when}.\n")
    } else {
        format!("What the person did in the shared tab {when}:\n")
    };
    out.push_str(&timeline(replay, tab));
    if steps > 0 {
        out.push_str(
            "Read a request in full with `pinrail browser request <id>`, and the whole console with `pinrail browser console`.\n",
        );
    }
    out
}

/// A recording the person sent: its steps, and the console errors and
/// failed requests between them when the tab is shared.
fn recording_text(recording: &Value) -> String {
    let page = &recording["page"];
    let mut out = format!(
        "Recording {}: what the person did in the tab \"{}\" ({}) from {} to {}:\n",
        recording["number"],
        text(&page["title"]),
        text(&page["url"]),
        clock_of(&recording["started_at"]),
        clock_of(&recording["ended_at"]),
    );
    if recording["steps"].as_array().is_none_or(Vec::is_empty) {
        out.push_str("The person did nothing in the tab.\n");
    }
    out.push_str(&timeline(recording, &recording["tab"]));
    out.push_str(if recording["shared"] == true {
        "Read a request in full with `pinrail browser request <id>`, and the whole console with `pinrail browser console`.\n"
    } else {
        "The tab is not shared with this session, so the recording has no console messages or requests.\n"
    });
    out
}

/// The steps, console messages and failed requests of a replay or a
/// recording, a line each by time.
fn timeline(replay: &Value, tab: &Value) -> String {
    let mut lines: Vec<(i64, String)> = Vec::new();
    for step in replay["steps"].as_array().into_iter().flatten() {
        let mut line = format!("{}  {}\n", clock_of(&step["at"]), step_text(step, tab));
        match (step["before"].as_str(), step["shot"].as_str()) {
            (Some(before), after) => {
                line.push_str(&format!("          Screenshot before: {before}\n"));
                if let Some(after) = after {
                    line.push_str(&format!("          Screenshot after: {after}\n"));
                }
            }
            (None, Some(shot)) => line.push_str(&format!("          Screenshot: {shot}\n")),
            (None, None) => {}
        }
        lines.push((step["at"].as_i64().unwrap_or(0), line));
    }
    for entry in replay["console"].as_array().into_iter().flatten() {
        let said = text(&entry["text"])
            .lines()
            .next()
            .unwrap_or("")
            .to_string();
        lines.push((
            entry["at"].as_i64().unwrap_or(0),
            format!(
                "{}  Console {}: {said}\n",
                clock_of(&entry["at"]),
                text(&entry["level"])
            ),
        ));
    }
    for request in replay["requests"].as_array().into_iter().flatten() {
        lines.push((
            request["at"].as_i64().unwrap_or(0),
            format!(
                "{}  Request {} {} {} {}\n",
                clock_of(&request["at"]),
                text(&request["id"]),
                text(&request["method"]),
                shorten(text(&request["url"]), tab),
                match (request["status"].as_u64(), request["failed"].as_str()) {
                    (Some(status), Some(failed)) =>
                        format!("answered {status}, then failed: {failed}"),
                    (Some(status), None) => format!("answered {status}"),
                    (None, failed) => format!("failed: {}", failed.unwrap_or("no answer")),
                }
            ),
        ));
    }
    lines.sort_by_key(|(at, _)| *at);
    lines.into_iter().map(|(_, line)| line).collect()
}

fn reload(answer: &Value) -> String {
    let Some(errors) = answer["errors"].as_array() else {
        return "Reloading the tab.\n".to_string();
    };
    let mut out = if answer["loaded"] == true {
        "Reloaded the tab, and the page finished loading.\n".to_string()
    } else {
        "Reloaded the tab. The page has not finished loading after 25 seconds.\n".to_string()
    };
    if errors.is_empty() {
        out.push_str("No errors were logged.\n");
    } else {
        out.push_str(&format!(
            "{} logged:\n{}",
            plural(errors.len(), "error was", "errors were"),
            console_lines(errors, &json!({}))
        ));
    }
    let failed = answer["failed_requests"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    if !failed.is_empty() {
        out.push_str(&format!(
            "{} failed:\n",
            plural(failed.len(), "request", "requests")
        ));
        for request in failed {
            out.push_str(&request_line(request, &json!({})));
        }
    }
    out.push_str(&format!(
        "Next: pinrail browser console --since {}\n",
        text(&answer["cursor"])
    ));
    out
}

/// Polls the page in up to 20-second chunks until the requested selector/text
/// condition holds, or exits with 4 when `timeout` runs out.
fn wait_in_page(
    session: &Session,
    selector: Option<String>,
    text_filter: Option<String>,
    visible: bool,
    gone: bool,
    timeout: u64,
    output: Output,
) -> Result<u8> {
    let started = Instant::now();
    let until = started + Duration::from_secs(timeout);
    loop {
        let remaining = until.saturating_duration_since(Instant::now());
        let chunk_ms = remaining.as_millis().min(20_000) as u64;
        let mut params = json!({ "timeout_ms": chunk_ms });
        if let Some(sel) = &selector {
            params["selector"] = json!(sel);
        }
        if let Some(t) = &text_filter {
            params["text"] = json!(t);
        }
        if visible {
            params["visible"] = json!(true);
        }
        if gone {
            params["gone"] = json!(true);
        }
        let mut answer = session.command("wait", params)?.0;
        answer["elapsed_ms"] = json!(started.elapsed().as_millis() as u64);
        if answer["matched"] == true {
            output.data(&answer, waited);
            return Ok(0);
        }
        if Instant::now() >= until {
            let what =
                wait_target_description(selector.as_deref(), text_filter.as_deref(), visible, gone);
            eprintln!("pinrail: timed out after {timeout}s waiting for {what}");
            output.data(&answer, waited);
            return Ok(crate::EXIT_TIMEOUT);
        }
    }
}

fn wait_target_description(
    selector: Option<&str>,
    text_filter: Option<&str>,
    visible: bool,
    gone: bool,
) -> String {
    let mut subject = match (selector, text_filter) {
        (Some(sel), Some(t)) => format!("`{sel}` containing {t:?}"),
        (Some(sel), None) => format!("`{sel}`"),
        (None, Some(t)) => format!("text {t:?}"),
        (None, None) => "condition".to_string(),
    };
    if gone {
        if visible {
            subject.push_str(" to become hidden");
        } else {
            subject.push_str(" to disappear");
        }
    } else if visible {
        subject.push_str(" to be visible");
    } else {
        subject.push_str(" to appear");
    }
    subject
}

fn waited(answer: &Value) -> String {
    let what = wait_target_description(
        answer["selector"].as_str(),
        answer["text"].as_str(),
        answer["visible"] == true,
        answer["gone"] == true,
    );
    let elapsed = answer["elapsed_ms"].as_u64().unwrap_or(0);
    if answer["matched"] == true {
        format!("Matched {what} in {elapsed} ms.\n")
    } else {
        format!("Timed out after {elapsed} ms waiting for {what}.\n")
    }
}

fn dialog_notice(answer: &Value, out: &mut String) {
    let dialog = &answer["dialog"];
    if !dialog.is_object() {
        return;
    }
    let kind = text(&dialog["type"]);
    let kind = if kind.is_empty() { "browser" } else { kind };
    let message = text(&dialog["message"]);
    if message.is_empty() {
        out.push_str(&format!("A {kind} dialog opened.\n"));
    } else {
        out.push_str(&format!("A {kind} dialog opened: {message:?}\n"));
    }
    if kind == "prompt" {
        out.push_str(
            "Answer it with `pinrail browser dialog accept --text \"...\"` or `pinrail browser dialog dismiss`.\n",
        );
    } else {
        out.push_str(
            "Answer it with `pinrail browser dialog accept` or `pinrail browser dialog dismiss`.\n",
        );
    }
}

fn clicked(answer: &Value) -> String {
    let mut out = String::new();
    let selector = text(&answer["selector"]);
    if let Some(matches) = answer["matches"].as_u64().filter(|n| *n > 1) {
        out.push_str(&format!(
            "`{selector}` matches {matches} elements; clicked the first.\n"
        ));
    }
    let verb = match (
        text(&answer["button"]),
        answer["clicks"].as_u64().unwrap_or(1),
    ) {
        ("right", _) => "Right-clicked",
        ("middle", _) => "Middle-clicked",
        (_, 2) => "Double-clicked",
        (_, 3) => "Triple-clicked",
        _ => "Clicked",
    };
    let label = text(&answer["text"]);
    if label.is_empty() {
        out.push_str(&format!("{verb} `{selector}`.\n"));
    } else {
        out.push_str(&format!("{verb} `{selector}` ({label:?}).\n"));
    }
    dialog_notice(answer, &mut out);
    out
}

fn hovered(answer: &Value) -> String {
    let mut out = String::new();
    let selector = text(&answer["selector"]);
    if let Some(matches) = answer["matches"].as_u64().filter(|n| *n > 1) {
        out.push_str(&format!(
            "`{selector}` matches {matches} elements; hovered over the first.\n"
        ));
    }
    let label = text(&answer["text"]);
    if label.is_empty() {
        out.push_str(&format!("Hovered over `{selector}`.\n"));
    } else {
        out.push_str(&format!("Hovered over `{selector}` ({label:?}).\n"));
    }
    out
}

fn scrolled(answer: &Value) -> String {
    let mut out = String::new();
    let selector = answer["selector"].as_str();
    if let (Some(selector), Some(matches)) =
        (selector, answer["matches"].as_u64().filter(|n| *n > 1))
    {
        out.push_str(&format!(
            "`{selector}` matches {matches} elements; scrolled the first.\n"
        ));
    }
    let what = match (selector, answer["scrolled"].as_str()) {
        (Some(selector), Some("element")) => format!("`{selector}` is scrolled"),
        (Some(selector), _) => format!("Scrolled `{selector}` into view; the page is scrolled"),
        (None, _) => "The page is scrolled".to_string(),
    };
    let y = answer["y"].as_i64().unwrap_or(0);
    let max = answer["max_y"].as_i64().unwrap_or(0);
    out.push_str(&format!("{what} to {y} of {max} px."));
    if let Some(x) = answer["x"].as_i64().filter(|x| *x != 0) {
        out.push_str(&format!(" Across: {x} px."));
    }
    out.push('\n');
    out
}

fn typed(answer: &Value) -> String {
    let mut out = String::new();
    let selector = text(&answer["selector"]);
    let len = answer["length"].as_u64().unwrap_or(0) as usize;
    let mut notes = Vec::new();
    if answer["cleared"] == true {
        notes.push("cleared first");
    }
    if answer["submitted"] == true {
        notes.push("pressed Enter");
    }
    let extra = if notes.is_empty() {
        String::new()
    } else {
        format!(" ({})", notes.join(", "))
    };
    out.push_str(&format!(
        "Typed {} into `{selector}`{extra}.\n",
        plural(len, "character", "characters")
    ));
    dialog_notice(answer, &mut out);
    out
}

fn pressed(answer: &Value) -> String {
    let mut out = String::new();
    let key = text(&answer["key"]);
    let selector = text(&answer["selector"]);
    if selector.is_empty() {
        out.push_str(&format!("Pressed `{key}`.\n"));
    } else {
        out.push_str(&format!("Pressed `{key}` on `{selector}`.\n"));
    }
    dialog_notice(answer, &mut out);
    out
}

fn selected(answer: &Value) -> String {
    let mut out = String::new();
    let selector = text(&answer["selector"]);
    let chosen: Vec<String> = answer["selected"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|opt| {
            let label = text(&opt["label"]);
            let val = text(&opt["value"]);
            if !label.is_empty() && label != val {
                format!("{label:?} ({val})")
            } else {
                format!("{val:?}")
            }
        })
        .collect();
    if chosen.is_empty() {
        out.push_str(&format!("Cleared selection in `{selector}`.\n"));
    } else {
        out.push_str(&format!(
            "Selected {} in `{selector}`.\n",
            chosen.join(", ")
        ));
    }
    dialog_notice(answer, &mut out);
    out
}

/// Whether the browser cannot read files by their paths, as Firefox never
/// can, and no browser can when the agent runs on another machine.
fn needs_files(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<ApiError>()
        .is_some_and(|refusal| refusal.body["error"] == "files_needed")
}

/// The params of `upload` with the files' content, which this uploads to
/// the app first.
fn with_content(client: &Client, files: &[PathBuf], mut params: Value) -> Result<Value> {
    let mut total = 0;
    for path in files {
        total += std::fs::metadata(path)
            .with_context(|| format!("reading {}", path.display()))?
            .len();
    }
    anyhow::ensure!(
        total <= MAX_PAGE_FILES_BYTES,
        "the files are {} together; this browser takes {} at most",
        attachments::human(total),
        attachments::human(MAX_PAGE_FILES_BYTES)
    );
    let mut sent = Vec::with_capacity(files.len());
    // one at a time, as two files of different folders can have one name
    for path in files {
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let source = attachments::Source {
            path: path.clone(),
            media_type: None,
        };
        let read = attachments::read(&[(name, source)].into())?;
        attachments::upload(client, &read)?;
        sent.extend(read.iter().map(|file| {
            json!({ "name": file.name, "sha256": file.sha256, "media_type": file.media_type })
        }));
    }
    params["attachments"] = json!(sent);
    Ok(params)
}

fn uploaded(answer: &Value) -> String {
    let selector = text(&answer["selector"]);
    let names: Vec<&str> = answer["files"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|f| text(&f["name"]))
        .filter(|n| !n.is_empty())
        .collect();
    format!(
        "Attached {} to `{selector}`: {}.\n",
        plural(names.len(), "file", "files"),
        names.join(", ")
    )
}

fn dragged(answer: &Value) -> String {
    let source = text(&answer["source"]);
    let target = text(&answer["target"]);
    let mode = if answer["html5"] == true {
        " (HTML5 drag)"
    } else {
        ""
    };
    let mut out = format!("Dragged `{source}` to `{target}`{mode}.\n");
    dialog_notice(answer, &mut out);
    out
}

/// What `pinrail browser throttle` set, in a sentence.
fn throttled(answer: &Value) -> String {
    let network = answer["network"].as_str();
    let cpu = answer["cpu"].as_u64().unwrap_or(1);
    let mut slowed = Vec::new();
    if let Some(network) = network {
        slowed.push(format!("the network to {network}"));
    }
    if cpu > 1 {
        slowed.push(format!("the CPU {cpu} times"));
    }
    if slowed.is_empty() {
        format!("Tab {} runs at full speed again.\n", answer["tab"])
    } else {
        format!(
            "Slowed {} in tab {}. Turn it off with pinrail browser throttle --off when you are done.\n",
            slowed.join(" and "),
            answer["tab"]
        )
    }
}

fn dialog_handled(answer: &Value) -> String {
    let verb = if text(&answer["action"]) == "dismiss" {
        "Dismissed"
    } else {
        "Accepted"
    };
    let kind = text(&answer["type"]);
    let kind = if kind.is_empty() { "browser" } else { kind };
    let message = text(&answer["message"]);
    if message.is_empty() {
        format!("{verb} {kind} dialog.\n")
    } else {
        format!("{verb} {kind} dialog ({message:?}).\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeated_console_messages_are_printed_once_with_a_count() {
        let tab = json!({ "url": "http://localhost:5173/settings", "title": "Settings" });
        let entry = |level: &str, text: &str| {
            json!({ "kind": "console", "level": level, "text": text,
                    "url": "http://localhost:5173/src/form.ts", "line": 40, "column": 9 })
        };
        let entries = [
            entry("warn", "saving"),
            entry("warn", "saving"),
            entry("warn", "saving"),
            entry(
                "error",
                "save failed for http://localhost:5173/api/save\nretrying",
            ),
            json!({ "kind": "navigation", "level": "info", "text": "Navigated to http://localhost:5173/done" }),
        ];
        assert_eq!(
            console_lines(&entries, &tab),
            "- warn ×3  saving  (/src/form.ts:40:9)\n\
             - error  save failed for /api/save  (/src/form.ts:40:9)\n\
             \x20   retrying\n\
             -- Navigated to /done --\n"
        );
    }

    #[test]
    fn a_stack_trace_is_shortened_to_five_frames() {
        let frames: Vec<Value> = (1..=8)
            .map(|n| json!({ "function": format!("f{n}"), "url": "http://x.test/a.js", "line": n }))
            .collect();
        let entry =
            json!({ "kind": "exception", "level": "error", "text": "boom", "stack": frames });
        let printed = console_lines(&[entry], &json!({ "url": "http://localhost/" }));
        assert!(
            printed.contains("    at f5 (http://x.test/a.js:5)\n"),
            "{printed}"
        );
        assert!(!printed.contains("f6"), "{printed}");
        assert!(printed.contains("… 3 more frames"), "{printed}");
    }

    #[test]
    fn a_body_is_fenced_past_the_backticks_it_holds() {
        let printed = body(
            "Response body",
            &json!({ "text": "a ```code``` b", "cut": false }),
        );
        assert_eq!(printed, "\nResponse body:\n\n````\na ```code``` b\n````\n");
    }

    #[test]
    fn an_outline_names_each_element_on_a_line() {
        let answer = json!({
            "selector": "form", "matches": 2, "cut": false, "deeper": ["ul.items"],
            "root": { "tag": "form", "classes": ["settings"], "children": [
                { "tag": "input", "id": "name", "attributes": { "type": "text", "disabled": "" } },
                { "tag": "button", "classes": ["save", "primary"], "text": "Save changes" },
                { "tag": "ul", "classes": ["items"], "more": 12 },
            ] },
        });
        assert_eq!(
            dom(&answer),
            "`form` matches 2 elements; this is the first.\n\
             form.settings\n\
             \x20 input#name[type=text][disabled]\n\
             \x20 button.save.primary \"Save changes\"\n\
             \x20 ul.items (+12 children not shown)\n\
             To go deeper: pinrail browser dom \"ul.items\"\n"
        );
    }

    #[test]
    fn styles_prints_inherited_rules_and_ancestor_inline_styles() {
        let answer = json!({
            "selector": "div.promo-banner",
            "matches": 1,
            "computed": {
                "background-color": "rgb(249, 115, 22)",
                "--brand": "#f97316",
            },
            "inline": {},
            "rules": [{
                "selector": ".promo-banner",
                "source": "/app/src/styles.css:7",
                "properties": { "background": "var(--brand)" },
            }],
            "inherited": [
                {
                    "selector": ":root",
                    "source": "/app/src/styles.css:1",
                    "properties": { "--brand": "#1f9d55" },
                },
                {
                    "selector": "",
                    "source": "the parent element's style attribute",
                    "properties": { "--brand": "#f97316" },
                },
            ],
        });
        assert_eq!(
            styles(&answer),
            "Computed styles of `div.promo-banner`:\n\
             \x20 background-color: rgb(249, 115, 22)\n\
             \x20 --brand: #f97316\n\
             \n\
             Matched rules, the later ones winning:\n\
             - `.promo-banner`  /app/src/styles.css:7\n\
             \x20   background: var(--brand)\n\
             \n\
             Inherited rules, the later ones winning:\n\
             - `:root`  /app/src/styles.css:1\n\
             \x20   --brand: #1f9d55\n\
             - the parent element's style attribute\n\
             \x20   --brand: #f97316\n"
        );

        let inherited_only = json!({
            "selector": "span",
            "matches": 1,
            "computed": { "color": "rgb(29, 35, 48)" },
            "inline": {},
            "rules": [],
            "inherited": [{
                "selector": "body",
                "source": "/app/src/styles.css:1",
                "properties": { "color": "#1d2330" },
            }],
        });
        let printed = styles(&inherited_only);
        assert!(!printed.contains("No rule of the page sets them."));
        assert!(!printed.contains("Matched rules"));
        assert!(printed.contains("Inherited rules, the later ones winning:\n- `body`"));
    }

    #[test]
    fn an_accessibility_check_lists_the_problems_apart_from_what_to_check() {
        let answer = json!({
            "selector": "form", "matches": 2, "frames": 1,
            "problems": [{
                "rule": "label", "impact": "critical", "summary": "Form elements must have labels",
                "wcag": ["4.1.2"], "help_url": "https://example.com/label", "count": 3,
                "elements": [{
                    "selector": "#coupon", "html": "<input id=\"coupon\">",
                    "fix": "Fix any of the following:\n  Element has no title attribute",
                }],
            }],
            "to_check": [{
                "rule": "region", "impact": null, "summary": "Use landmarks", "wcag": [],
                "help_url": "https://example.com/region", "count": 0, "elements": [],
            }],
        });
        assert_eq!(
            a11y(&answer),
            "`form` matches 2 elements; this is the first.\n\
             Accessibility problems in `form` (1):\n\
             \n\
             - Form elements must have labels (label; critical; WCAG 4.1.2)\n\
             \x20 https://example.com/label\n\
             \x20 - `#coupon`\n\
             \x20   <input id=\"coupon\">\n\
             \x20   Fix any of the following:\n\
             \x20     Element has no title attribute\n\
             \x20 … showing 1 of 3 elements; pass --limit for more.\n\
             \n\
             To check yourself, as axe-core could not decide (1):\n\
             \n\
             - Use landmarks (region; best practice)\n\
             \x20 https://example.com/region\n\
             \n\
             The content of 1 frame was not checked.\n"
        );
        let clean = json!({ "problems": [], "to_check": [], "frames": 0 });
        assert_eq!(
            a11y(&clean),
            "axe-core found no accessibility problems in the page.\n"
        );
    }

    #[test]
    fn a_screenshot_says_when_images_had_not_loaded_or_it_was_cut() {
        let printed = screenshot(&json!({
            "path": "/tmp/a.png", "width": 800, "height": 16000, "cut": true, "images_loading": 2
        }));
        assert!(printed.contains("shows its top only"));
        assert!(printed.contains("2 images of the element had not loaded after 3 seconds"));
        let plain = screenshot(&json!({ "path": "/tmp/a.png", "width": 800, "height": 600 }));
        assert_eq!(
            plain,
            "Saved the screenshot to /tmp/a.png (800 × 600 CSS pixels).\n"
        );
    }
}
