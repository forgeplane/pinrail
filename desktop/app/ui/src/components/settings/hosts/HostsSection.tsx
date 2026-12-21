// Settings › Hosts: this computer and the servers the person added, with
// SSH or by pairing with a code. Each row has the host's state and its most
// pressing problem with the button that fixes it. A server's row opens its
// page, with its agents, its connection, its paired devices, Uninstall and
// Remove.

import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host } from "../../../api/runtime";
import { SettingsGroup } from "../layout";
import { AddHostDialog } from "./AddHostDialog";
import { DirectConnectionDialog } from "./DirectConnectionDialog";
import { HostPage } from "./HostPage";
import { HostRow } from "./HostRow";
import { InstallDialog, UninstallDialog } from "./InstallDialogs";
import { HostsPolling } from "./polling";
import { RemoveHostDialog } from "./RemoveHostDialog";
import { RenameHostDialog } from "./RenameHostDialog";
import { needsLogin } from "./format";
import type { HostActions } from "./problems";

/** How often the hosts are read again while the section is open. */
const REFRESH_MS = 3_000;

export function HostsSection({ open }: { open: boolean }) {
  const [hosts, setHosts] = useState<Host[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // the Pair with a code dialog, for a server that no longer pairs this computer
  const [pairingAgain, setPairingAgain] = useState(false);
  const [renaming, setRenaming] = useState<Host | null>(null);
  const [directing, setDirecting] = useState<Host | null>(null);
  const [removing, setRemoving] = useState<Host | null>(null);
  // the servers whose login is open in their rows
  const [loggingIn, setLoggingIn] = useState<string[]>([]);
  const [installing, setInstalling] = useState<Host | null>(null);
  const [uninstalling, setUninstalling] = useState<Host | null>(null);
  // the server whose page is open, in place of the list
  const [opened, setOpened] = useState<string | null>(null);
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
  const page = servers.find((h) => h.id === opened);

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
    onDirect: () => setDirecting(host),
    onRemove: () => setRemoving(host),
  });

  return (
    <HostsPolling value={hurry}>
      {page ? null : <p className="settings-intro">The machines Pinrail starts agents on.</p>}
      {error ? <p className="notice notice-danger">{error}</p> : null}
      {page ? (
        <HostPage
          host={page}
          loggingIn={loggingIn.includes(page.id)}
          actions={actionsOf(page)}
          onBack={() => setOpened(null)}
        />
      ) : hosts ? (
        <SettingsGroup
          caption="Hosts"
          action={
            <button type="button" className="chrome-button settings-caption-action" onClick={() => setAdding(true)}>
              <Plus size={13} /> Add a server
            </button>
          }
        >
          {hosts.map((host) => (
            <HostRow
              key={host.id}
              host={host}
              loggingIn={loggingIn.includes(host.id)}
              actions={actionsOf(host)}
              onOpen={host.kind === "local" ? undefined : () => setOpened(host.id)}
            />
          ))}
          {servers.length === 0 ? (
            <div className="hosts-empty">
              No servers yet. <b>Add a server</b> lists the hosts in your SSH config, takes a destination such as{" "}
              <span className="mono">p@box</span>, or pairs with a server by code.
            </div>
          ) : null}
        </SettingsGroup>
      ) : null}
      {adding ? (
        <AddHostDialog
          onAdded={(host) => {
            setAdding(false);
            void load();
            // a server that a key does not log in to opens its login at once,
            // and the install follows, as it does for one a key logs in to
            setAdded(host.id);
            if (needsLogin(host)) logIn(host);
            else if (host.link.install === "needed") setInstalling(host);
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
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
      {directing ? (
        <DirectConnectionDialog
          host={directing}
          onClose={() => {
            setDirecting(null);
            void load();
          }}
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
