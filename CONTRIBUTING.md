# Contributing

Thank you for your interest in Pinrail. The project is in early development,
and bug reports are the most useful contribution right now, especially from
real use with an agent.

## What we accept

For now we only accept pull requests that fix bugs. For a new feature or a
change in behaviour, open an issue first.

- **Bug reports:** describe what you ran, what you expected and what
  happened instead. Include your operating system, the app's version (shown
  in _Settings › About_), and the output of the `pinrail` command run with
  `-v`. If you can fix the bug, a pull request is welcome.
- **Suggestions:** open an issue that describes the problem first, then the
  change you would like to see.
- **Security problems:** please do not open an issue. Follow
  [SECURITY.md](SECURITY.md) instead.

## Plugins

Plugins live in their own repositories, and people install them from there.
This repository does not accept new plugins: the `plugins/` folder holds the
official plugins the app carries, `list`, `feedback`, `code-review`, `image`
and `markdown`, and `hello` and `sampler`, which the tests use. To write your own, see
[Writing a plugin](https://pinrail.dev/docs/building/writing/).

When you change what an official plugin ships, such as its view, schemas,
templates or README, raise the version in its `manifest.json` and add a
section for that version to its `CHANGELOG.md`, headed
`## [1.1.0] - Unreleased`. An installed copy of the plugin is updated only
to a higher version. CI checks both (`node scripts/plugin-versions.mjs`),
and the release script replaces `Unreleased` with the release of the app
that first carries the version.

The sample plugins are developed in
[forgeplane/pinrail-plugins](https://github.com/forgeplane/pinrail-plugins).
To work on one's view in the running app, link its folder from a checkout of
that repository:

```sh
pinrail plugins install plugins/code-review --link
```

The link takes the place of the installed plugin of that name, including
the copy of `list` or `feedback` that the app carries. When you change the
folder, an open review of the plugin offers _Reload_. A plugin with a
build step, such as `artifact`, needs `npm run build` after each change.
Remove the link to go back: `pinrail plugins remove review`.

## Setting up

Node and Zig are pinned in `mise.toml`, and Rust in `rust-toolchain.toml`,
which [rustup](https://rustup.rs) reads on its own. Zig builds
libghostty-vt, the terminal emulator in `crates/screen`, which the first
build downloads and checks against `crates/screen/ghostty.lock`. For a
build without network, run `mise run ghostty:fetch` first. With rustup and
[mise](https://mise.jdx.dev) installed, run:

```sh
mise install
mise run setup              # the npm packages, the UI and plugin builds, and Playwright's browser
mise run dev:desktop        # the app with live reload
```

On macOS, `mise run dev:desktop` builds the terminal host as
`Pinrail Host.app` and signs it with the Developer ID Application identity in
your keychain, if you have one. macOS then keeps the permissions you give
Pinrail Host, such as Developer Tools or access to a folder, across rebuilds.
Without such an identity the host is signed ad hoc, and macOS asks for those
permissions again after each rebuild. Set `HOST_SIGNING_IDENTITY=-` to sign
it ad hoc on purpose.

On Windows, install these first, along with rustup and mise:

- [Git for Windows](https://gitforwindows.org). Some scripts are POSIX
  shell scripts. mise runs its tasks with `cmd` on Windows, and those
  scripts find the `sh` that Git for Windows brings by themselves, so it
  does not have to be on your `PATH`.
- The Visual Studio Build Tools, with *Desktop development with C++* and
  a Windows SDK, which Rust links with. On ARM64, add the *C++ Clang
  tools for Windows* component too, which the `ring` crate needs.

WebView2, which draws the app's window, comes with Windows 11. The
terminal host runs agents in Microsoft's ConPTY, which its build downloads
and checks, and places beside the host.

`mise run setup` performs the same preparation as CI. The tests and the
linters need it, so run it once after cloning, and again when a
`package.json` or `package-lock.json` changes.

The repository contains:

- `desktop/`: the desktop app, its UI and its Tauri shell
- `crates/`: the Rust crates, such as the app's core (`core`), the terminal
  host (`host`) and the `pinrail` command (`cli`)
- `sdk/`: the plugin SDK
- `plugins/`: the official plugins
- `e2e/`: the end-to-end tests
- `docs/`: the documentation
- `website/`: the website

## Running the tests

`mise run test` runs every suite below, one after the other. While you work,
run the suite for the part you changed. The browser suites use
[Playwright](https://playwright.dev) with Chromium, which you install once
with `npx playwright install chromium` from `e2e/`.

- **Desktop core and UI:** `mise run test:desktop`. The Rust tests of the
  server (storage, plugins, validation, the HTTP API) and of the app, then a
  type check of the UI and its unit tests (Vitest, for the UI's pure logic:
  formatting, key handling, how events change the pending list). The UI's
  screens are tested end to end, by `mise run e2e:shell`. The core's check test compares the Rust plugin check
  with the SDK's, so it needs Node; set `PINRAIL_SKIP_NODE=1` to skip it.
- **Agents on a server:** `mise run test:server`. It starts a Debian server
  in Docker with sshd and a stand-in agent, then runs the core's test that
  installs Pinrail there and starts, attaches to and stops an agent over
  SSH. On macOS it builds the server archive in Docker for this computer's
  CPU first. CI runs this test on Linux.
- **CLI:** `mise run test:cli`. The `pinrail` command against a scripted
  HTTP server, with no app running.
- **Plugin SDK:** `mise run test:sdk`. Unit tests of `pinrail-sdk` under
  Node, then browser tests of its harness and its `dev` server.
- **Official plugins:** `mise run test:plugins`. Each plugin in `plugins/`
  on its own, in the SDK's test harness. The plugins that have a build are
  built first.
- **Docs examples:** `mise run test:examples`. The example plugins in
  `docs/examples/ship-it`, each built and tested, plus a check that the four
  framework versions share everything except the view's code.
- **End to end, CLI:** `mise run e2e`. The real `pinrail` command against the
  app's server running headless on a scratch data folder and a free port.
  Both are built first if needed.
- **End to end, app:** `mise run e2e:shell`. The app's UI in a browser
  against a headless server: the inbox, reviews, deciding in a plugin's
  view, settings and installing plugins. The suite runs in several shards
  at once, each with its own server, UI and browser, one for every two
  CPUs; set `SHELL_SHARDS` to change the number. Shard `n` uses
  ports `4799 + 10n` and `5199 + 10n`, which must be free.

To run one test, go to the suite's folder and name it:

```sh
cargo test deciding_validates               # Rust: tests whose name contains this
npx playwright test shell/plugins/decide.spec.ts    # Playwright: one file
npx playwright test -g "survives a reload"  # Playwright: tests whose title contains this
```

In `e2e/`, add `-c shell.config.ts` to run the app suite in one shard, or
run `node run-shell.mjs` with the same arguments to run it in several. Each
shard serves a production build of the UI, so a change to the UI needs a
new run, not a reload. Add `--headed` to
watch the browser. When a Playwright test fails, its trace is saved under
`test-results/`; open it with `npx playwright show-trace`.

Two desktop core tests compare their output with recorded files, and can
rewrite them:

- the Markdown an agent gets for a decided review: each
  `plugins/*/fixtures/*.decided.json` against the `.decided.md` beside it;
- the server's answer to a new review, against
  `crates/core/tests/fixtures/api/create-ok.txt`.

When a change is meant to alter that output, run `UPDATE_FIXTURES=1 cargo
test` from the root, and check the difference before you commit it. The
other recorded answers in `tests/fixtures/api`, the wording of refusals, are
edited by hand.

## Trying the Linux app from macOS

With Docker installed, run:

```sh
mise run linux-desktop
```

This builds the app and the `pinrail` command for Linux in a container,
and runs the app on a virtual display with a panel, a system tray and a
notification daemon. Open
<http://localhost:6080/vnc.html?autoconnect=1&resize=scale> to see and use
it. The first run compiles everything and takes several minutes; later
runs reuse the build.

The container builds from a copy of your checkout, so your working tree
stays as it is. [docker/linux-desktop/README.md](docker/linux-desktop/README.md)
explains how to send reviews and samples, install plugins and try a
change.

The container has no GPU, and it runs Linux for your Mac's processor
rather than the x86-64 of the release, so check anything that depends on
those on a real Linux machine.

## Working on Windows from a Mac

On an Apple-silicon Mac with [UTM](https://mac.getutm.app), a Windows 11
on ARM virtual machine that has everything above installs itself:

```sh
scripts/windows-vm/create.sh ~/Downloads/Win11_ARM64.iso
scripts/windows-vm/sync.sh             # copy your working tree to C:\dev\pinrail in the VM
ssh dev@<address> 'cd /c/dev/pinrail && cargo nextest run'
scripts/windows-vm/desktop.sh run 'C:\path\to\Pinrail.exe'
scripts/windows-vm/desktop.sh shot     # a screenshot of the VM's desktop
```

`sync.sh` copies what Git would track, so a build in the VM keeps its own
`target` folder. What runs over SSH has no desktop. `desktop.sh` starts a
program where the VM's signed-in account sees it, and saves screenshots.

## Before opening a pull request

Run the linters and the tests. ESLint and Prettier come from the package at
the root of the repository, so run `npm ci` there first:

```sh
mise run lint               # rustfmt, clippy, the type check, ESLint, Prettier, licences and sources
mise run format             # format the JavaScript, TypeScript and CSS
mise run audit              # known vulnerabilities in the dependencies
mise run links              # the links between the Markdown files
mise run workflows          # the GitHub workflows, with actionlint and zizmor
mise run test               # all the test suites
```

CI runs the same checks on macOS, Linux and Windows, and they must pass
before a pull request can be merged.

- **Tests:** add a test that fails without your fix.
- **Docs:** if your change affects what users see, update the relevant page
  in `docs/`. The pages in `docs/reference/` are generated, so change their
  source and run `mise run docs:generate`.
- **SDK:** every review in a person's history renders with the SDK the app
  serves at `/sdk/v1/`. Treat the public JavaScript API of
  `pinrail-plugin.js` and the classes in `pinrail-plugin.css` as a
  compatibility surface: add to them, but do not rename, remove or change
  what exists.
- **Commits:** keep each commit to one change. Write the title as a sentence
  that says what the commit does, without an `area:` prefix. For example:
  _Let the artifact plugin take its page as an HTML file_.

## License

Pinrail is licensed under the [Apache License 2.0](LICENSE). By contributing,
you agree that your contributions are licensed under the same terms.
