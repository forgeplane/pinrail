//! A libghostty-vt terminal as the host creates one: grapheme clustering
//! on, unfinished sequences kept for a snapshot.

// only once build.rs built the library, which a stub build does not
#![cfg(ghostty_built)]

use pinrail_screen::Options;
use pinrail_screen::ghostty::Terminal;

fn terminal(cols: u16, rows: u16, scrollback_lines: usize) -> Terminal {
    Terminal::new(&Options {
        cols,
        rows,
        scrollback_lines,
    })
    .unwrap()
}

#[test]
fn grapheme_clustering_is_on() {
    let t = terminal(80, 24, 100);
    assert!(t.mode(2027, false));
}

#[test]
fn an_unfinished_escape_sequence_is_kept_for_a_snapshot() {
    let mut t = terminal(80, 24, 100);
    t.write(b"ready\x1b]0;half a ti");
    assert_eq!(t.continuation().as_deref(), Some(&b"\x1b]0;half a ti"[..]));
    t.write(b"tle\x07");
    assert_eq!(t.continuation().as_deref(), Some(&b""[..]));
}

#[test]
fn a_terminal_of_no_size_is_refused() {
    assert!(
        Terminal::new(&Options {
            cols: 0,
            rows: 24,
            scrollback_lines: 100
        })
        .is_err()
    );
}

#[test]
fn a_resize_reports_the_new_size_at_once_with_in_band_resize_on() {
    use pinrail_screen::Screen;
    let mut t = terminal(80, 24, 100);
    let (mut replies, mut signals) = (Vec::new(), Vec::new());
    // mode 2048: the program asks to be told each new size
    t.feed(b"\x1b[?2048h", &mut replies, &mut signals);
    replies.clear();
    t.resize(100, 30, Some((8, 16)), &mut replies);
    let text = String::from_utf8_lossy(&replies);
    assert!(text.starts_with("\x1b[48;30;100;"), "{text:?}");
}

#[test]
fn text_joins_the_rows_a_long_line_wraps_onto() {
    use pinrail_screen::{Screen, TextRange};
    let mut t = terminal(10, 3, 100);
    // two rows each: the first is in the history, the second on the screen
    t.write(b"a line in the past\r\n");
    t.write(b"a line that wraps\r\nend");
    assert_eq!(t.text(TextRange::History).trim_end(), "a line in the past");
    assert_eq!(
        t.text(TextRange::Screen).trim_end(),
        "a line that wraps\nend"
    );
}
