// Firefox alone, before each of the extension's scripts: a Manifest V2
// extension there has promises in `browser` and callbacks in `chrome`, and
// its toolbar button is `browserAction`. The scripts are written for
// Chrome, so `chrome` gets the promises and `action`. The DevTools calls
// take callbacks in Chrome too, so they stay as they are.
globalThis.chrome = Object.create(browser, {
  action: { value: browser.browserAction },
  devtools: { value: globalThis.chrome.devtools },
});
