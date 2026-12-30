#!/bin/sh
# Builds the archive that Pinrail installs on a server:
# pinrail-host-<version>-<target>.tar.gz, with static builds of
# `pinrail-host` and the `pinrail` command for one musl target, the licence
# and, when the release build has written them, the third-party notices.
# It needs Rust with the target added, musl-tools and Zig, which builds
# libghostty-vt into the host. Both programs are run once, so the target
# has to run on this machine.
#
# For a Windows target, such as aarch64-pc-windows-msvc, it builds
# pinrail-host-<version>-<target>.zip on Windows, with `pinrail-host.exe`,
# `pinrail.exe` and the `conpty` folder that the host loads ConPTY from.
#
#   sh scripts/host-archive.sh x86_64-unknown-linux-musl dist
#
# `mise run host:archive` runs it in Docker, for development, and
# `mise run host:archive:windows <arch>` runs it on Windows.
set -eu

target=${1:?the target, such as x86_64-unknown-linux-musl}
out=${2:?the folder the archive goes in}
root=$(cd "$(dirname "$0")/.." && pwd)
version=$(sed -n 's/^version = "\(.*\)"$/\1/p' "$root/Cargo.toml" | head -n 1)

case "$target" in
  *-pc-windows-msvc) windows=yes exe=.exe ;;
  *) windows='' exe='' ;;
esac

cargo build --release --locked --target "$target" --manifest-path "$root/Cargo.toml" -p pinrail-host
cargo build --profile release-cli --locked --target "$target" --manifest-path "$root/Cargo.toml" -p pinrail
built=$(cargo metadata --format-version 1 --no-deps --manifest-path "$root/Cargo.toml" | sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p')/$target

staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
cp "$built/release/pinrail-host$exe" "$staging/"
cp "$built/release-cli/pinrail$exe" "$staging/"
# the ConPTY that the host's build put beside it, which the host loads
if [ -n "$windows" ]; then cp -R "$built/release/conpty" "$staging/"; fi
cp "$root/LICENSE" "$root/NOTICE" "$staging/"
notices="$root/desktop/app/notices/THIRD_PARTY_NOTICES.txt"
if [ -f "$notices" ]; then cp "$notices" "$staging/"; fi

# each reports the version the archive is named for
for program in pinrail-host pinrail; do
  said=$("$staging/$program$exe" --version | tr -d '\r')
  case "$said" in
    *" $version" | *"/$version") ;;
    *) echo "host-archive: $program says \"$said\", not $version" >&2; exit 1 ;;
  esac
done

mkdir -p "$out"
if [ -n "$windows" ]; then
  archive="$out/pinrail-host-$version-$target.zip"
  rm -f "$archive"
  # Windows' own tar, which writes a zip for a name that ends in .zip
  tar_exe="$(cygpath -u "$SYSTEMROOT")/System32/tar.exe"
  archive_win=$(cygpath -w "$(cd "$out" && pwd)/$(basename "$archive")")
  (cd "$staging" && "$tar_exe" -a -c -f "$archive_win" -- *)
else
  archive="$out/pinrail-host-$version-$target.tar.gz"
  # the files by name, so the archive holds no entry for the folder itself
  (cd "$staging" && tar -czf - -- *) > "$archive"
fi
echo "$archive"
