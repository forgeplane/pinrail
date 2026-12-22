---
title: Servers
description: "Add a server to run agents and terminals on, over SSH or paired with a code, connect to it directly, and remove it."
---

Pinrail can start agents and [terminals](/docs/using/terminals/) on other machines, such as a build server or a computer at home. *Settings › Hosts* lists this computer and every server that you add. A session on a server shows the server's name in the sidebar and in its header, and **New session** has a **Host** choice for it.

Pinrail runs a [terminal host](/docs/concepts/terminal-host/) on each server, as it does on this computer. The app connects to that host, and the agents keep running on the server when the connection drops or the app quits.

## Adding a server

Click **Add a server** in *Settings › Hosts*. The dialog offers two ways for Pinrail to reach the host. Before you add the first server, the list shows the two ways as cards, and lists the hosts in your `~/.ssh/config`, each with **Add**.

### With SSH

Choose **With SSH** when you can log in to the server with `ssh`. Type its destination, such as `me@build.example.com`, or pick it from the hosts in your SSH config, which are listed under the field as you type, and click **Add**. Pinrail first checks that it can reach the server. If it cannot, the dialog shows what `ssh` said, so that you can correct the destination and click **Check again**, or click **Add it anyway**. Once the server is added, its page opens with the steps that remain. If you paste a pairing link in the field, the dialog switches to **Pair with a code**.

Pinrail uses your SSH config, your keys and your SSH agent, as `ssh` does in your terminal. If the server needs a password or a two-factor code, a terminal opens on its page, where you log in once. Later, its row shows **Log in** when it needs a login again. Pinrail then keeps that connection open and uses it for the server.

Once Pinrail can log in, the row shows how many agents it found on the server. When the server is ready, its page offers **Start an agent on** the server. If Pinrail is not installed there, the row shows **Pinrail not installed**: click **Install Pinrail**. Pinrail can install itself on a Linux server, and on a Mac with the same kind of processor as this computer. Once it is installed, the app connects to the server, and the row shows **Connected**.

On a Linux server, Pinrail also turns on lingering for your user, so that the agents keep running after you log out. If the server does not allow it, the row shows the command to run there.

When a server needs something from you, its row shows the most pressing problem with the button that fixes it: first what stops agents from starting there, then what could stop them later, then an agent whose reporting needs an update or is not set up. Click **+1 more** to see the others. Click a server's row to open its page. At the top, the page shows the steps that make the server ready: Pinrail reaches it, logs in to it or is paired with it, runs on it, and finds its agents. The first step that failed shows what went wrong and the button that fixes it, and a warning, such as agents that stop when you log out, shows on its step. The page also shows the agents on the server, how it is connected, its system and Pinrail version with **Reinstall**, and the devices paired with it.

### Pair with a code

Choose **Pair with a code** when you cannot reach the server with SSH from this computer, or do not want to. The server then accepts only a direct connection, as [The direct connection](#the-direct-connection) describes.

1. On the server, install Pinrail's host:

   ```sh
   curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server
   ```

   On Linux, this installs `pinrail-host` and `pinrail` in `~/.local/share/pinrail/bin`, with links in `~/.local/bin`. On macOS, it installs the Pinrail app. In both cases it installs a user service that starts the host, as [The service on a server](#the-service-on-a-server) describes.

2. On the server, run:

   ```sh
   pinrail-host pair-code
   ```

   It prints a link that starts with `pinrail://pair?`. The link works once, for 5 minutes.

3. In Pinrail, paste the link into **Pairing link**, and click **Pair**. Pinrail shows a code of six digits.

4. On the server, check that `pair-code` shows the same code, and confirm it there.

The host listens for the connection on the address you name with `--address`. Without it, the host uses the address that it already listens on, else this machine's Tailscale address, else its address on the local network. It uses a public address only when you name it with `--address`, and then asks you first. The port is 47620 unless you set another with `--port`.

## Agents on a server

When you add a server, Pinrail sets up each agent that it finds there, so that the agent reports its status to Pinrail. An agent that already has a `pinrail` skill of your own is left alone. When Pinrail updates, it also updates the skill and hooks of the connected agents on each server. Turn off **Set up agents automatically** in *Settings › Agents* to set up and update agents yourself.

A server's page lists its agents, with **Set up reporting**, **Update** or **Stop reporting** for each. In *Settings › Agents*, each agent lists the servers that it is on. A check mark shows that it reports to Pinrail there, and an arrow shows that an update is available. Click a server to change the agent there. **Update all** updates the agents on this computer and on every connected server.

When a session's server is not connected, the session's header says why, for example that the server is in use by another computer. Click it to see the step that failed, and to open the server's page in *Settings › Hosts*.

## What a paired computer can do

A computer that Pinrail connects to a server can start any program there, as your user on the server. Pairing a computer with a server therefore gives it what an SSH login to the server gives. Pair only computers that you would let log in to the server.

This computer proves who it is with the key in the file `device-key` in Pinrail's data directory. Anyone who has a copy of that file can open a shell on every server that this computer is paired with, as with an SSH key that has no passphrase. Pinrail makes the data directory readable only by your user account. Do not copy the file to places that other people can read.

## The direct connection

Over a direct connection, Pinrail reaches the server's host without SSH, for example over Tailscale, the local network or a VPN. The connection is encrypted, and the host accepts only the devices paired with it.

To turn it on for a server that you added with SSH, open the server's page by clicking its row while the server is connected. Under **Route**, choose an address that the server has, or **Another address**, such as one on a VPN, and click **Save**. The port is 47620 unless you change it with **Change port**, and must be from 1024 to 65535. Pinrail pairs this computer with each server that it connects to over SSH, so the server already accepts this computer.

- The row shows how the server is connected: **Direct over Tailscale**, **Direct**, or **Over SSH**.
- When the address cannot be reached, Pinrail connects over SSH, and it switches back to the direct connection once that works again.
- While the direct connection is on, the host listens on that address and port all the time, also while the app is closed, and it does not exit when it is idle.
- An address that is not on Tailscale or the local network may be reachable from the internet. The dialog says so. Choose such an address only if a firewall limits who can reach the port.

To change the address or the port, choose another one and click **Save**. To stop listening, choose **Over SSH** and click **Save**. For a server paired with a code, which has no SSH route, Pinrail checks that this computer can reach the new address before the host stops listening on the old one.

## Paired devices

The server's page lists the devices paired with the server, with the date each was paired. Click **Unpair** beside a device to stop it from connecting directly. A device with an SSH key for the server can still log in with SSH and pair again from there. To prevent that, remove its SSH key from the server too.

When another computer removes this one, the row shows **No longer paired**. Pinrail then connects to the server over SSH only, if it can. Click **Pair again** to pair this computer again. If this computer was removed while it was not connected, a server paired with a code cannot say so: the row says that the server keeps refusing this computer, and offers **Pair again** as well.

A server works with one computer at a time. When Pinrail on another computer is using the server, the row shows **In use**, and **Take over** connects this computer instead. Once the other computer stops using the server, this computer connects to it again on its own.

## Upgrading a server

When a server has an older Pinrail than the app:

- For a server added with SSH, click **Upgrade Pinrail** in its row.
- For a server paired with a code, the row shows the command to run on the server, which runs `install.sh --server` again.

When a server has a newer Pinrail than the app, the row says so. Update the app, then click **Try again**.

## Removing a server

Click **Remove** on the server's page, or choose **Remove** in the menu of its row. Pinrail forgets the server and tells its host to forget this computer. Sessions that ran on the server stay in Pinrail, and you can add the server again later. If Pinrail cannot reach the server, the dialog shows the command to run there to remove this computer from its paired devices.

Removing a server leaves Pinrail installed there. To delete Pinrail from a server added with SSH, click **Uninstall Pinrail** on its page first, while the server is connected. This stops the agents and terminals that run there, stops the host and deletes Pinrail's programs and files on the server.

## The service on a server

A server that you paired with a code has no SSH login to start its host. `install.sh --server` therefore installs a user service that starts the host: a `systemd` user unit on Linux, and a `launchd` agent on macOS.

- On Linux, the unit starts when the server starts, as long as lingering is on for your user. `pinrail-host service install` turns lingering on, or prints the command to run when the server does not allow it.
- On macOS, the agent starts when you log in to the server, at its screen or over SSH.

To remove the service, run `pinrail-host service remove` on the server. The host that runs keeps running until you stop it with `pinrail-host stop`. When `install.sh --server` finishes, it prints the full command that removes the service, the host and the programs it installed.
