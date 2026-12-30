# pinrail CLI

`pinrail` is the command-line tool that agents and scripts use to ask a person
through the Pinrail app. An agent submits a review, the person decides in the
app, and the command returns the decision: as Markdown for an agent to read,
or as JSON for a script.

```sh
pinrail submit code-review --title "Dedup tickets on save" --data proposals.json --wait
```

The CLI keeps no state of its own. It is a small Rust binary that sends HTTP
requests to the server the app runs on your computer. It writes its output to
stdout, errors and warnings to stderr, and ends with an exit code that says
how the review ended.

## Documentation

- [The `pinrail` command](../../docs/agents/cli.md) is the guide to every
  command, its output and its exit codes.
- [Instructing an agent](../../docs/agents/instructing.md) explains what to put
  in an agent's instructions.
- [Scripts and CI](../../docs/agents/workflows.md) covers using the command from
  scripts.
- [The CLI reference](https://pinrail.dev/docs/reference/cli/) lists every command and
  option. It is generated from the code with `mise run docs:generate`.

Agents can also read the same guidance from the command itself with
`pinrail docs`, which prints the files of the agent skill in [`skill/`](../../skill/).

## Installing

The app installs the command. See
[Installing Pinrail](../../docs/getting-started/install.md). To build it from a
checkout instead, with the Rust version pinned in `rust-toolchain.toml`:

```sh
cargo install --path crates/cli --profile release-cli
```

## Development

From the root of the repository:

```sh
mise run build:cli          # target/dev-cli/pinrail
mise run test:cli           # against a scripted HTTP server, with no app running
```

The command has Cargo profiles of its own, `dev-cli` and `release-cli`. On
macOS and Windows a plain `cargo build -p pinrail` replaces the app's binary,
`Pinrail`, in `target/debug`.

The end-to-end tests in [`e2e/`](../../e2e/README.md) run the built CLI against
the app's server. [CONTRIBUTING.md](../../CONTRIBUTING.md) describes every test
suite.

## License

Apache License 2.0. See [`LICENSE`](../../LICENSE) and [`NOTICE`](../../NOTICE).

The files that `pinrail plugins new` writes into a new plugin come from
[`templates/`](templates/), which is licensed under MIT No Attribution
([`templates/LICENSE`](templates/LICENSE)). You can license a plugin made
from them however you like, with no notice to keep.
