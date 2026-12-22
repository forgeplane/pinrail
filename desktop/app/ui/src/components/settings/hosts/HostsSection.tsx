// Settings › Hosts: this computer and the servers the person added, with
// SSH or by pairing with a code, in a list beside the selected host's page.
// The list shows each host's state; the page has its problems with the
// buttons that fix them, its agents, its connection, its paired devices,
// Uninstall and Remove.

import { takeRequestedHost } from "../../../lib/hosts";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host } from "../../../api/runtime";
import { SettingsGroup } from "../layout";
import { AddHostDialog } from "./AddHostDialog";
import type { AddMode } from "./AddHostHead";
import { HostsFirstUse } from "./HostsFirstUse";
import { HostPage, LocalHostPage } from "./HostPage";
import { HostRow } from "./HostRow";
import { InstallDialog, UninstallDialog } from "./InstallDialogs";
import { HostsPolling } from "./polling";
import { RemoveHostDialog } from "./RemoveHostDialog";
import { RenameHostDialog } from "./RenameHostDialog";
import { needsLogin, stateOf } from "./format";
import { HostProblem, localProblems, type HostActions } from "./problems";

/** How often the hosts are read again while the section is open. */
const REFRESH_MS = 3_000;

export function HostsSection({ open }: { open: boolean }) {
  const [hosts, setHosts] = useState<Host[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // how the server being added is reached
  const [adding, setAdding] = useState<AddMode | null>(null);
  // the Pair with a code dialog, for a server that no longer pairs this computer
  const [pairingAgain, setPairingAgain] = useState(false);
  const [renaming, setRenaming] = useState<Host | null>(null);
  const [removing, setRemoving] = useState<Host | null>(null);
  // the servers whose login is open in their rows
  const [loggingIn, setLoggingIn] = useState<string[]>([]);
  const [installing, setInstalling] = useState<Host | null>(null);
  const [uninstalling, setUninstalling] = useState<Host | null>(null);
  // the host whose page shows beside the list, as one asked for from a
  // session's header; by default the first server with a problem
  const [opened, setOpened] = useState<string | null>(takeRequestedHost);
  // a server just added goes on to the install once it is logged in to
  const [added, setAdded] = useState<string | null>(null);

  const load = useCallback(
    () =>
      runtime.hosts().then(
        (list) => {
          setHosts(list);
          setError(null);
        },
        (e: unknown) => setError(errorMessage(e)),
      ),
    [],
  );
  // the one place that reads the hosts: every few seconds, or as often as
  // a login or an install under way asks
  const [asked, setAsked] = useState<number[]>([]);
  const hurry = useCallback((ms: number) => {
    setAsked((now) => [...now, ms]);
    return () =>
      setAsked((now) => {
        const at = now.indexOf(ms);
        return at < 0 ? now : [...now.slice(0, at), ...now.slice(at + 1)];
      });
  }, []);
  const every = Math.min(REFRESH_MS, ...asked);
  useEffect(() => {
    if (!open) return;
    void load();
    const timer = setInterval(() => void load(), every);
    return () => clearInterval(timer);
  }, [open, load, every]);

  const logIn = (host: Host) => setLoggingIn((open) => [...open.filter((id) => id !== host.id), host.id]);
  const loginDone = (id: string, loggedIn?: Host) => {
    setLoggingIn((open) => open.filter((other) => other !== id));
    void load();
    if (loggedIn && id === added && loggedIn.link.install === "needed") setInstalling(loggedIn);
  };

  const servers = (hosts ?? []).filter((h) => h.kind !== "local");
  const local = (hosts ?? []).find((h) => h.kind === "local");
  const troubled = servers.find((h) => ["warn", "danger"].includes(stateOf(h).tone));
  const selected =
    (hosts ?? []).find((h) => h.id === opened) ??
    troubled ??
    servers[0] ??
    (hosts ?? []).find((h) => h.kind === "local");

  const actionsOf = (host: Host): HostActions => ({
    onLogIn: () => logIn(host),
    onLoginDone: (loggedIn) => loginDone(host.id, loggedIn),
    onInstall: () => setInstalling(host),
    onUninstall: () => setUninstalling(host),
    onTryAgain: () => runtime.checkHost(host.id).then(load, (e: unknown) => setError(errorMessage(e))),
    onTakeOver: () => void runtime.takeOverHost(host.id).then(load, (e: unknown) => setError(errorMessage(e))),
    onReconnect: () => void runtime.reconnectHost(host.id).then(load, (e: unknown) => setError(errorMessage(e))),
    onPairAgain: () =>
      host.kind === "direct"
        ? setPairingAgain(true)
        : void runtime.pairHostAgain(host.id).then(load, (e: unknown) => setError(errorMessage(e))),
    onRename: () => setRenaming(host),
    onChanged: () => void load(),
    onRemove: () => setRemoving(host),
  });

  const onAdded = (host: Host) => {
    setAdding(null);
    void load();
    // a server that a key does not log in to opens its login at once, and
    // the install follows, as it does for one a key logs in to
    setAdded(host.id);
    // its page shows the steps that remain
    setOpened(host.id);
    if (needsLogin(host)) logIn(host);
    else if (host.link.install === "needed") setInstalling(host);
  };

  return (
    <HostsPolling value={hurry}>
      {error ? <p className="notice notice-danger">{error}</p> : null}
      {!hosts ? null : servers.length === 0 ? (
        <>
          <div className="hosts-head">
            <p className="settings-intro">The computers Pinrail starts agents on.</p>
            <button type="button" className="chrome-button" onClick={() => setAdding("ssh")}>
              <Plus size={13} /> Add a server
            </button>
          </div>
          {local
            ? localProblems(local, actionsOf(local).onTakeOver).map((problem, i) => (
                <HostProblem key={i} problem={problem} />
              ))
            : null}
          <SettingsGroup>
            <HostsFirstUse onAdd={setAdding} onAdded={onAdded} />
          </SettingsGroup>
        </>
      ) : (
        <div className="hosts-split">
          <nav className="hosts-list" aria-label="Hosts">
            {hosts.map((host) => (
              <HostRow
                key={host.id}
                host={host}
                selected={host.id === selected?.id}
                onSelect={() => setOpened(host.id)}
              />
            ))}
            <button type="button" className="hosts-add" onClick={() => setAdding("ssh")}>
              <Plus size={13} /> Add a server
            </button>
          </nav>
          <div className="hosts-detail">
            {!selected ? null : selected.kind === "local" ? (
              <LocalHostPage host={selected} actions={actionsOf(selected)} />
            ) : (
              <HostPage
                key={selected.id}
                host={selected}
                loggingIn={loggingIn.includes(selected.id)}
                actions={actionsOf(selected)}
              />
            )}
          </div>
        </div>
      )}
      {adding ? <AddHostDialog mode={adding} onAdded={onAdded} onClose={() => setAdding(null)} /> : null}
      {pairingAgain ? (
        <AddHostDialog
          mode="code"
          onAdded={() => {
            setPairingAgain(false);
            void load();
          }}
          onClose={() => setPairingAgain(false)}
        />
      ) : null}
      {renaming ? (
        <RenameHostDialog
          host={renaming}
          onRenamed={() => {
            setRenaming(null);
            void load();
          }}
          onClose={() => setRenaming(null)}
        />
      ) : null}
      {installing ? (
        <InstallDialog
          host={hosts?.find((h) => h.id === installing.id) ?? installing}
          onDone={() => {
            setInstalling(null);
            void load();
          }}
        />
      ) : null}
      {uninstalling ? (
        <UninstallDialog
          host={uninstalling}
          onDone={() => {
            setUninstalling(null);
            void load();
          }}
        />
      ) : null}
      {removing ? (
        <RemoveHostDialog
          host={removing}
          onRemoved={() => {
            setRemoving(null);
            void load();
          }}
          onClose={() => setRemoving(null)}
        />
      ) : null}
    </HostsPolling>
  );
}
