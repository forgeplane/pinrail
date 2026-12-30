import { KeyRound, QrCode } from "lucide-react";
import { useEffect, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type SshConfigHost } from "../../../api/runtime";
import { SettingsGroup } from "../layout";
import type { AddMode } from "./AddHostHead";

/** On this computer's page before the first server: the two ways to add
 *  one, and the hosts in the person's SSH config, each added with one click. */
export function HostsFirstUse({ onAdd, onAdded }: { onAdd: (mode: AddMode) => void; onAdded: (host: Host) => void }) {
  const [config, setConfig] = useState<SshConfigHost[]>([]);
  // the alias being added
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    runtime.sshConfigHosts().then(
      (hosts) => setConfig(hosts.filter((h) => !h.added)),
      () => setConfig([]),
    );
  }, []);

  const add = async (alias: string) => {
    setBusy(alias);
    setProblem(null);
    try {
      const host = await runtime.addHost(alias);
      onAdded(await runtime.checkHost(host.id).catch(() => host));
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsGroup caption="Add a remote host">
      <div className="hosts-first-use">
        <div className="hosts-ways">
          <div className="hosts-way">
            <KeyRound size={16} aria-hidden="true" />
            <div className="hosts-way-text">
              <b>A host you reach with SSH</b>
              <span>Pinrail logs in with your SSH setup and installs itself there.</span>
            </div>
            <button type="button" className="chrome-button" onClick={() => onAdd("ssh")}>
              Add with SSH
            </button>
          </div>
          <div className="hosts-way">
            <QrCode size={16} aria-hidden="true" />
            <div className="hosts-way-text">
              <b>A host without SSH from here</b>
              <span>Install Pinrail&apos;s host there, then pair this computer with the code it shows.</span>
            </div>
            <button type="button" className="chrome-button" onClick={() => onAdd("code")}>
              Pair with a code
            </button>
          </div>
        </div>
        {config.length ? (
          <div className="hosts-config" data-testid="hosts-config">
            <span className="host-field-label">From ~/.ssh/config</span>
            {config.map((h) => (
              <div key={h.alias} className="hosts-config-host">
                <span className="ssh-config-text">
                  <span className="ssh-config-alias">{h.alias}</span>
                  {h.hostname || h.user ? (
                    <span className="ssh-config-where mono">{[h.hostname, h.user].filter(Boolean).join(" · ")}</span>
                  ) : null}
                </span>
                <button
                  type="button"
                  className="chrome-button"
                  aria-label={`Add ${h.alias}`}
                  disabled={busy !== null}
                  onClick={() => void add(h.alias)}
                >
                  {busy === h.alias ? "Connecting…" : "Add"}
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {problem ? <p className="notice notice-danger">{problem}</p> : null}
      </div>
    </SettingsGroup>
  );
}
