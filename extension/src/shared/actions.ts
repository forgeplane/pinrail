// Human-readable activity summaries for structured browser action and wait
// commands. Never includes typed text (which may be a password) or full local
// paths of uploaded files.

function clip(text: string, max = 48): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function basename(filePath: string): string {
  const parts = filePath.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

/** Builds an auditable, privacy-safe summary shown in the side panel's activity log, or `undefined` for read commands. */
export function activityLabel(command: string, params: Record<string, unknown>): string | undefined {
  switch (command) {
    case "click": {
      const sel = clip(String(params.selector ?? ""));
      const button = String(params.button ?? "left");
      const clicks = params.double ? 2 : Number(params.count ?? 1);
      const verb =
        button === "right"
          ? "Right-clicked"
          : button === "middle"
            ? "Middle-clicked"
            : clicks === 2
              ? "Double-clicked"
              : clicks === 3
                ? "Triple-clicked"
                : "Clicked";
      return `${verb} ${sel}`;
    }
    case "type": {
      const sel = clip(String(params.selector ?? ""));
      const len = typeof params.text === "string" ? params.text.length : 0;
      return `Typed into ${sel} (${len} ${len === 1 ? "char" : "chars"})`;
    }
    case "press": {
      const key = clip(String(params.key ?? ""), 32);
      const sel = typeof params.selector === "string" && params.selector.trim() ? clip(params.selector, 32) : "";
      return sel ? `Pressed ${key} on ${sel}` : `Pressed ${key}`;
    }
    case "select": {
      const sel = clip(String(params.selector ?? ""));
      const values = Array.isArray(params.values) ? params.values.map((v) => clip(String(v), 20)) : [];
      const chosen = values.length ? values.map((v) => `"${v}"`).join(", ") : "";
      return chosen ? `Selected ${chosen} in ${sel}` : `Selected in ${sel}`;
    }
    case "upload": {
      const sel = clip(String(params.selector ?? ""));
      const files = Array.isArray(params.files) ? params.files.map((f) => basename(String(f))) : [];
      const shown =
        files.length === 1 ? clip(files[0], 28) : `${files.length} ${files.length === 1 ? "file" : "files"}`;
      return `Uploaded ${shown} to ${sel}`;
    }
    case "hover":
      return `Hovered over ${clip(String(params.selector ?? ""))}`;
    case "drag": {
      const src = clip(String(params.source ?? ""), 28);
      const dst = clip(String(params.target ?? ""), 28);
      return `Dragged ${src} to ${dst}`;
    }
    case "dialog": {
      return params.action === "dismiss" ? "Dismissed dialog" : "Accepted dialog";
    }
    case "throttle": {
      const network = typeof params.network === "string" ? params.network : "";
      const cpu = Number(params.cpu ?? 1);
      const slowed = [network ? `network to ${network}` : "", cpu > 1 ? `CPU ${cpu}×` : ""].filter(Boolean);
      return slowed.length ? `Slowed ${slowed.join(" and ")}` : "Set the network and CPU back to normal";
    }
    case "wait": {
      const sel = typeof params.selector === "string" && params.selector.trim() ? clip(params.selector, 32) : "";
      const txt = typeof params.text === "string" && params.text ? `"${clip(params.text, 28)}"` : "";
      const target = [sel, txt].filter(Boolean).join(" ");
      return params.gone ? `Waited for ${target} to disappear` : `Waited for ${target}`;
    }
    default:
      return undefined;
  }
}
