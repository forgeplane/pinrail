// Renders the Homebrew cask definition (Casks/pinrail.rb) for a Pinrail
// release, reading the macOS DMG's SHA-256 directly or from SHA256SUMS.
//
//   node scripts/homebrew-cask.mjs v0.7.0 --checksums SHA256SUMS
//   node scripts/homebrew-cask.mjs 0.7.0 <sha256>

import fs from "node:fs";
import { fileURLToPath } from "node:url";

export const DMG_ASSET = "pinrail-app-universal.dmg";

const SEMVER = /^\d+\.\d+\.\d+$/;
const SHA256 = /^[0-9a-f]{64}$/;

export function normalizeVersion(raw) {
  const version = String(raw ?? "")
    .replace(/^v/, "")
    .trim();
  if (!SEMVER.test(version)) {
    throw new Error(`homebrew-cask: expected a stable version like 0.7.0, got ${JSON.stringify(raw)}`);
  }
  return version;
}

export function sha256ForAsset(checksums, asset = DMG_ASSET) {
  for (const line of String(checksums).split(/\r?\n/)) {
    const match = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (match && match[2].trim() === asset) {
      return match[1].toLowerCase();
    }
  }
  throw new Error(`homebrew-cask: ${asset} not found in SHA256SUMS`);
}

export function renderCask({ version, sha256 }) {
  const normalized = normalizeVersion(version);
  const digest = String(sha256 ?? "")
    .trim()
    .toLowerCase();
  if (!SHA256.test(digest)) {
    throw new Error(`homebrew-cask: expected a 64-character hex sha256, got ${JSON.stringify(sha256)}`);
  }

  return `cask "pinrail" do
  version "${normalized}"
  sha256 "${digest}"

  url "https://github.com/forgeplane/pinrail/releases/download/v#{version}/${DMG_ASSET}"
  name "Pinrail"
  desc "Desktop app for running coding agents and reviewing their work"
  homepage "https://pinrail.dev/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on macos: :ventura

  app "Pinrail.app"
  binary "#{appdir}/Pinrail.app/Contents/MacOS/pinrail-cli", target: "pinrail"

  uninstall quit: "dev.pinrail.desktop"

  zap trash: [
    "~/.local/bin/pinrail",
    "~/.local/share/pinrail",
    "~/Library/Application Support/dev.pinrail.desktop",
    "~/Library/Caches/dev.pinrail.desktop",
    "~/Library/Preferences/dev.pinrail.desktop.plist",
    "~/Library/WebKit/dev.pinrail.desktop",
  ]
end
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [, , rawVersion, second, third] = process.argv;
  try {
    if (!rawVersion || !second) {
      console.error("usage: node scripts/homebrew-cask.mjs <version> (<sha256> | --checksums <file>)");
      process.exit(1);
    }
    const sha256 = second === "--checksums" ? sha256ForAsset(fs.readFileSync(third ?? "", "utf8")) : second;
    process.stdout.write(renderCask({ version: rawVersion, sha256 }));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
