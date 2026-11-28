// DevTools' page: the Pinrail panel, which shows the side panel's sessions,
// terminal and picks, and a Pinrail pane in the Elements panel, which adds
// the selected element to the picks.

chrome.devtools.panels.create("Pinrail", "", "panel.html");
chrome.devtools.panels.elements.createSidebarPane("Pinrail", (pane) => pane.setPage("elements-pane.html"));
