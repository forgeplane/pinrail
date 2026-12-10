// Tests rendering Casks/pinrail.rb and parsing SHA256SUMS for Homebrew releases.

import assert from "node:assert/strict";
import test from "node:test";
import { DMG_ASSET, normalizeVersion, renderCask, sha256ForAsset } from "./homebrew-cask.mjs";

const DIGEST = "bc0e5daacb16e011c574ebd24e9f8f464d3013b71ac4a5512d1c2161e3b48730";

test("normalizeVersion strips a leading v and rejects prereleases", () => {
  assert.equal(normalizeVersion("v0.7.0"), "0.7.0");
  assert.equal(normalizeVersion("1.2.3"), "1.2.3");
  assert.throws(() => normalizeVersion("v0.8.0-rc.1"));
  assert.throws(() => normalizeVersion("sdk-v1.0.0"));
});

test("sha256ForAsset reads the macOS DMG digest from SHA256SUMS", () => {
  const sums = [
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  pinrail-app-amd64.deb",
    `${DIGEST.toUpperCase()}  ${DMG_ASSET}`,
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *pinrail-app-x64.exe",
  ].join("\n");
  assert.equal(sha256ForAsset(sums), DIGEST);
  assert.equal(sha256ForAsset(`${DIGEST} *${DMG_ASSET}`), DIGEST);
  assert.throws(() => sha256ForAsset("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  other.dmg"));
});

test("renderCask writes a complete Homebrew cask with version, digest and CLI binary", () => {
  const cask = renderCask({ version: "v0.7.0", sha256: DIGEST });
  assert.match(cask, /^cask "pinrail" do\n/);
  assert.match(cask, /version "0\.7\.0"/);
  assert.match(cask, new RegExp(`sha256 "${DIGEST}"`));
  assert.match(cask, /depends_on macos: :ventura/);
  assert.match(cask, /app "Pinrail\.app"/);
  assert.match(cask, /binary "#\{appdir\}\/Pinrail\.app\/Contents\/MacOS\/pinrail-cli", target: "pinrail"/);
  assert.throws(() => renderCask({ version: "0.7.0", sha256: "not-a-sha" }));
});
