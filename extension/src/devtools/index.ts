// DevTools' page: a Pinrail pane in the Elements panel, which adds the
// selected element to the picks.

chrome.devtools.panels.elements.createSidebarPane("Pinrail", (pane) => pane.setPage("elements-pane.html"));
