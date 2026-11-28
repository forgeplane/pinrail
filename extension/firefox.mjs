// The Firefox build: dist/ copied to dist-firefox/ with the manifest that
// Firefox takes. Firefox runs the background as a page of scripts rather
// than a service worker, shows the panel in its sidebar, names the
// extension by a gecko id instead of a key, and has no debugger, so a tab
// cannot be shared there.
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
const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
delete manifest.key;
delete manifest.minimum_chrome_version;
delete manifest.side_panel;
manifest.background = { scripts: ["worker.js"], type: "module" };
manifest.sidebar_action = { default_panel: "panel.html", default_title: "Pinrail", open_at_install: false };
manifest.permissions = manifest.permissions.filter((p) => p !== "sidePanel" && p !== "debugger");
manifest.optional_permissions = (manifest.optional_permissions ?? []).filter((p) => p !== "debugger");
if (manifest.optional_permissions.length === 0) delete manifest.optional_permissions;
manifest.browser_specific_settings = {
  gecko: {
    id: "extension@pinrail.dev",
    strict_min_version: "128.0",
    data_collection_permissions: { required: ["none"] },
  },
};
fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Firefox build in ${path.relative(process.cwd(), to)}`);
