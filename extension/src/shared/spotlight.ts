// Showing in the page which element an agent is reading or acting on:
// the user's "Follow agent" preference (persisted in local storage, on by
// default), the messages the worker sends the in-page spotlight script,
// and formatting each browser command into a short label and target
// selector.

/** The key in `chrome.storage.local` for whether to highlight agent reads in the page. */
export const FOLLOW_AGENT = "followAgent";

/** How long a spotlight stays visible before fading out, in milliseconds. */
export const SPOTLIGHT_HOLD_MS = 2_200;

/** What the service worker asks the spotlight script in a tab to do. */
export type SpotlightCommand =
  { type: "show-spotlight"; label: string; selector: string | null; durationMs?: number } | { type: "clear-spotlight" };

/** What a spotlight displays in the page. */
export type SpotlightSpec = {
  label: string;
  selector: string | null;
};

const AGENT_NAMES: Record<string, string> = {
  "claude-code": "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  cursor: "Cursor",
  opencode: "OpenCode",
  grok: "Grok",
  pi: "Pi",
  goose: "Goose",
  amp: "Amp",
  copilot: "Copilot",
  kiro: "Kiro",
  augment: "Augment",
  cline: "Cline",
  "hermes-agent": "Hermes",
  kimi: "Kimi",
};

/** Short display name for an agent id, such as `"claude-code"` -> `"Claude"`. */
export function agentDisplayName(agent: string): string {
  const key = agent.trim().toLowerCase();
  if (!key) return "Agent";
  if (AGENT_NAMES[key]) return AGENT_NAMES[key];
  const base = key.replace(/-(?:code|agent|cli)$/, "");
  return base.charAt(0).toUpperCase() + base.slice(1);
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Names who is acting in the label; includes the session name when several
 *  sessions of the same agent share the tab. */
export function speakerFor(agent: string, sessionName: string, sameAgentCount: number): string {
  const base = agentDisplayName(agent);
  const name = sessionName.trim();
  if (sameAgentCount > 1 && name) return `${base} (${truncate(name, 22)})`;
  return base;
}

const WHOLE_PAGE = /^(?:html|body|:root)$/i;
const IDENT = /^[A-Za-z_-][A-Za-z0-9_-]*$/;

/** Best-effort static CSS selector referenced by an `eval` expression, such
 *  as `document.querySelector(".promo-banner")` or `getElementById("save")`. */
export function selectorFromEval(expression: string): string | null {
  const candidates: { index: number; selector: string }[] = [];

  const qs = /\bquerySelector(?:All)?\s*\(\s*(['"`])([^'"`\\]+)\1\s*\)/.exec(expression);
  if (qs && !(qs[1] === "`" && qs[2].includes("${"))) {
    const sel = qs[2].trim();
    if (sel) candidates.push({ index: qs.index, selector: sel });
  }

  const byId = /\bgetElementById\s*\(\s*(['"`])([^'"`\\]+)\1\s*\)/.exec(expression);
  if (byId && !(byId[1] === "`" && byId[2].includes("${"))) {
    const id = byId[2].trim();
    if (id) candidates.push({ index: byId.index, selector: IDENT.test(id) ? `#${id}` : `[id=${JSON.stringify(id)}]` });
  }

  const byClass = /\bgetElementsByClassName\s*\(\s*(['"`])([^'"`\\]+)\1\s*\)/.exec(expression);
  if (byClass && !(byClass[1] === "`" && byClass[2].includes("${"))) {
    const cls = byClass[2].trim();
    if (IDENT.test(cls)) candidates.push({ index: byClass.index, selector: `.${cls}` });
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => a.index - b.index);
  return candidates[0].selector;
}

/** Builds the in-page spotlight label and optional element selector for a
 *  browser command, or `null` for commands that do not inspect the page. */
export function spotlightFor(
  command: { command: string; params: Record<string, unknown> },
  who: string,
): SpotlightSpec | null {
  const params = command.params ?? {};
  switch (command.command) {
    case "dom": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      const kind = params.html ? "HTML" : params.a11y ? "accessibility" : "";
      if (raw && !WHOLE_PAGE.test(raw)) {
        const what = truncate(raw, 44);
        return { label: kind ? `${who} · reading ${what} ${kind}` : `${who} · reading ${what}`, selector: raw };
      }
      return { label: `${who} · reading page ${kind || "DOM"}`, selector: null };
    }
    case "styles": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (!raw) return null;
      return {
        label: `${who} · reading ${truncate(raw, 44)} styles`,
        selector: WHOLE_PAGE.test(raw) ? null : raw,
      };
    }
    case "source": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (!raw) return null;
      return {
        label: `${who} · reading ${truncate(raw, 44)} source`,
        selector: WHOLE_PAGE.test(raw) ? null : raw,
      };
    }
    case "a11y": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      const whole = !raw || WHOLE_PAGE.test(raw);
      return {
        label: `${who} · checking accessibility of ${whole ? "page" : truncate(raw, 44)}`,
        selector: whole ? null : raw,
      };
    }
    case "screenshot": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (raw && !WHOLE_PAGE.test(raw)) {
        return { label: `${who} · capturing ${truncate(raw, 44)}`, selector: raw };
      }
      return {
        label: params.full_page ? `${who} · capturing full page` : `${who} · capturing page`,
        selector: null,
      };
    }
    case "click": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (!raw) return null;
      const verb = params.button === "right" ? "right-clicking" : params.double ? "double-clicking" : "clicking";
      return {
        label: `${who} · ${verb} ${truncate(raw, 40)}`,
        selector: WHOLE_PAGE.test(raw) ? null : raw,
      };
    }
    case "hover": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (!raw) return null;
      return { label: `${who} · hovering over ${truncate(raw, 40)}`, selector: WHOLE_PAGE.test(raw) ? null : raw };
    }
    case "scroll": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (!raw || WHOLE_PAGE.test(raw)) return null;
      return { label: `${who} · scrolling to ${truncate(raw, 40)}`, selector: raw };
    }
    case "type": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (!raw) return null;
      return {
        label: `${who} · typing in ${truncate(raw, 40)}`,
        selector: WHOLE_PAGE.test(raw) ? null : raw,
      };
    }
    case "press": {
      const key = typeof params.key === "string" ? truncate(params.key.trim(), 24) : "";
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (!key) return null;
      if (raw && !WHOLE_PAGE.test(raw)) {
        return { label: `${who} · pressing ${key} on ${truncate(raw, 30)}`, selector: raw };
      }
      return { label: `${who} · pressing ${key}`, selector: null };
    }
    case "select": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (!raw) return null;
      return {
        label: `${who} · selecting in ${truncate(raw, 40)}`,
        selector: WHOLE_PAGE.test(raw) ? null : raw,
      };
    }
    case "upload": {
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (!raw) return null;
      return {
        label: `${who} · uploading to ${truncate(raw, 40)}`,
        selector: WHOLE_PAGE.test(raw) ? null : raw,
      };
    }
    case "drag": {
      const src = typeof params.source === "string" ? params.source.trim() : "";
      const dst = typeof params.target === "string" ? params.target.trim() : "";
      if (!src || !dst) return null;
      return {
        label: `${who} · dragging ${truncate(src, 22)} → ${truncate(dst, 22)}`,
        selector: WHOLE_PAGE.test(dst) ? null : dst,
      };
    }
    case "wait": {
      if (params.gone) return null;
      const raw = typeof params.selector === "string" ? params.selector.trim() : "";
      if (raw && !WHOLE_PAGE.test(raw)) {
        return { label: `${who} · found ${truncate(raw, 44)}`, selector: raw };
      }
      return null;
    }
    case "eval": {
      const expr = typeof params.expression === "string" ? params.expression : "";
      const found = selectorFromEval(expr);
      if (found && !WHOLE_PAGE.test(found)) {
        return { label: `${who} · running JS on ${truncate(found, 44)}`, selector: found };
      }
      return { label: `${who} · running JavaScript`, selector: null };
    }
    default:
      return null;
  }
}

/** Reads whether "Follow agent" is turned on (defaults to `true`). */
export async function getFollowAgent(): Promise<boolean> {
  const stored = await chrome.storage.local.get(FOLLOW_AGENT);
  return stored[FOLLOW_AGENT] !== false;
}

/** Persists the user's "Follow agent" setting. */
export function saveFollowAgent(follow: boolean): Promise<void> {
  return chrome.storage.local.set({ [FOLLOW_AGENT]: follow });
}
