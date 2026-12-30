---
title: Install
description: "Install the Pinrail app, run its setup, and check that the pinrail command reaches the app."
---

Pinrail has three parts. Installing the app gives you all of them.

| Part | What it is |
|---|---|
| **The app** | The window, and the core behind it, which keeps your sessions, work items and reviews and serves them on `127.0.0.1:4747`. |
| **The terminal host** | A separate program, Pinrail Host, that runs the agents you start in Pinrail and keeps them running when the app quits. The app starts it when the app starts. See [The terminal host](/docs/concepts/terminal-host/). |
| **The `pinrail` command** | What agents and scripts run to reach the app. The app carries it, and installs it in its setup. |

## The app

On **macOS and Linux**, install the desktop app and the `pinrail` command in one line:

```sh
curl -fsSL https://pinrail.dev/install.sh | sh
```

The script checks each download against the release's `SHA256SUMS` file before it installs anything.

- On macOS, it checks the app's code signature, puts `Pinrail.app` in `/Applications`, or in `~/Applications` when you cannot write to `/Applications`, and links the command at `~/.local/bin/pinrail`.
- On Debian and Ubuntu, it installs the `.deb` package with `apt`, and on Fedora and RHEL the `.rpm` package with `dnf`. Both need `sudo`.
- On other distributions, or without `sudo`, it installs the AppImage in `~/.local/share/pinrail`, with an entry in the application menu and the command at `~/.local/bin/pinrail`.

To choose the Linux format or a release, pass options after `sh -s --`, for example `curl -fsSL https://pinrail.dev/install.sh | sh -s -- --format appimage --version 0.8.0`. Running the script again updates Pinrail.

On **Windows**, run this in PowerShell:

```powershell
irm https://pinrail.dev/install.ps1 | iex
```

It checks the download in the same way, runs the app's installer for your account, and installs the command at `~\.local\bin\pinrail.exe`. It needs no administrator rights.

To download an installer yourself, use [the download page](/download/), which has every system and format.

| System | Download |
|---|---|
| macOS 13 or later | Run `curl -fsSL https://pinrail.dev/install.sh \| sh`, or download [pinrail-app-universal.dmg](https://github.com/forgeplane/pinrail/releases/latest/download/pinrail-app-universal.dmg), open it and drag Pinrail to Applications. |
| Linux, x86-64 | Run `curl -fsSL https://pinrail.dev/install.sh \| sh`, or download the [AppImage](https://github.com/forgeplane/pinrail/releases/latest/download/pinrail-app-amd64.AppImage) (`chmod +x` it, then run it), [.deb](https://github.com/forgeplane/pinrail/releases/latest/download/pinrail-app-amd64.deb) (`sudo apt install ./pinrail-app-amd64.deb`) or [.rpm](https://github.com/forgeplane/pinrail/releases/latest/download/pinrail-app-x86_64.rpm) (`sudo dnf install ./pinrail-app-x86_64.rpm`). |
| Linux, ARM64 | Run `curl -fsSL https://pinrail.dev/install.sh \| sh`, or download the [AppImage](https://github.com/forgeplane/pinrail/releases/latest/download/pinrail-app-aarch64.AppImage), [.deb](https://github.com/forgeplane/pinrail/releases/latest/download/pinrail-app-arm64.deb) (`sudo apt install ./pinrail-app-arm64.deb`) or [.rpm](https://github.com/forgeplane/pinrail/releases/latest/download/pinrail-app-aarch64.rpm) (`sudo dnf install ./pinrail-app-aarch64.rpm`). |
| Windows 10 or 11 | Run `irm https://pinrail.dev/install.ps1 \| iex` in PowerShell, or download [pinrail-app-x64.exe](https://github.com/forgeplane/pinrail/releases/latest/download/pinrail-app-x64.exe), or on ARM64 [pinrail-app-arm64.exe](https://github.com/forgeplane/pinrail/releases/latest/download/pinrail-app-arm64.exe). The installer installs Pinrail for your account alone, with no administrator rights. It is not signed yet, so SmartScreen asks first when you open the downloaded file: choose *More info*, then *Run anyway*. |

On Windows, Pinrail needs no Git Bash or other Unix tools. The `pinrail` command works the same from PowerShell, cmd and Git Bash, and the terminal host runs each agent's own program. The agents have needs of their own: Claude Code, for one, runs its commands through Git for Windows' bash, so install [Git for Windows](https://git-scm.com/downloads/win) for it. See each agent's documentation.

Open Pinrail. It starts a small server on your machine, at `127.0.0.1:4747`, which is how the `pinrail` command reaches it. It also starts the terminal host. The host runs from its own copy of the program, in the `host/bin` folder of Pinrail's data directory, and the app starts it through `launchd` on macOS, as a unit of your `systemd` user manager on Linux, and as a process of its own on Windows, so that it does not end with the app. Closing the window keeps the app running in the menu bar, or in the system tray on Linux and Windows, so agents can still ask while the window is closed.

Pinrail updates itself. It downloads new versions in the background. The macOS app, the AppImage and the Windows app install them when you restart or quit Pinrail. With the `.deb` or `.rpm`, Pinrail installs a new version when you choose *Restart*, after your system asks for your password, because installing a package needs administrator rights. The password prompt needs `pkexec`, `zenity` or `kdialog`, which most desktops include. Without any of them, Pinrail tells you when a new version is available, and you install it in the same way as the first one. On macOS, the `pinrail` command is a link into the app, so it updates with the app. With the AppImage and on Windows, Pinrail updates the copy of the command it installed the next time it starts. See [Settings › About](/docs/using/settings/#about) to check by hand or turn automatic checks off.

An update ends no agent. The updated app starts the terminal host of the new version, which takes over the terminals of the agents that run, and the agents that you start afterwards run under the new host.

## The setup

The first time you open Pinrail, it shows a welcome screen that sets Pinrail up with one button.

![The welcome screen. It shows the four agents found on this computer, each with a tick, beside Pinrail and you. Under them are the Set up Pinrail button and the Add more plugins button.](screenshot:setup-welcome "The welcome screen, with the agents found on this computer.")

1. **Check the agents.** The screen shows the agents that Pinrail found on your computer. Click one to leave it out. You can connect an agent later in [Settings › Agents](/docs/using/settings/#agents).
2. **Choose the plugins, if you like.** Pinrail installs the four plugins it recommends: Code review, Markdown review, Action list and Feedback. **Add more plugins** lists the others. Each plugin is one kind of review that an agent can ask you for.
3. **Click Set up Pinrail.** Pinrail then does the rest by itself, and shows each step with its result:
   - it installs the `pinrail` command;
   - it connects each agent you kept, which adds Pinrail's skill and its hooks to the agent;
   - it installs the plugins;
   - it turns notifications on, and your system asks you to allow them.
4. **Start your first session.** When every step is done, **Continue** opens the last screen. See [Your first review](/docs/getting-started/first-review/).

![The Pinrail is set up screen. The pinrail command is added to ~/.zshrc, Claude Code, Codex, OpenCode and Cursor are connected, notifications are on, and the Continue button is below them.](screenshot:setup-done "Every step of the setup is done.")

When a step fails, the screen says why. **Try again** runs the failed steps again, and **Continue** goes on without them, so that you can finish them later in Settings. **Skip setup** on the welcome screen closes the setup.

To open the setup again, press <kbd>⌘K</kbd> and choose *Set up Pinrail*.

## The command

Agents and scripts reach Pinrail with the `pinrail` command, which the setup installs.

| You installed | Where the command is |
|---|---|
| The macOS app | `~/.local/bin/pinrail`, a link to the command inside the app. It updates with the app. The install script creates this link. |
| The AppImage | `~/.local/bin/pinrail`, a copy that Pinrail updates the next time it starts. |
| The `.deb` or `.rpm` | `/usr/bin/pinrail`. The package installs it. |
| The Windows app | `~\.local\bin\pinrail.exe`, a copy that Pinrail updates the next time it starts. The setup adds the folder to your user `PATH`. |

### When a terminal cannot find the command

A terminal finds `pinrail` only when `~/.local/bin` is on your `PATH`. When it is not, the setup's step for the command reads *Not on your PATH*, and shows the line that adds the folder, written for your shell.

![The setting-up screen with one step left. The step for the pinrail command says Not on your PATH, with the line to add, and the buttons Copy the line, Add it to ~/.zshrc and Check again. The four agents below it are connected.](screenshot:setup-path "The command is installed, and a new terminal cannot find it yet.")

- **Add it to ~/.zshrc** adds the line to your shell's profile file for you. The button names the file of your shell: `~/.zshrc` for zsh, `~/.bash_profile` or `~/.bashrc` for bash, and `config.fish` for fish. Open a new terminal afterwards. The terminals that are already open do not find the command yet.
- **Copy the line** copies it, so that you can add it yourself. Use this when your shell is another one, and the button to add the line does not show, or when Pinrail could not change the file. In that case the screen says why under the line.
- **Check again** looks once more, after you changed the `PATH` yourself.

On Windows the `PATH` is a setting of your account, not a line in a file. The setup adds `~\.local\bin` to it, and when it could not, the step offers **Add it to your PATH**, and a PowerShell line that does the same. Open a new terminal afterwards.

On Windows the agents' hooks also find `pinrail` on the `PATH`, as they run it with cmd, PowerShell or Git's bash. Until the step for the command is done, the hooks cannot report, and sessions show no status.

When the step reads *Another one runs first*, a different `pinrail` is earlier on your `PATH`, for example one that you built from source. Put `~/.local/bin` earlier on the `PATH`, or remove the other one.

You can also install the command later from **Settings › Data** with **Install the CLI**.

Check that the command works:

```sh
pinrail --version
```

:::tip[Building from source]
To follow the latest changes, build the command from a checkout with a Rust toolchain:

```sh
cargo install --path cli
```
:::

## On a remote host

To run agents on a machine that you reach with SSH, you do not need to install anything there. Add it as a remote host in *Settings › Hosts*, and Pinrail installs what it needs there.

To pair a machine with a code instead, without SSH, install Pinrail's terminal host on it with the `--server` option. On Linux and macOS, run:

```sh
curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server
```

On Windows, run this in PowerShell as an administrator:

```powershell
& ([scriptblock]::Create((irm https://pinrail.dev/install.ps1))) -Server
```

On Linux, this installs `pinrail-host` and `pinrail` in `~/.local/share/pinrail/bin`, with links in `~/.local/bin`. On macOS, it installs the Pinrail app. On Windows, it installs them in `%LOCALAPPDATA%\dev.pinrail.desktop\bin`. It then runs `pinrail-host service install`, which installs a service that starts the terminal host, and starts it now. Run `pinrail-host pair-code` on that machine, with its full path on Windows, to print the link that pairs it with your computer. Running the same command again upgrades it. See [Remote hosts](/docs/using/remote-hosts/#pair-with-a-code).

To remove it, run `pinrail-host service remove` and `pinrail-host stop` on that machine, then delete the programs. When the install finishes, it prints the full command that does this.

## On macOS: add Pinrail Host to Developer Tools

Do this if your agents build and run software, such as a test suite. Without it, macOS checks every newly built program the first time it runs, which makes an agent's builds and tests much slower in Pinrail than in a terminal that you already allowed. [The terminal host](/docs/concepts/terminal-host/#pinrail-host-in-macos-privacy-prompts) explains why.

1. Open *System Settings › Privacy & Security › Developer Tools*.
2. Click **+**, and unlock with your password or Touch ID if macOS asks.
3. In the file dialog, press <kbd>⌘⇧G</kbd>, enter this path and choose the app:

   ```txt
   /Applications/Pinrail.app/Contents/Helpers/Pinrail Host.app
   ```

4. Check that **Pinrail Host** is in the list and switched on.
5. Stop the agents that run in Pinrail and resume them, so that they start again under the new permission.

On some versions of macOS, *Developer Tools* is listed under *Privacy & Security* only after a program has asked for it. If you do not see it, run `spctl developer-mode enable-terminal` in Terminal, which makes macOS show the list, and open System Settings again.

The first time an agent reads your Documents, Desktop or Downloads folder, macOS also asks whether Pinrail Host may use it. Allow it for the folders your agents work in.

## Check that it works

With the app running, list your reviews:

```sh
pinrail list
```

An empty list means that the command found the app. If the command cannot reach the app, see [Finding the app](/docs/agents/cli/#finding-the-app).

## Uninstalling

1. In *Settings › Agents*, click **Disconnect** on each connected agent. This takes Pinrail's skill and hooks out of the agent's own folders.
2. Quit Pinrail with **Stop agents and quit**. With no agent left and the app closed, the terminal host stops by itself within ten minutes. It leaves no `launchd` job and no `systemd` unit behind. On Windows the uninstaller stops the host, and the agents that still run in it, in the next step.
3. Remove the app: on macOS drag `Pinrail.app` out of Applications (or run `rm -rf /Applications/Pinrail.app`); on Linux remove the package with `sudo apt remove pinrail` or `sudo dnf remove pinrail`, or delete the AppImage, its launcher and its menu entry (`~/.local/share/pinrail/Pinrail.AppImage`, `~/.local/bin/pinrail-desktop` and `~/.local/share/applications/pinrail.desktop`); on Windows uninstall Pinrail in *Settings › Apps*. The Windows uninstaller closes the app, stops the terminal host, and removes `~\.local\bin\pinrail.exe`. It takes `~\.local\bin` out of your user `PATH` if Pinrail added it and nothing else is left in the folder. An update does none of this.
4. Delete the data directory, `~/.local/share/pinrail` by default, or `%LOCALAPPDATA%\dev.pinrail.desktop` on Windows, where the uninstaller's *Delete the application data* box does it for you. It holds your sessions, work items, reviews and settings, the files that agents made in [chats](/docs/using/sessions/#start-a-chat-without-a-folder), in its `chats` folder, and the copies of the terminal host. Copy the files you want to keep first.
5. Delete `~/.local/bin/pinrail`, unless the package installed the command, and the line that adds `~/.local/bin` to your `PATH` if the setup added it to your shell's profile. On Windows the uninstaller has done this. If other programs keep their commands in `~\.local\bin`, the folder stays on your user `PATH`; you can take it out in *Settings › System › About › Advanced system settings › Environment Variables*.

## Next

- [Your first review](/docs/getting-started/first-review/): have your agent ask you something, and decide it.
- [Instructing an agent](/docs/agents/instructing/): tell your agent when to ask.
