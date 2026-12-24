//! Closes the ways out to the network that a plugin view's policy leaves
//! open. `connect-src 'none'` covers neither WebRTC nor `preconnect` links.
//!
//! A script removes WebRTC from every frame before the page's own scripts
//! run, nested frames included. The web view's settings, where it has them,
//! turn off WebRTC as well, and what no script can: `preconnect` links and
//! the lookup of names ahead of a click.
//!
//! `mise run check:views` measures what gets out. It has run on macOS only.
//! On Windows and Linux, `preconnect` links are not closed.

use tauri::Runtime;
use tauri::plugin::{Builder, TauriPlugin};

/// Removes what opens a WebRTC connection. The app's own page runs it too,
/// and uses none of it.
pub const SCRIPT: &str = r#"
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCIceTransport"]) {
  delete window[name];
}
"#;

/// Closes them in every web view of the app, from before its page loads.
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("view-network")
        .js_init_script_on_all_frames(SCRIPT)
        .on_webview_ready(|webview| {
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            if let Err(error) = webview.with_webview(|webview| turn_off(&webview)) {
                eprintln!("pinrail: the web view's settings could not be changed: {error}");
            }
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            let _ = webview;
        })
        .build()
}

/// WebKit's settings for them, which are not public: a version of macOS may
/// lack one, which leaves WebRTC to the script.
#[cfg(target_os = "macos")]
// WebKit is Objective-C, reached only through objc2's unsafe calls
#[allow(unsafe_code)]
fn turn_off(webview: &tauri::webview::PlatformWebview) {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{msg_send, sel};
    use objc2_foundation::{NSArray, NSString};

    let mut missing = vec![
        "PeerConnectionEnabled",
        "LinkPreconnect",
        "DNSPrefetchingEnabled",
    ];
    let view = webview.inner().cast::<AnyObject>();
    // SAFETY: `inner` is the window's WKWebView, alive during this call on
    // the main thread. `configuration` and `preferences` are public, and
    // each private method is called only on an object that has it.
    unsafe {
        let configuration: Retained<AnyObject> = msg_send![view, configuration];
        let preferences: Retained<AnyObject> = msg_send![&configuration, preferences];
        let settable: bool =
            msg_send![&preferences, respondsToSelector: sel!(_setEnabled:forFeature:)];
        if let Some(class) = AnyClass::get(c"WKPreferences")
            && settable
            && msg_send![class, respondsToSelector: sel!(_features)]
        {
            let features: Retained<NSArray<AnyObject>> = msg_send![class, _features];
            for feature in features.iter() {
                if !msg_send![&feature, respondsToSelector: sel!(key)] {
                    continue;
                }
                let key: Retained<NSString> = msg_send![&feature, key];
                let key = key.to_string();
                if missing.contains(&key.as_str()) {
                    let _: () = msg_send![&preferences, _setEnabled: false, forFeature: &*feature];
                    missing.retain(|name| *name != key);
                }
            }
        }
    }
    if !missing.is_empty() {
        static SAID: std::sync::Once = std::sync::Once::new();
        SAID.call_once(|| {
            eprintln!(
                "pinrail: this WebKit lacks the setting {}, so a plugin view may reach the network",
                missing.join(", ")
            );
        });
    }
}

/// WebKitGTK's settings for them. It has none for `preconnect` links. Not
/// tested on Linux.
#[cfg(target_os = "linux")]
fn turn_off(webview: &tauri::webview::PlatformWebview) {
    use webkit2gtk::{SettingsExt, WebViewExt};
    if let Some(settings) = webview.inner().settings() {
        settings.set_enable_webrtc(false);
        settings.set_enable_dns_prefetching(false);
    }
}
