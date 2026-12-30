---
title: Remote hosts
description: "Run agents and terminals on other machines: add a remote host with SSH or a pairing code, start sessions on it, connect to it directly, and remove it."
---

Pinrail can start agents and [terminals](/docs/using/terminals/) on other machines, such as a build server, a virtual machine in the cloud or a computer at home. Each machine that you add is a remote host. You follow them in the app like those on this computer: their sessions are in the same sidebar, and their questions and reviews reach the same inbox.

Pinrail runs its [terminal host](/docs/concepts/terminal-host/), the program `pinrail-host`, on each remote host, as it does on this computer. The app connects to it, and the agents keep running when the connection drops, when you quit the app and when you close your laptop.

![Settings, Hosts. The list has this computer and three remote hosts, each connected. Beside it, the page of the host build-box shows that it is connected directly over Tailscale, the three sessions that run there with a Stop button each, its agents and its connection.](screenshot:hosts "The hosts, and the page of a remote host with the sessions that run there.")

## Choosing how to add a remote host

You add remote hosts in *Settings › Hosts*, in one of two ways:

| | With SSH | Pair with a code |
|---|---|---|
| **Use it when** | You can log in to the host with `ssh` from this computer. | You cannot, or do not want to, use SSH from this computer. |
| **What you do on the host** | Nothing. Pinrail installs itself there. | You run an install command and a pairing command. |
| **How Pinrail connects** | Over SSH, or [directly](#the-direct-connection) if you turn that on. | Directly only, over Tailscale, the local network or a VPN. |
| **Upgrades** | One click in the app. | You run the install command again on the host. |

If both are possible, use SSH. A remote host can run Linux, macOS or Windows, on x86-64 or ARM64. Over SSH, Pinrail can install itself on a Mac only if the Mac has the same kind of processor as this computer. [Windows hosts](#windows-hosts) lists what differs on Windows.

## Add a remote host with SSH

1. In *Settings › Hosts*, click **Add a remote host** at the bottom of the list, and choose **With SSH**.
2. Type the host's destination, such as `me@build.example.com`, or pick an entry from your `~/.ssh/config`, which the dialog lists under the field. Click **Add host**.
3. The host's page opens with the steps that remain. Log in if it asks you to, then click **Install Pinrail**. The page shows the progress of the installation.
4. When the page shows **Connected**, click **New session** to start an agent on the host.

![The Add a remote host dialog on With SSH. It has a field for the destination, and lists the entries of the SSH config under it, with the one that is already added marked.](screenshot:hosts-add "Add a remote host by its SSH destination, or pick it from your SSH config.")

Before you add the first remote host, the page of this computer also shows the two ways to add one, and lists the entries in your SSH config, each with **Add**.

The page of the new host shows each step until the host is ready:

![The page of a host that was just added. Pinrail has reached the host and logged in to it, and the current step, Pinrail, has the button Install Pinrail.](screenshot:hosts-setup "The page of a new host shows the step that it is at, with its button.")

### If Pinrail cannot reach the host

Pinrail checks that it can reach the host before it adds it. If it cannot, the dialog shows what `ssh` said. Correct the destination and click **Check again**, or click **Add it anyway**, for example when the host is turned off.

### Logging in

Pinrail uses your SSH config, your keys and your SSH agent, as `ssh` does in your terminal. If the host needs a password or a two-factor code, a terminal opens on its page, where you log in once. Pinrail then keeps that connection open and uses it for the host. When the host needs a login again, its page shows **Log in**.

On Windows, Pinrail can log in to a host only with an SSH key or an SSH agent, because `ssh` on Windows cannot keep a connection open for later commands. If the host asks for a password or a code, its page shows **SSH key needed**. Add your public key to `~/.ssh/authorized_keys` on the host, and run `ssh-add` on your computer if the key has a passphrase. To connect without a key, [pair the host with a code](#pair-with-a-code). When you connect to a host for the first time, **Log in** opens a terminal in which you accept its key.

### The host's name

A host takes its name from its destination. A host that you add by its IP address takes the name of its machine, such as `ubuntu-8gb-hel1-1`, once Pinrail has logged in to it. To change the name, choose **Rename** in the **…** menu of its page.

### Agents after you log out

On a Linux host, Pinrail also turns on lingering for your user, so that the agents keep running after you log out. If the host does not allow it, the page shows the command to run there.

## Pair with a code

In *Settings › Hosts*, click **Add a remote host** and choose **Pair with a code**. The host then accepts only a direct connection, as [The direct connection](#the-direct-connection) describes.

The dialog shows the commands to run on the host. Choose **Linux or macOS** or **Windows** there.

![The Add a remote host dialog on Pair with a code: the command that installs Pinrail on the host, the command that prints a pairing link, and the field for the link.](screenshot:hosts-pair "The two commands to run on the host, and the field for the link.")

1. On the host, install Pinrail's terminal host. On Linux and macOS, run:

   ```sh
   curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server
   ```

   On Windows, run this in PowerShell as an administrator:

   ```powershell
   & ([scriptblock]::Create((irm https://pinrail.dev/install.ps1))) -Server
   ```

   On Linux, this installs `pinrail-host` and `pinrail` in `~/.local/share/pinrail/bin`, with links in `~/.local/bin`. On macOS, it installs the Pinrail app. On Windows, it installs `pinrail-host.exe` and `pinrail.exe` in `%LOCALAPPDATA%\dev.pinrail.desktop\bin`, and the `pinrail` command in `%USERPROFILE%\.local\bin`. On every system it also installs a service that starts the terminal host, as [The service on a remote host](#the-service-on-a-remote-host) describes.

2. On the host, run this on Linux or macOS:

   ```sh
   pinrail-host pair-code
   ```

   On Windows, run:

   ```powershell
   & "$env:LOCALAPPDATA\dev.pinrail.desktop\bin\pinrail-host.exe" pair-code
   ```

   It prints a link that starts with `pinrail://pair?`. The link works once, for 5 minutes.

3. In Pinrail, paste the link into **Pairing link**, and click **Pair**. Pinrail shows a code of six digits.

4. On the host, check that `pair-code` shows the same code, then type `y` and press Enter. Pinrail adds the host once you confirm.

The terminal host listens for the connection on the address you name with `--address`. Without it, it uses the address that it already listens on, else the machine's Tailscale address, else its address on the local network. It uses a public address only when you name it with `--address`, and then asks you first. The port is 47620 unless you set another with `--port`.

## Start a session on a remote host

Click **New session** on the host's page, or open **New session** from the sidebar and choose the host in the **Host** menu, the first of the buttons above the message. The menu shows once you have added a remote host, and a host that is not connected cannot be chosen.

![The New session page with the Host menu open. It lists this computer and three remote hosts, with build-box chosen, beside the agent and the folder on the host.](screenshot:new-session-host "Choose the host, the agent and a folder on that host.")

- **Agent** lists the agents that are installed on the host.
- **Folder** offers the folders on the host in which you or its agents worked before. You can also type a path, such as `~/code/app`, which Pinrail completes from the folders on the host. Choose **No folder** to start a [chat](/docs/using/sessions/#start-a-chat-without-a-folder) on the host.
- **Files** that you attach to a message are uploaded to the host, and the agent receives their path there.

To start an agent on a remote host for a work item, click the arrow beside **Start** in the item's panel, or beside **Add and start**, and choose the host. See [Work items](/docs/using/work-items/). In **New session**, type `#` and the item's key in the first message instead.

You can also choose the host in **New session** in the side panel of the [browser extension](/docs/browser/).

From a script, or for an agent that [starts other agents](/docs/using/delegation/), use `--host` with the host's name:

```sh
pinrail start claude-code --host build-box --folder '~/code/app' --task "Fix the login redirect"
```

A session on a remote host shows the host's name in the sidebar, and as a badge beside its title in its header. Click the badge to open the host's page. **Open terminal here**, in the session's **…** menu, opens a terminal in its folder on the host.

![The header of a session with the badge build-box beside its title.](screenshot:session-host "The badge names the host that the session runs on.")

## When the connection drops

The agents and terminals on the host keep running, and Pinrail connects again on its own. It tries at once when your network changes, for example when you turn on Tailscale.

- The badge in the header of the host's sessions says why the host is not connected, for example that another computer uses it. Click it to see the step that failed, and to open the host's page.
- Messages that you send to an agent there wait, and Pinrail delivers them once the host is connected.
- The agents' statuses reach the app in order once the host is connected.
- An agent cannot ask you a question or submit a review meanwhile. Its `pinrail` command fails and says that Pinrail is not reachable.

## The page of a host

Under each host's name, the list shows how many sessions run on it and how many of them need you. A remote host that needs something from you shows what is wrong instead. The dot beside the name is green when the host is ready or connected, yellow when it needs something from you, red when Pinrail cannot reach it, and grey while Pinrail connects to it or sets it up. When you open the hosts, the first host with a problem is selected. Click a host to show its page:

- **Running now** lists the sessions on the host with their states. The sessions that need you come first, and **Show more** lists the rest when there are many. Click a session to open it. **Stop** ends its agent, and changes to **Force stop** when the agent has not exited after 10 seconds. **Stop all…** stops every session on the host, after it asks you. You can resume a stopped session from its page.
- **Terminals** lists the [terminals](/docs/using/terminals/) that you opened on the host, in every workspace. It shows only when there are any. Click a terminal to show it in the terminal panel. **Close** closes it, and asks first if a program runs in it. **Close all…** closes every terminal on the host, after it asks you.
- **Agents** lists the agents on the host, and whether each is connected to Pinrail.
- **Connection** shows how a host is connected, the devices paired with it, and its Pinrail version.
- The **…** menu of a remote host has **Rename**, **Change icon**, **Open a terminal**, **Reinstall Pinrail**, **Uninstall Pinrail** and **Remove from Pinrail**.

Each remote host has an icon for the system that it runs, and this computer has a laptop. To tell your hosts apart, choose another one under **Change icon** in the **…** menu of a host, such as **Cloud**, **GPU** or **Database**. The icon also shows beside the host's name in the sidebar, in the header of a session, in **New session** and in the tab of a terminal on the host. **Automatic** goes back to the icon of the system.

While a host is being set up, or when Pinrail cannot use it, its page shows the steps that make it ready: Pinrail reaches it, logs in to it or is paired with it, runs on it, and finds its agents. Under them, the page shows what the current step needs and the button for it.

## Agents on a remote host

When you add a remote host, Pinrail connects each agent that it finds there, so that the agent reports its status to Pinrail. An agent that already has a `pinrail` skill of your own is left alone. When Pinrail updates, it also updates the skill and hooks of the connected agents on each host. Turn off **Connect agents automatically** in *Settings › Agents* to connect and update agents yourself.

The page of a remote host lists its agents, with **Connect** or **Update** for each agent that needs it. **Disconnect** is in the **…** menu of an agent. In *Settings › Agents*, each agent lists the remote hosts that it is on. A check mark shows that it is connected there, and an arrow shows that an update is available. Click a host to change the agent there. **Update all** updates the agents on this computer and on every connected host.

## The direct connection

Over a direct connection, Pinrail reaches the terminal host on the remote host without SSH, for example over Tailscale, the local network or a VPN. The connection is encrypted, and the terminal host accepts only the devices paired with it.

To turn it on for a host that you added with SSH, select the host in the list while it is connected, and click **Change** beside **Route**. Choose an address that the host has, or **Another address**, such as one on a VPN, and click **Save**. The port is 47620 unless you change it with **Change** beside the port, and must be from 1024 to 65535. Pinrail pairs this computer with each host that it connects to over SSH, so the host already accepts this computer.

![The Route row of a host, open: SSH only, the Tailscale address and then SSH, which is chosen, and another address, with the port under them.](screenshot:hosts-route "The addresses at which Pinrail can reach the host.")

- The top of the page shows how the host is connected: **Connected directly over Tailscale**, **Connected directly**, or **Connected over SSH**.
- When the address cannot be reached, Pinrail connects over SSH, and **Route** says which address does not answer. Pinrail switches back to the direct connection once that works again.
- While the direct connection is on, the terminal host listens on that address and port all the time, also while the app is closed, and it does not exit when it is idle.
- An address that is not on Tailscale or the local network may be reachable from the internet. The page says so. Choose such an address only if a firewall limits who can reach the port.

To change the address or the port, choose another one and click **Save**. To stop listening, choose **SSH only** and click **Save**. For a host paired with a code, which has no SSH route, Pinrail checks that this computer can reach the new address before the terminal host stops listening on the old one.

## Paired devices

The **Paired devices** row of a remote host's page names the devices paired with the host. Click **Manage** to see the date each was paired. Click **Unpair** beside a device to stop it from connecting directly. A device with an SSH key for the host can still log in with SSH and pair again from there. To prevent that, remove its SSH key from the host too.

When another computer removes this one, the list shows **No longer paired**. Pinrail then connects to the host over SSH only, if it can. Click **Pair again** to pair this computer again. If this computer was removed while it was not connected, a host paired with a code cannot say so: its page says that the host keeps refusing this computer, and offers **Pair again** as well.

## Using a remote host from several computers

A remote host works with one computer at a time. When Pinrail on another computer is using the host, the list shows **In use by** and the name of that computer, and the host's page shows since when. **Take over** on that page connects this computer instead. It asks first, and says how many agents run on the host. The agents keep running. The page on the other computer then says which computer took over the host, and offers **Take back**. If either computer or the host has an earlier version of Pinrail, some of these details can be missing. Once the other computer stops using the host, this computer connects to it again on its own.

## Upgrading a remote host

When a remote host has an older Pinrail than the app:

- For a host added with SSH, click **Upgrade Pinrail** on its page.
- For a host paired with a code, its page shows the command to run on the host, which runs the install script again.

When a remote host has a newer Pinrail than the app, its page says so. Update the app, then click **Try again**.

## Removing a remote host

Click **Remove from Pinrail** in the **…** menu of the host's page. Pinrail forgets the host and removes this computer from its paired devices. Sessions that ran on the host stay in Pinrail, and you can add the host again later. If Pinrail cannot reach the host, the dialog shows the command to run there to remove this computer from its paired devices.

Removing a remote host leaves Pinrail installed there. To delete Pinrail from a host added with SSH, click **Uninstall Pinrail** in the same menu first, while the host is connected. This stops the agents and terminals that run there, stops Pinrail's terminal host and deletes Pinrail's programs and files on the host. The files that agents made in [chats](/docs/using/sessions/#start-a-chat-without-a-folder) stay there, in `~/.local/share/pinrail/host/chats`, or `%LOCALAPPDATA%\dev.pinrail.desktop\host\chats` on Windows. On Windows, it also removes the startup task and the firewall rules when your account is an administrator.

## Windows hosts

Pinrail runs on remote hosts with Windows 10 or 11, on x86-64 and ARM64. You add them in the same ways as other hosts, with these differences:

- **With SSH**, the host needs the OpenSSH Server feature of Windows. Its shell can be cmd, PowerShell or Git Bash. Installing Pinrail this way needs no administrator rights.
- **Terminals** open PowerShell 7 when it is installed, and Windows PowerShell otherwise.
- **Folders** are typed as on Windows, such as `C:\code` or `~\code`. Type `\` in **New session** to list the drives.
- **The firewall** must let other devices reach the port of the direct connection. When the terminal host runs as an administrator, it adds a rule for that port to Windows Defender Firewall, which allows only the local network and Tailscale. Otherwise, `pair-code` prints the command that an administrator can run to add the rule.
- **The terminal host starts with Windows** only when its startup task is installed. The install script for a host you pair with a code installs the task. On a host that you added with SSH, Pinrail starts the terminal host when it connects.

Git for Windows keeps the logins of HTTPS remotes in Windows Credential Manager, which is not available to a terminal host that was started over SSH with a key. Commands such as `git push` then fail for HTTPS remotes in the agents and terminals on that host. Use SSH remotes there.

## The service on a remote host

A remote host that you paired with a code has no SSH login to start the terminal host. The install script therefore installs a service that starts it: a `systemd` user unit on Linux, a `launchd` agent on macOS, and a scheduled task on Windows.

- On Linux, the unit starts when the host starts, as long as lingering is on for your user. `pinrail-host service install` turns lingering on, or prints the command to run when the host does not allow it.
- On macOS, the agent starts when you log in to the host, at its screen or over SSH.
- On Windows, the task starts the terminal host when Windows starts, before anyone logs in. Only an administrator can install it.

To remove the service, run `pinrail-host service remove` on the host. The terminal host keeps running until you stop it with `pinrail-host stop`. When the install script finishes, it prints the full command that removes the service, the terminal host and the programs it installed.

## What a paired computer can do

A computer that Pinrail connects to a remote host can start any program there, as your user on the host. Pairing a computer with a remote host therefore gives it what an SSH login to the host gives. Pair only computers that you would let log in to the host.

This computer proves who it is with the key in the file `device-key` in Pinrail's data directory. Anyone who has a copy of that file can open a shell on every remote host that this computer is paired with, as with an SSH key that has no passphrase. Pinrail makes the data directory readable only by your user account. Do not copy the file to places that other people can read.
