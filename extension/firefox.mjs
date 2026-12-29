// The Firefox build: dist/ copied to dist-firefox/ with the manifest that
// Firefox takes. It is Manifest V2, because Firefox gives a Manifest V3
// extension no screenshots without a click on the extension
// (https://bugzilla.mozilla.org/show_bug.cgi?id=1800421). Firefox shows the
// panel in its sidebar, names the extension by a gecko id instead of a key,
// and has no debugger.
//
//   npm run build:firefox

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const from = path.join(here, "dist");
const to = path.join(here, "dist-firefox");

fs.rmSync(to, { recursive: true, force: true });
fs.cpSync(from, to, { recursive: true });

const file = path.join(to, "manifest.json");
const {
  key: _key,
  minimum_chrome_version: _chrome,
  version_name: _name,
  side_panel: { default_path: panel },
  action,
  permissions,
  host_permissions: hosts,
  content_security_policy: { extension_pages: policy },
  ...manifest
} = JSON.parse(fs.readFileSync(file, "utf8"));

const SHIM = "chrome.js";
Object.assign(manifest, {
  manifest_version: 2,
  background: { scripts: [SHIM, "worker.js"], type: "module" },
  browser_action: action,
  sidebar_action: { default_panel: panel, default_title: "Pinrail", open_at_install: false },
  permissions: [...permissions.filter((p) => p !== "sidePanel" && p !== "debugger"), ...hosts],
  content_security_policy: policy,
  browser_specific_settings: {
    gecko: {
      id: "extension@pinrail.dev",
      // the first with tab groups and data_collection_permissions
      strict_min_version: "140.0",
      data_collection_permissions: { required: ["none"] },
    },
  },
});
fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);

// `chrome` as Chrome has it: for the pages and the background from a file, and
// at the start of each script that the worker injects into a page beside
// the page's own (capture-page.js, source.js and a11y.js run as the page's)
const shim = fs.readFileSync(path.join(here, "firefoxChrome.js"), "utf8");
fs.writeFileSync(path.join(to, SHIM), shim);
for (const name of fs.readdirSync(to).filter((name) => name.endsWith(".html"))) {
  const page = path.join(to, name);
  const html = fs.readFileSync(page, "utf8");
  if (!html.includes("<head>")) throw new Error(`firefox: ${name} has no <head> to add ${SHIM} to`);
  fs.writeFileSync(page, html.replace("<head>", `<head>\n    <script src="/${SHIM}"></script>`));
}
for (const name of ["picker.js", "markers.js", "spotlight.js", "capture-relay.js", "recorder.js"]) {
  const script = path.join(to, name);
  fs.writeFileSync(script, `${shim}${fs.readFileSync(script, "utf8")}`);
}
console.log(`Firefox build in ${path.relative(process.cwd(), to)}`);
