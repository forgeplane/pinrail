// Formats a picked element or region (from either the live picker or a
// recorded SentPick) as concise Markdown ready to paste into any chat or agent.

import type { PickSource } from "./pick";

/** Accepts either a live `Pick` or a server-recorded `SentPick`. */
export type CopyablePick = {
  kind: "element" | "region";
  selector?: string;
  tag?: string;
  id?: string | null;
  classes?: string[];
  text?: string;
  html?: string;
  role?: string | null;
  name?: string | null;
  styles?: Record<string, string>;
  component?: PickSource | null;
  comment?: string;
  frame?: { selector: string | null; url: string };
  page?: { url: string; title: string };
  rect?: { x: number; y: number; width: number; height: number };
  elements?: { selector: string; tag?: string; id?: string | null; classes?: string[] }[];
};

/** Chooses a backtick fence longer than any run of backticks inside `body`. */
function fenceFor(body: string): string {
  let max = 2;
  for (const match of body.matchAll(/`+/g)) {
    if (match[0].length > max) max = match[0].length;
  }
  return "`".repeat(max + 1);
}

function formatLocation(source: PickSource): string | null {
  if (!source.file) return null;
  if (source.line == null) return source.file;
  return source.column != null ? `${source.file}:${source.line}:${source.column}` : `${source.file}:${source.line}`;
}

function formatComponent(source: PickSource | null | undefined): string | null {
  if (!source) return null;
  const parts: string[] = [];
  if (source.names?.length) {
    const [head, ...rest] = source.names;
    parts.push(rest.length ? `\`${head}\` in ${rest.map((n) => `\`${n}\``).join(" → ")}` : `\`${head}\``);
  }
  const loc = formatLocation(source);
  if (loc) parts.push(`\`${loc}\``);
  if (source.caller) {
    const used = source.caller.line ? `${source.caller.file}:${source.caller.line}` : source.caller.file;
    parts.push(`used at \`${used}\``);
  }
  if (!parts.length) return null;
  const fw = source.framework ? ` (${source.framework})` : "";
  return `${parts.join(" — ")}${fw}`;
}

/** Formats a pick's context (selector, page, component/file, styles and HTML) as Markdown. */
export function formatPickMarkdown(pick: CopyablePick): string {
  const lines: string[] = [];

  if (pick.kind === "region") {
    const w = Math.round(pick.rect?.width ?? 0);
    const h = Math.round(pick.rect?.height ?? 0);
    lines.push(`## Region (${w}×${h} px)`, "");
    if (pick.page?.url) {
      lines.push(
        pick.page.title ? `- **Page:** ${pick.page.title} (\`${pick.page.url}\`)` : `- **Page:** \`${pick.page.url}\``,
      );
    }
    if (pick.rect) {
      lines.push(`- **Box:** ${w}×${h} px at (${Math.round(pick.rect.x)}, ${Math.round(pick.rect.y)})`);
    }
    if (pick.frame?.url) {
      lines.push(
        pick.frame.selector
          ? `- **Frame:** \`${pick.frame.selector}\` (\`${pick.frame.url}\`)`
          : `- **Frame:** \`${pick.frame.url}\``,
      );
    }
    if (pick.comment?.trim()) {
      lines.push(`- **Note:** ${pick.comment.trim()}`);
    }
    const elements = pick.elements ?? [];
    if (elements.length) {
      lines.push("- **Elements inside:**");
      for (const el of elements) {
        const tag = el.tag ? ` (\`<${el.tag}>\`)` : "";
        lines.push(`  - \`${el.selector}\`${tag}`);
      }
    }
    return `${lines.join("\n")}\n`;
  }

  const selector = pick.selector || (pick.tag ? `<${pick.tag}>` : "Element");
  lines.push(`## \`${selector}\``, "");

  if (pick.page?.url) {
    lines.push(
      pick.page.title ? `- **Page:** ${pick.page.title} (\`${pick.page.url}\`)` : `- **Page:** \`${pick.page.url}\``,
    );
  }
  if (pick.frame?.url) {
    lines.push(
      pick.frame.selector
        ? `- **Frame:** \`${pick.frame.selector}\` (\`${pick.frame.url}\`)`
        : `- **Frame:** \`${pick.frame.url}\``,
    );
  }
  const comp = formatComponent(pick.component);
  if (comp) lines.push(`- **Component:** ${comp}`);

  if (pick.tag) {
    const cls = pick.classes?.length ? ` class="${pick.classes.join(" ")}"` : "";
    const text = pick.text?.trim() ? ` "${pick.text.replace(/\s+/g, " ").trim()}"` : "";
    const a11y: string[] = [];
    if (pick.role) a11y.push(`role: ${pick.role}`);
    if (pick.name) a11y.push(`name: "${pick.name}"`);
    const a11ySuffix = a11y.length ? ` (${a11y.join(", ")})` : "";
    lines.push(`- **Element:** \`<${pick.tag}${cls}>\`${text}${a11ySuffix}`);
  }

  if (pick.rect) {
    lines.push(
      `- **Box:** ${Math.round(pick.rect.width)}×${Math.round(pick.rect.height)} px at (${Math.round(pick.rect.x)}, ${Math.round(pick.rect.y)})`,
    );
  }

  if (pick.comment?.trim()) {
    lines.push(`- **Note:** ${pick.comment.trim()}`);
  }

  if (pick.styles) {
    const entries = Object.entries(pick.styles).filter(([, value]) => Boolean(value));
    if (entries.length) {
      lines.push(`- **Styles:** \`${entries.map(([k, v]) => `${k}: ${v}`).join("; ")}\``);
    }
  }

  if (pick.html?.trim()) {
    const html = pick.html.trim();
    const fence = fenceFor(html);
    lines.push("", `${fence}html`, html, fence);
  }

  return `${lines.join("\n")}\n`;
}

/** Writes text to the clipboard, falling back to an off-screen textarea when `navigator.clipboard` is unavailable. */
export async function copyText(text: string, doc: Document = document): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback (e.g. non-secure http:// origin)
  }
  try {
    const area = doc.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-9999px";
    area.style.left = "-9999px";
    area.style.opacity = "0";
    (doc.body ?? doc.documentElement).appendChild(area);
    area.focus();
    area.select();
    const ok = doc.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
