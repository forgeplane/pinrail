// Settings › Browser: whether agents may open tabs of their own, and the
// browser extensions paired with Pinrail, what each may do and when it was
// last used, and Remove, which stops its access.

import { Check, ChevronDown, Globe, Monitor, PanelsTopLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../../api/client";
import type { BrowserExtension } from "../../api/types";
import { stamp } from "../../lib/format";
import { OPTIONAL_SCOPES, scopeLabel } from "../../lib/browserScopes";
import { useNoticeCount } from "../../state/live";
import { useSettings } from "../../state/settings";
import { Toggle } from "./controls";
import { SettingsGroup, SettingsPage, SettingsRow } from "./layout";

export function BrowserSection() {
  const [extensions, setExtensions] = useState<BrowserExtension[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const changes = useNoticeCount((notice) => notice.kind === "browser_extensions_changed");
  const { settings, update } = useSettings();

  useEffect(() => {
    let gone = false;
    api.browserExtensions().then(
      ({ extensions }) => {
        if (gone) return;
        setExtensions(extensions);
        setError(null);
      },
      (e: unknown) => {
        if (!gone) setError(errorMessage(e));
      },
    );
    return () => {
      gone = true;
    };
  }, [changes]);

  const browsers = [...(extensions ?? [])].sort(
    (a, b) => Date.parse(b.last_used_at ?? b.created_at) - Date.parse(a.last_used_at ?? a.created_at),
  );
  const counts = new Map<string, number>();
  for (const { browser } of browsers) counts.set(browser, (counts.get(browser) ?? 0) + 1);

  return (
    <SettingsPage title="Browser">
      {error ? (
        <p className="notice notice-danger" role="alert">
          {error}
        </p>
      ) : null}
      <SettingsGroup caption="Agent tabs" icon={<PanelsTopLeft size={16} />}>
        <SettingsRow
          label="Let agents open tabs"
          description="Agents test pages in a separate tab group named after the session."
        >
          <Toggle
            label="Let agents open tabs"
            checked={settings.browser.agent_tabs}
            onChange={(on) => update({ browser: { agent_tabs: on } })}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup caption="Connected browsers" icon={<Globe size={16} />}>
        {!extensions && !error ? (
          <p className="browser-loading" role="status">
            Loading browsers…
          </p>
        ) : null}
        {extensions?.length === 0 ? (
          <SettingsRow
            label="No browser is connected"
            description="Install the Pinrail browser extension and connect it from its side panel. You approve each browser here in Pinrail."
          />
        ) : null}
        {browsers.map((extension) => (
          <BrowserConnection
            key={extension.id}
            extension={extension}
            duplicate={(counts.get(extension.browser) ?? 0) > 1}
            onRemoved={() => setExtensions((list) => list?.filter((e) => e.id !== extension.id) ?? null)}
          />
        ))}
      </SettingsGroup>
    </SettingsPage>
  );
}

function BrowserConnection({
  extension,
  duplicate,
  onRemoved,
}: {
  extension: BrowserExtension;
  duplicate: boolean;
  onRemoved: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setRemoving(true);
    setError(null);
    try {
      await api.removeBrowserExtension(extension.id);
      onRemoved();
    } catch (e) {
      setError(errorMessage(e, "The browser could not be removed."));
      setRemoving(false);
    }
  };
  const { browser, scopes, created_at, last_used_at } = extension;
  const connected = `Connected ${stamp(created_at)}`;
  return (
    <div className="browser-connection">
      <button type="button" className="settings-row" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className="settings-row-icon">
          <Monitor size={17} aria-hidden="true" />
        </span>
        <span className="settings-text">
          <span className="settings-label">{browser}</span>
          <span className="settings-desc">
            <span>{last_used_at ? `Last used ${stamp(last_used_at)}` : "Not used yet"}</span>
            {duplicate && <span>{connected}</span>}
          </span>
        </span>
        <span className="browser-count">{scopes.length === 1 ? "1 permission" : `${scopes.length} permissions`}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {expanded && (
        <div className="browser-access">
          <div className="browser-permissions">
            <Permissions title="Always included" scopes={scopes.filter((s) => !OPTIONAL_SCOPES.has(s))} />
            <Permissions title="Chosen during pairing" scopes={scopes.filter((s) => OPTIONAL_SCOPES.has(s))} />
          </div>
          {error && (
            <p className="notice notice-danger" role="alert">
              {error}
            </p>
          )}
          <div className="browser-remove">
            <span>{duplicate ? "Removing this browser ends its access immediately." : connected}</span>
            <button type="button" className="chrome-button button-danger" onClick={remove} disabled={removing}>
              {removing ? "Removing…" : "Remove"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Permissions({ title, scopes }: { title: string; scopes: string[] }) {
  if (!scopes.length) return null;
  return (
    <div>
      <h4>{title}</h4>
      <ul>
        {scopes.map((scope) => (
          <li key={scope}>
            <Check size={14} aria-hidden="true" />
            {scopeLabel(scope)}
          </li>
        ))}
      </ul>
    </div>
  );
}
