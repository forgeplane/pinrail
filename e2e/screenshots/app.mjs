// The app for a screenshot run: the desktop core headless on a scratch data
// directory, and the shell from vite against it, as e2e/shell.config.ts runs
// them. Seeding goes through the real API; then `pin` stops the core and
// rewrites every time and id in the database to fixed values, so the same
// fixtures give the same pictures on any machine, on any day.

import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The moment every screenshot is taken at. Fixture ages count back from it. */
export const NOW = Date.parse("2026-09-22T10:00:00Z");

/** Who decides, in every picture: the person the fixtures write as. */
export const PERSON = "maya";

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });

async function waitFor(url, what, timeout = 120_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${what} did not come up at ${url}`);
}

export async function startApp({ build = true } = {}) {
  const bin = path.join(root, "target", "debug", "Pinrail");
  if (build) {
    console.log("screenshots: building the desktop app");
    execFileSync("cargo", ["build", "--quiet", "-p", "pinrail-desktop"], { cwd: root, stdio: "inherit" });
    // the pinrail command, whose hook the stand-in agents report through
    execFileSync("cargo", ["build", "--quiet", "-p", "pinrail", "--profile", "dev-cli"], {
      cwd: root,
      stdio: "inherit",
    });
  }
  const data = path.join(root, "e2e", ".state", "screenshots-data");
  // the core starts a terminal host for its data directory, which outlives
  // it, as it is made to: this run stops its own, and first the one an
  // earlier run left, while its registration is still there to find it by
  const stopHost = () => {
    const host = path.join(root, "target", "debug", "pinrail-host");
    try {
      if (fs.existsSync(host)) execFileSync(host, ["stop", "--data-dir", data], { stdio: "ignore", timeout: 20_000 });
    } catch {
      // no host answered, or it did not stop in time
    }
    try {
      // a host or a holder that did not hear the stop: only this data
      // directory's, which run from the copy of the host inside it
      execFileSync("pkill", ["-f", path.join(data, "host", "bin") + path.sep], { stdio: "ignore" });
    } catch {
      // none was left
    }
  };
  stopHost();
  fs.rmSync(data, { recursive: true, force: true });
  fs.mkdirSync(data, { recursive: true });

  // the settings of a returning user, with the setup and What's new marked
  // as seen, so that neither dialog covers the screens, and the usage data
  // notice answered with both switches off, so that it covers no inbox and
  // nothing is sent
  fs.writeFileSync(
    path.join(data, "settings.json"),
    JSON.stringify({
      welcome: { seen: true },
      whats_new: { seen: "999.0.0" },
      telemetry: { usage: false, crashes: false, notice_shown: new Date(NOW).toISOString() },
    }),
  );

  const corePort = await freePort();
  const uiPort = await freePort();
  const core = `http://127.0.0.1:${corePort}`;
  const ui = `http://127.0.0.1:${uiPort}`;

  // the person token the core takes, the shell is served with and the seed
  // sends as the app
  const token = randomBytes(32).toString("hex");
  const tokenFile = path.join(path.dirname(data), "person-token");
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });

  let server = null;
  const startCore = async () => {
    server = spawn(
      bin,
      [
        "--headless",
        "--port",
        String(corePort),
        "--data-dir",
        data,
        "--sdk-dir",
        path.join(root, "desktop", "app", "sdk", "v1"),
        "--person-token-file",
        tokenFile,
      ],
      {
        // an agent that a scene starts is the stand-in in stand-in/, which
        // the login shell there puts first on the PATH: never an agent
        // installed on this computer
        env: {
          ...process.env,
          PINRAIL_SHELL_ORIGIN: ui,
          SHELL: path.join(root, "e2e", "screenshots", "stand-in", "login-shell"),
        },
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
    try {
      await waitFor(`${core}/api/v1/info`, "the core");
    } catch (error) {
      // a core that did not come up in time is not left behind, nor its host
      await stopCore();
      stopHost();
      throw error;
    }
  };
  const stopCore = async () => {
    if (!server) return;
    const exited = new Promise((r) => server.once("exit", r));
    server.kill("SIGTERM");
    await exited;
    server = null;
  };

  await startCore();
  let vite = null;
  try {
    execFileSync("npm", ["run", "--silent", "sdk:build"], { cwd: path.join(root, "desktop", "app"), stdio: "inherit" });
    vite = spawn("npx", ["vite", "--host", "127.0.0.1", "--port", String(uiPort), "--strictPort"], {
      cwd: path.join(root, "desktop", "app"),
      env: { ...process.env, VITE_PINRAIL_URL: core, VITE_PINRAIL_TOKEN: token },
      stdio: ["ignore", "ignore", "inherit"],
    });
    await waitFor(ui, "the shell");
  } catch (error) {
    // the shell did not come up: nothing of the run stays
    vite?.kill("SIGTERM");
    await stopCore();
    stopHost();
    throw error;
  }

  // `client` sets the client the request identifies as. The default, "app",
  // sends the shell's origin and the person token, so the seed's decisions
  // are recorded as made in the app. "cli" sends the pinrail command's
  // header, and "api" sends neither
  const api = async (method, route, body, client = "app") => {
    const sent = {
      app: { origin: ui, authorization: `Bearer ${token}` },
      cli: { "x-pinrail-client": "cli" },
      api: {},
    }[client];
    const res = await fetch(`${core}${route}`, {
      method,
      headers: method === "GET" ? {} : { "content-type": "application/json", ...sent },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };

  return {
    root,
    /** where a scene keeps folders a person would have in ~/code */
    code: path.join(root, "e2e", ".state", "code"),
    core,
    ui,
    data,
    api,
    /** Stops the core, rewrites times and ids to `plan`, the statuses'
     *  times to `statuses` and the work items' to `items`, starts it again. */
    async pin(plan, statuses = [], items = []) {
      await stopCore();
      const ids = pinDatabase(path.join(data, "pinrail.db"), plan, statuses, items);
      await startCore();
      return ids;
    },
    async stop() {
      await stopCore();
      stopHost();
      vite.kill("SIGTERM");
    },
  };
}

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A review id as the core mints them: the time, then 80 bits that look
 * random and are the same for the same sequence number every run. */
export function reviewId(ms, n) {
  const entropy = BigInt("0x" + createHash("sha256").update(`pinrail-screenshots-${n}`).digest("hex").slice(0, 20));
  let bits = (BigInt(ms) << 80n) | entropy;
  let out = "";
  for (let i = 0; i < 26; i++) {
    out = ALPHABET[Number(bits & 31n)] + out;
    bits >>= 5n;
  }
  return `r_${out}`;
}

// as the core stores times: to the microsecond, with six digits
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, ".000000Z");

/**
 * `plan` maps each seeded review id to `{ created, outcome }`, both in
 * milliseconds before NOW (outcome only when it ended). Every row takes the
 * pinned time; events keep their order, spaced a second apart from the
 * review's creation; installed plugins are dated an hour before the oldest
 * review; decisions, discards and withdrawals made in the app are
 * attributed to PERSON. `statuses` gives each status an agent reported, in
 * the order they were sent, in milliseconds before NOW; the sessions then
 * take their first and last activity from their reviews and statuses.
 * `items` gives each work item's `created` and `updated` times: its first
 * event takes the first, and its later events, its comments and its
 * closing the second.
 * Returns the map of old ids to new ids.
 */
function pinDatabase(file, plan, statuses, items) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = OFF; BEGIN");
  const ids = new Map();
  const entries = Object.entries(plan).sort((a, b) => b[1].created - a[1].created);
  entries.forEach(([old, times], n) => {
    const created = NOW - times.created;
    const id = reviewId(created, n);
    ids.set(old, id);
    db.prepare("UPDATE reviews SET id = ?, created_at = ? WHERE id = ?").run(id, iso(created), old);
    db.prepare("UPDATE reviews SET revises = ? WHERE revises = ?").run(id, old);
    db.prepare("UPDATE outcomes SET review_id = ? WHERE review_id = ?").run(id, old);
    db.prepare("UPDATE review_payloads SET review_id = ? WHERE review_id = ?").run(id, old);
    db.prepare("UPDATE events SET review_id = ? WHERE review_id = ?").run(id, old);
    db.prepare("UPDATE review_attachments SET review_id = ? WHERE review_id = ?").run(id, old);
    // the work items it belongs to, and their activity that names it
    db.prepare("UPDATE review_items SET review_id = ? WHERE review_id = ?").run(id, old);
    db.prepare("UPDATE work_item_events SET attrs = replace(attrs, ?, ?) WHERE attrs LIKE ?").run(old, id, `%${old}%`);
    if (times.outcome !== undefined)
      db.prepare("UPDATE outcomes SET at = ? WHERE review_id = ?").run(iso(NOW - times.outcome), id);
    const events = db.prepare("SELECT id FROM events WHERE review_id = ? ORDER BY id").all(id);
    events.forEach((e, i) => {
      const last = i === events.length - 1 && times.outcome !== undefined;
      db.prepare("UPDATE events SET at = ? WHERE id = ?").run(
        iso(last ? NOW - times.outcome : created + i * 1000),
        e.id,
      );
    });
  });
  const oldest = Math.max(0, ...entries.map(([, t]) => t.created));
  const installedAt = iso(NOW - oldest - 3_600_000);
  db.prepare("UPDATE plugin_installs SET installed_at = ?, updated_at = ?").run(installedAt, installedAt);
  // installed from the zip a reader downloads, not copied from this checkout;
  // the official plugins keep their source
  for (const { name, version } of db
    .prepare(
      "SELECT i.name, b.version FROM plugin_installs i JOIN plugin_bundles b ON b.hash = i.bundle WHERE i.source_kind <> 'index'",
    )
    .all()) {
    db.prepare("UPDATE plugin_installs SET source_kind = 'archive', source = ? WHERE name = ?").run(
      `/Users/maya/Downloads/${name}-${version}.zip`,
      name,
    );
  }
  // attribute actions taken in the app to the fixtures' user rather than to
  // the user running the script. Actions by agents and programs keep their names
  db.prepare("UPDATE outcomes SET by = ? WHERE via = 'app'").run(PERSON);
  db.prepare("UPDATE events SET actor = ? WHERE actor = ?").run(PERSON, os.userInfo().username);
  db.prepare("UPDATE events SET at = ? WHERE review_id IS NULL").run(iso(NOW - oldest - 3_600_000));
  db.prepare("SELECT id FROM session_statuses ORDER BY id")
    .all()
    .forEach((row, i) =>
      db.prepare("UPDATE session_statuses SET created_at = ? WHERE id = ?").run(iso(NOW - statuses[i]), row.id),
    );
  for (const { id, created, updated } of items) {
    const [first, last] = [iso(NOW - created), iso(NOW - updated)];
    db.prepare(
      "UPDATE work_items SET created_at = ?, updated_at = ?, closed_at = CASE WHEN closed_at IS NULL THEN NULL ELSE ? END WHERE id = ?",
    ).run(first, last, last, id);
    db.prepare("UPDATE work_item_events SET at = ? WHERE item_id = ?").run(last, id);
    db.prepare(
      "UPDATE work_item_events SET at = ? WHERE id = (SELECT MIN(id) FROM work_item_events WHERE item_id = ?)",
    ).run(first, id);
    db.prepare("UPDATE work_item_comments SET created_at = ? WHERE item_id = ?").run(last, id);
  }
  db.exec(`UPDATE sessions SET
    first_at = (SELECT MIN(at) FROM (
      SELECT created_at AS at FROM reviews r WHERE r.requested_by = sessions.agent AND r.session = sessions.id
      UNION ALL SELECT created_at FROM session_statuses t WHERE t.agent = sessions.agent AND t.session = sessions.id)),
    last_at = strftime('%Y-%m-%dT%H:%M:%f', (SELECT MAX(at) FROM (
      SELECT e.at AS at FROM events e JOIN reviews r ON r.id = e.review_id
        WHERE r.requested_by = sessions.agent AND r.session = sessions.id AND e.kind <> 'viewed'
      UNION ALL SELECT created_at FROM session_statuses t WHERE t.agent = sessions.agent AND t.session = sessions.id))) || '000Z'`);
  db.exec("COMMIT");
  db.close();
  return ids;
}
