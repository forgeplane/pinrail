---
title: Servers
description: "Add a server to run agents and terminals on, over SSH or paired with a code, connect to it directly, and remove it."
---

Pinrail can start agents and [terminals](/docs/using/terminals/) on other machines, such as a build server or a computer at home. *Settings › Hosts* lists this computer and every server that you add, and shows the page of the one you select beside the list. A session on a server shows the server's name in the sidebar and in its header, and **New session** has a **Host** choice for it.

Pinrail runs a [terminal host](/docs/concepts/terminal-host/) on each server, as it does on this computer. The app connects to that host, and the agents keep running on the server when the connection drops or the app quits.

## Adding a server

Click **Add a server** at the bottom of the list in *Settings › Hosts*. The dialog offers two ways for Pinrail to reach the server. Before you add the first server, the page of this computer also shows the two ways, and lists the hosts in your `~/.ssh/config`, each with **Add**.

### With SSH

Choose **With SSH** when you can log in to the server with `ssh`. Type its destination, such as `me@build.example.com`, or pick it from the hosts in your SSH config, which are listed under the field as you type, and click **Add server**. Pinrail first checks that it can reach the server. If it cannot, the dialog shows what `ssh` said, so that you can correct the destination and click **Check again**, or click **Add it anyway**. Once the server is added, its page opens with the steps that remain. A server that you add by its IP address takes the name of its machine, such as `ubuntu-8gb-hel1-1`, once Pinrail has logged in to it. To change the name, choose **Rename** in the **…** menu of its page. If you paste a pairing link in the field, the dialog switches to **Pair with a code**.

Pinrail uses your SSH config, your keys and your SSH agent, as `ssh` does in your terminal. If the server needs a password or a two-factor code, a terminal opens on its page, where you log in once. Later, its page shows **Log in** when it needs a login again. Pinrail then keeps that connection open and uses it for the server.

On Windows, Pinrail can log in to a server only with an SSH key or an SSH agent, because `ssh` on Windows cannot keep a connection open for later commands. If the server asks for a password or a code, its page shows **SSH key needed**. Add your public key to `~/.ssh/authorized_keys` on the server, and run `ssh-add` on your computer if the key has a passphrase. To connect without a key, [pair the server with a code](#pair-with-a-code). When you connect to a server for the first time, **Log in** opens a terminal in which you accept its host key.

When the server is ready, click **New session** on its page to start an agent there. If Pinrail is not installed on the server, the list shows **Pinrail not installed**, and its page names the agents that Pinrail found there. Click **Install Pinrail** on the page, which then shows the progress of the installation. Pinrail can install itself on a Linux or [Windows](#windows-servers) server, and on a Mac with the same kind of processor as this computer. Once it is installed, the app connects to the server, and its page shows **Connected**.

On a Linux server, Pinrail also turns on lingering for your user, so that the agents keep running after you log out. If the server does not allow it, the page shows the command to run there.

### The page of a host

Under each host's name, the list shows how many sessions run on it and how many of them need you. A server that needs something from you shows what is wrong instead. The dot beside the name is green when the host is ready or connected, yellow when it needs something from you, red when Pinrail cannot reach it, and grey while Pinrail connects to it or sets it up. When you open the hosts, the first server with a problem is selected. Click a host to show its page:

- **Running now** lists the sessions on the host with their states. The sessions that need you come first, and **Show more** lists the rest when there are many. Click a session to open it. **Stop** ends its agent, and changes to **Force stop** when the agent has not exited after 10 seconds. **Stop all…** stops every session on the host, after it asks you. You can resume a stopped session from its page.
- **Terminals** lists the [terminals](/docs/using/terminals/) that you opened on the host, in every workspace. It shows only when there are any. Click a terminal to show it in the terminal panel. **Close** closes it, and asks first if a program runs in it. **Close all…** closes every terminal on the host, after it asks you.
- **Agents** lists the agents on the host, and whether each is connected to Pinrail.
- **Connection** shows how a server is connected, the devices paired with it, and its Pinrail version.
- The **…** menu of a server has **Rename**, **Change icon**, **Open a terminal**, **Reinstall Pinrail**, **Uninstall Pinrail** and **Remove from Pinrail**.

Each server has an icon for the system that it runs, and this computer has a laptop. To tell your hosts apart, choose another one under **Change icon** in the **…** menu of a host, such as **Cloud**, **GPU** or **Database**. The icon also shows beside the server's name in the sidebar, in the header of a session, in **New session** and in the tab of a terminal on the server. **Automatic** goes back to the icon of the system.

While a server is being set up, or when Pinrail cannot use it, its page shows the steps that make it ready: Pinrail reaches it, logs in to it or is paired with it, runs on it, and finds its agents. Under them, the page shows what the current step needs and the button for it.

### Pair with a code

Choose **Pair with a code** when you cannot reach the server with SSH from this computer, or do not want to. The server then accepts only a direct connection, as [The direct connection](#the-direct-connection) describes.

The dialog shows the commands to run on the server. Choose **Linux or macOS** or **Windows** there.

1. On the server, install Pinrail's host. On Linux and macOS, run:

   ```sh
   curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server
   ```

   On Windows, run this in PowerShell as an administrator:

   ```powershell
   & ([scriptblock]::Create((irm https://pinrail.dev/install.ps1))) -Server
   ```

   On Linux, this installs `pinrail-host` and `pinrail` in `~/.local/share/pinrail/bin`, with links in `~/.local/bin`. On macOS, it installs the Pinrail app. On Windows, it installs `pinrail-host.exe` and `pinrail.exe` in `%LOCALAPPDATA%\dev.pinrail.desktop\bin`, and the `pinrail` command in `%USERPROFILE%\.local\bin`. On every system it also installs a service that starts the host, as [The service on a server](#the-service-on-a-server) describes.

2. On the server, run this on Linux or macOS:

   ```sh
   pinrail-host pair-code
   ```

   On Windows, run:

   ```powershell
   & "$env:LOCALAPPDATA\dev.pinrail.desktop\bin\pinrail-host.exe" pair-code
   ```

   It prints a link that starts with `pinrail://pair?`. The link works once, for 5 minutes.

3. In Pinrail, paste the link into **Pairing link**, and click **Pair**. Pinrail shows a code of six digits.

4. On the server, check that `pair-code` shows the same code, then type `y` and press Enter. Pinrail adds the server once you confirm.

The host listens for the connection on the address you name with `--address`. Without it, the host uses the address that it already listens on, else this machine's Tailscale address, else its address on the local network. It uses a public address only when you name it with `--address`, and then asks you first. The port is 47620 unless you set another with `--port`.

## Windows servers

Pinrail runs on servers with Windows 10 or 11, on x86-64 and ARM64. You add them in the same ways as other servers, with these differences:

- **With SSH**, the server needs the OpenSSH Server feature of Windows. Its shell can be cmd, PowerShell or Git Bash. Installing Pinrail this way needs no administrator rights.
- **Terminals** open PowerShell 7 when it is installed, and Windows PowerShell otherwise.
- **Folders** are typed as on Windows, such as `C:\code` or `~\code`. Type `\` in **New session** to list the drives.
- **The firewall** must let other devices reach the port of the direct connection. When the host runs as an administrator, it adds a rule for that port to Windows Defender Firewall, which allows only the local network and Tailscale. Otherwise, `pair-code` prints the command that an administrator can run to add the rule.
- **The host starts with Windows** only when its startup task is installed. The install script for a server you pair with a code installs the task. On a server that you added with SSH, Pinrail starts the host when it connects.

Git for Windows keeps the logins of HTTPS remotes in Windows Credential Manager, which is not available to a host that was started over SSH with a key. Commands such as `git push` then fail for HTTPS remotes in the agents and terminals on that server. Use SSH remotes there.

## Agents on a server

When you add a server, Pinrail connects each agent that it finds there, so that the agent reports its status to Pinrail. An agent that already has a `pinrail` skill of your own is left alone. When Pinrail updates, it also updates the skill and hooks of the connected agents on each server. Turn off **Connect agents automatically** in *Settings › Agents* to connect and update agents yourself.

A server's page lists its agents, with **Connect** or **Update** for each agent that needs it. **Disconnect** is in the **…** menu of an agent. In *Settings › Agents*, each agent lists the servers that it is on. A check mark shows that it is connected there, and an arrow shows that an update is available. Click a server to change the agent there. **Update all** updates the agents on this computer and on every connected server.

When a session's server is not connected, the session's header says why, for example that the server is in use by another computer. Click it to see the step that failed, and to open the server's page in *Settings › Hosts*.

## What a paired computer can do

A computer that Pinrail connects to a server can start any program there, as your user on the server. Pairing a computer with a server therefore gives it what an SSH login to the server gives. Pair only computers that you would let log in to the server.

This computer proves who it is with the key in the file `device-key` in Pinrail's data directory. Anyone who has a copy of that file can open a shell on every server that this computer is paired with, as with an SSH key that has no passphrase. Pinrail makes the data directory readable only by your user account. Do not copy the file to places that other people can read.

## The direct connection

Over a direct connection, Pinrail reaches the server's host without SSH, for example over Tailscale, the local network or a VPN. The connection is encrypted, and the host accepts only the devices paired with it.

To turn it on for a server that you added with SSH, select the server in the list while it is connected, and click **Change** beside **Route**. Choose an address that the server has, or **Another address**, such as one on a VPN, and click **Save**. The port is 47620 unless you change it with **Change** beside the port, and must be from 1024 to 65535. Pinrail pairs this computer with each server that it connects to over SSH, so the server already accepts this computer.

- The top of the page shows how the server is connected: **Connected directly over Tailscale**, **Connected directly**, or **Connected over SSH**.
- When the address cannot be reached, Pinrail connects over SSH, and **Route** says which address does not answer. Pinrail switches back to the direct connection once that works again.
- While the direct connection is on, the host listens on that address and port all the time, also while the app is closed, and it does not exit when it is idle.
- An address that is not on Tailscale or the local network may be reachable from the internet. The page says so. Choose such an address only if a firewall limits who can reach the port.

To change the address or the port, choose another one and click **Save**. To stop listening, choose **SSH only** and click **Save**. For a server paired with a code, which has no SSH route, Pinrail checks that this computer can reach the new address before the host stops listening on the old one.

## Paired devices

The **Paired devices** row of a server's page names the devices paired with the server. Click **Manage** to see the date each was paired. Click **Unpair** beside a device to stop it from connecting directly. A device with an SSH key for the server can still log in with SSH and pair again from there. To prevent that, remove its SSH key from the server too.

When another computer removes this one, the list shows **No longer paired**. Pinrail then connects to the server over SSH only, if it can. Click **Pair again** to pair this computer again. If this computer was removed while it was not connected, a server paired with a code cannot say so: its page says that the server keeps refusing this computer, and offers **Pair again** as well.

A server works with one computer at a time. When Pinrail on another computer is using the server, the list shows **In use by** and the name of that computer, and the server's page shows since when. **Take over** on that page connects this computer instead. It asks first, and says how many agents run on the server. The agents keep running. The page on the other computer then says which computer took over the server, and offers **Take back**. If either computer or the server has an earlier version of Pinrail, some of these details can be missing. Once the other computer stops using the server, this computer connects to it again on its own.

## Upgrading a server

When a server has an older Pinrail than the app:

- For a server added with SSH, click **Upgrade Pinrail** on its page.
- For a server paired with a code, its page shows the command to run on the server, which runs the install script again.

When a server has a newer Pinrail than the app, its page says so. Update the app, then click **Try again**.

## Removing a server

Click **Remove from Pinrail** in the **…** menu of the server's page. Pinrail forgets the server and tells its host to forget this computer. Sessions that ran on the server stay in Pinrail, and you can add the server again later. If Pinrail cannot reach the server, the dialog shows the command to run there to remove this computer from its paired devices.

Removing a server leaves Pinrail installed there. To delete Pinrail from a server added with SSH, click **Uninstall Pinrail** in the same menu first, while the server is connected. This stops the agents and terminals that run there, stops the host and deletes Pinrail's programs and files on the server. On Windows, it also removes the startup task and the firewall rules when your account is an administrator.

## The service on a server

A server that you paired with a code has no SSH login to start its host. The install script therefore installs a service that starts the host: a `systemd` user unit on Linux, a `launchd` agent on macOS, and a scheduled task on Windows.

- On Linux, the unit starts when the server starts, as long as lingering is on for your user. `pinrail-host service install` turns lingering on, or prints the command to run when the server does not allow it.
- On macOS, the agent starts when you log in to the server, at its screen or over SSH.
- On Windows, the task starts the host when Windows starts, before anyone logs in. Only an administrator can install it.

To remove the service, run `pinrail-host service remove` on the server. The host that runs keeps running until you stop it with `pinrail-host stop`. When the install script finishes, it prints the full command that removes the service, the host and the programs it installed.
