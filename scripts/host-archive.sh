#!/bin/sh
# Builds the archive that Pinrail installs on a Linux server:
# pinrail-host-<version>-<target>.tar.gz, with static builds of
# `pinrail-host` and the `pinrail` command for one musl target, the licence
# and, when the release build has written them, the third-party notices.
# It needs Rust with the target added, musl-tools and Zig, which builds
# libghostty-vt into the host. Both programs are run once, so the target
# has to be the machine's own CPU.
#
#   sh scripts/host-archive.sh x86_64-unknown-linux-musl dist
#
# `mise run host:archive` runs it in Docker, for development.
set -eu

target=${1:?the target, such as x86_64-unknown-linux-musl}
out=${2:?the folder the archive goes in}
root=$(cd "$(dirname "$0")/.." && pwd)
version=$(sed -n 's/^version = "\(.*\)"$/\1/p' "$root/desktop/Cargo.toml" | head -n 1)
cli_version=$(sed -n 's/^version = "\(.*\)"$/\1/p' "$root/cli/Cargo.toml" | head -n 1)
if [ "$version" != "$cli_version" ]; then
  echo "host-archive: the app is $version but the CLI is $cli_version" >&2
  exit 1
fi

cargo build --release --locked --target "$target" --manifest-path "$root/desktop/Cargo.toml" -p pinrail-host
cargo build --release --locked --target "$target" --manifest-path "$root/cli/Cargo.toml"
target_dir() { cargo metadata --format-version 1 --no-deps --manifest-path "$1" | sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p'; }

staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
cp "$(target_dir "$root/desktop/Cargo.toml")/$target/release/pinrail-host" "$staging/"
cp "$(target_dir "$root/cli/Cargo.toml")/$target/release/pinrail" "$staging/"
cp "$root/LICENSE" "$root/NOTICE" "$staging/"
notices="$root/desktop/app/notices/THIRD_PARTY_NOTICES.txt"
if [ -f "$notices" ]; then cp "$notices" "$staging/"; fi

# each reports the version the archive is named for
for program in pinrail-host pinrail; do
  said=$("$staging/$program" --version)
  case "$said" in
    *" $version" | *"/$version") ;;
    *) echo "host-archive: $program says \"$said\", not $version" >&2; exit 1 ;;
  esac
done

mkdir -p "$out"
archive="$out/pinrail-host-$version-$target.tar.gz"
# the files by name, so the archive holds no entry for the folder itself
(cd "$staging" && tar -czf - -- *) > "$archive"
echo "$archive"
