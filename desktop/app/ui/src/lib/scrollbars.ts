// Whether the system draws classic scrollbars, which take room beside what
// scrolls, or overlay ones, drawn over it while it scrolls: macOS draws
// classic ones when its settings say to show scroll bars always, or when a
// mouse is connected. The page's root gets data-scrollbars, "classic" or
// "overlay", by which theme.css draws classic ones in the theme's colours.
// It is read once, before anything scrolls: WebKit keeps the style of a
// scrollbar it has drawn, so a change of the setting shows from the next
// time the window loads.

/** The class of the element measured, which keeps the system's own bars. */
const PROBE_CLASS = "scrollbar-probe";

/** Marks the root with the kind of scrollbar the system draws. */
export function markScrollbars(): void {
  const probe = document.createElement("div");
  probe.className = PROBE_CLASS;
  Object.assign(probe.style, {
    position: "absolute",
    top: "-200px",
    left: "-200px",
    width: "100px",
    height: "100px",
    overflow: "scroll",
    visibility: "hidden",
  });
  document.body.append(probe);
  const classic = probe.offsetWidth - probe.clientWidth > 0;
  probe.remove();
  document.documentElement.dataset.scrollbars = classic ? "classic" : "overlay";
}
