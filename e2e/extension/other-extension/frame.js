const frame = document.createElement("iframe");
frame.src = chrome.runtime.getURL("frame.html");
frame.style.cssText = "position: fixed; right: 0; bottom: 0; width: 1px; height: 1px; border: 0";
document.documentElement.appendChild(frame);
