// Settings › Hosts: this computer and the servers the person added, with
// SSH or by pairing with a code, in a list beside the selected host's page.
// The list shows what runs on each host, or what is wrong; the page has
// what runs there, its agents and its connection, or the step that keeps
// it from being ready.

import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host } from "../../../api/runtime";
import { takeRequestedHost } from "../../../lib/hosts";
import { useOpenShells } from "../../../lib/useOpenShells";
import { useRunning } from "../../../lib/useRunning";
import { SettingsPage } from "../layout";
import { AddHostDialog } from "./AddHostDialog";
import type { AddMode } from "./AddHostHead";
import { HostsFirstUse } from "./HostsFirstUse";
import { HostPage, LocalHostPage } from "./HostPage";
import { HostRow } from "./HostRow";
import { HostsPolling } from "./polling";
import { RemoveHostDialog } from "./RemoveHostDialog";
import { RenameHostDialog } from "./RenameHostDialog";
import { TakeOverDialog } from "./TakeOverDialog";
import { UninstallDialog } from "./UninstallDialog";
import { needsLogin, stateOf, type Install, onWindows } from "./format";
import { type HostActions } from "./problems";

/** How often the hosts are read again while the section is open. */
const REFRESH_MS = 3_000;

export function HostsSection({ open, onLeave }: { open: boolean; /** closes Settings */ onLeave: () => void }) {
  const { running, reload: reloadRunning } = useRunning(open);
  const { shells, reload: reloadShells } = useOpenShells(open);
  const runningOn = (host: Host) => running?.filter((r) => r.run.host === host.id) ?? null;
  const [read, setHosts] = useState<Host[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // how the server being added is reached
  const [adding, setAdding] = useState<AddMode | null>(null);
  // the Pair with a code dialog, for a server that no longer pairs this computer
  const [pairingAgain, setPairingAgain] = useState<Host | null>(null);
  const [renaming, setRenaming] = useState<Host | null>(null);
  const [takingOver, setTakingOver] = useState<Host | null>(null);
  const [removing, setRemoving] = useState<Host | null>(null);
  // the servers whose login is open in their rows
  const [loggingIn, setLoggingIn] = useState<string[]>([]);
  // the installs started here, by host, until each ends well
  const [installs, setInstalls] = useState<Record<string, Install>>({});
  // an install shows from the click, before the core says that it runs
  const hosts =
    read?.map((h) =>
      installs[h.id]?.busy && h.link.install !== "installing"
        ? { ...h, link: { ...h.link, install: "installing" as const } }
        : h,
    ) ?? null;
  const [uninstalling, setUninstalling] = useState<Host | null>(null);
  // the host whose page shows beside the list, as one asked for from a
  // session's header; by default the first server with a problem
  const [opened, setOpened] = useState<string | null>(takeRequestedHost);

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
  const loginDone = (id: string) => {
    setLoggingIn((open) => open.filter((other) => other !== id));
    void load();
  };

  const servers = (hosts ?? []).filter((h) => h.kind !== "local");
  const troubled = servers.find((h) => ["warn", "danger"].includes(stateOf(h).tone));
  const selected =
    (hosts ?? []).find((h) => h.id === opened) ??
    troubled ??
    servers[0] ??
    (hosts ?? []).find((h) => h.kind === "local");

  // the host's page shows the progress, and why it failed
  const install = async (host: Host) => {
    const kind = host.link.install === "upgrade" || host.link.install === "current" ? host.link.install : "needed";
    const set = (now: Install) => setInstalls((all) => ({ ...all, [host.id]: now }));
    set({ kind, busy: true, problem: null });
    const problem = await runtime.installHost(host.id).then(() => null, errorMessage);
    await load();
    set({ kind, busy: false, problem });
  };

  const actionsOf = (host: Host): HostActions => ({
    onLogIn: () => logIn(host),
    onLoginDone: () => loginDone(host.id),
    onInstall: () => void install(host),
    onUninstall: () => setUninstalling(host),
    onTryAgain: () => runtime.checkHost(host.id).then(load, (e: unknown) => setError(errorMessage(e))),
    onTakeOver: () => setTakingOver(host),
    onReconnect: () => void runtime.reconnectHost(host.id).then(load, (e: unknown) => setError(errorMessage(e))),
    onPairAgain: () =>
      host.kind === "direct"
        ? setPairingAgain(host)
        : void runtime.pairHostAgain(host.id).then(load, (e: unknown) => setError(errorMessage(e))),
    onRename: () => setRenaming(host),
    onIcon: (icon) => void runtime.setHostIcon(host.id, icon).then(load, (e: unknown) => setError(errorMessage(e))),
    onChanged: () => void load(),
    onRemove: () => setRemoving(host),
  });

  const onAdded = (host: Host) => {
    setAdding(null);
    void load();
    // its page shows the steps that remain, and one that a key does not log
    // in to opens its login at once
    setOpened(host.id);
    if (needsLogin(host)) logIn(host);
  };

  return (
    <HostsPolling value={hurry}>
      {error ? <p className="notice notice-danger">{error}</p> : null}
      {!hosts ? (
        <SettingsPage title="Hosts">{null}</SettingsPage>
      ) : (
        <div className="hosts-split">
          <nav className="hosts-list" aria-label="Hosts">
            <h2 data-setting="page:Hosts">Hosts</h2>
            {hosts.map((host) => (
              <HostRow
                key={host.id}
                host={host}
                running={runningOn(host)}
                selected={host.id === selected?.id}
                onSelect={() => setOpened(host.id)}
              />
            ))}
            <button type="button" className="hosts-add" onClick={() => setAdding("ssh")}>
              <Plus size={13} /> Add a remote host
            </button>
          </nav>
          <div className="hosts-detail">
            {!selected ? null : selected.kind === "local" ? (
              <LocalHostPage
                host={selected}
                running={runningOn(selected)}
                onStopped={reloadRunning}
                shells={shells?.filter((s) => s.host === selected.id) ?? []}
                onReloadShells={reloadShells}
                actions={actionsOf(selected)}
                onLeave={onLeave}
                addFirst={servers.length ? null : <HostsFirstUse onAdd={setAdding} onAdded={onAdded} />}
              />
            ) : (
              <HostPage
                key={selected.id}
                host={selected}
                running={runningOn(selected)}
                onStopped={reloadRunning}
                shells={shells?.filter((s) => s.host === selected.id) ?? []}
                onReloadShells={reloadShells}
                loggingIn={loggingIn.includes(selected.id)}
                install={installs[selected.id]}
                onLeave={onLeave}
                actions={actionsOf(selected)}
              />
            )}
          </div>
        </div>
      )}
      {adding ? <AddHostDialog mode={adding} onAdded={onAdded} onClose={() => setAdding(null)} /> : null}
      {takingOver ? (
        <TakeOverDialog
          host={takingOver}
          onClose={() => setTakingOver(null)}
          onConfirm={() => {
            setTakingOver(null);
            void runtime.takeOverHost(takingOver.id).then(load, (e: unknown) => setError(errorMessage(e)));
          }}
        />
      ) : null}
      {pairingAgain ? (
        <AddHostDialog
          mode="code"
          windows={onWindows(pairingAgain)}
          onAdded={() => {
            setPairingAgain(null);
            void load();
          }}
          onClose={() => setPairingAgain(null)}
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
