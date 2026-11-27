// Settings › Browser: the browser extensions paired with Pinrail, what each
// may do and when it was last used, and Remove, which stops its access.

import { useEffect, useState } from "react";
import { api, errorMessage } from "../../api/client";
import type { BrowserExtension } from "../../api/types";
import { scopeLabel } from "../../lib/browserScopes";
import { useNoticeCount } from "../../state/live";
import { SettingsGroup, SettingsPage, SettingsRow } from "./layout";

export function BrowserSection() {
  const [extensions, setExtensions] = useState<BrowserExtension[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const changes = useNoticeCount((notice) => notice.kind === "browser_extensions_changed");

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

  const remove = (extension: BrowserExtension) =>
    api.removeBrowserExtension(extension.id).then(
      () => setExtensions((list) => list?.filter((e) => e.id !== extension.id) ?? null),
      (e: unknown) => setError(errorMessage(e, "The browser could not be removed.")),
    );

  return (
    <SettingsPage title="Browser">
      {error ? (
        <p className="notice notice-danger" role="alert">
          {error}
        </p>
      ) : null}
      <SettingsGroup caption="Connected browsers">
        {extensions?.length === 0 ? (
          <SettingsRow
            label="No browser is connected"
            description="Install the Pinrail browser extension and connect it from its side panel. You approve each browser here in Pinrail."
          />
        ) : null}
        {extensions?.map((extension) => (
          <SettingsRow
            key={extension.id}
            label={extension.browser}
            description={
              extension.last_used_at ? `Last used ${new Date(extension.last_used_at).toLocaleString()}` : "Not used yet"
            }
            note={
              <ul className="browser-scopes">
                {extension.scopes.map((scope) => (
                  <li key={scope}>{scopeLabel(scope)}</li>
                ))}
              </ul>
            }
          >
            <button type="button" className="chrome-button button-danger" onClick={() => remove(extension)}>
              Remove
            </button>
          </SettingsRow>
        ))}
      </SettingsGroup>
    </SettingsPage>
  );
}
