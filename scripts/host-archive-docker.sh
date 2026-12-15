#!/bin/sh
# Builds the server archive of scripts/host-archive.sh in Docker, as the
# release builds it on Ubuntu, for development: arm64 by default, or
# x86-64. Docker has to run the CPU natively: on Apple silicon only arm64
# builds, since Zig crashes under Rosetta. The archive goes in
# desktop/target/host-archives/, and the build is kept in
# desktop/target/host-archive-build/.
#
#   sh scripts/host-archive-docker.sh [aarch64|x86_64]
set -eu

arch=${1:-aarch64}
case "$arch" in
  aarch64) platform=linux/arm64 ;;
  x86_64) platform=linux/amd64 ;;
  *) echo "host-archive-docker: aarch64 or x86_64, not $arch" >&2; exit 1 ;;
esac
root=$(cd "$(dirname "$0")/.." && pwd)
rust=$(sed -n 's/^channel = "\(.*\)"$/\1/p' "$root/rust-toolchain.toml")
zig=$(sed -n 's/^zig = "\(.*\)"$/\1/p' "$root/mise.toml")
mkdir -p "$root/desktop/target/host-archive-build/$arch" "$root/desktop/target/host-archives"

docker run --rm --platform "$platform" \
  -v "$root":/src:ro \
  -v "$root/desktop/target/host-archive-build/$arch":/build \
  -v "$root/desktop/target/host-archives":/out \
  -v pinrail-host-archive-cargo:/usr/local/cargo/registry \
  -e CARGO_TARGET_DIR=/build \
  -e ARCH="$arch" -e ZIG_VERSION="$zig" \
  "rust:$rust-bookworm" sh -c '
    set -eu
    apt-get update -qq > /dev/null
    apt-get install -y -qq musl-tools xz-utils > /dev/null
    rustup target add "$ARCH-unknown-linux-musl" > /dev/null
    curl -fsSL "https://ziglang.org/download/$ZIG_VERSION/zig-$ARCH-linux-$ZIG_VERSION.tar.xz" | tar -xJ -C /opt
    export PATH="/opt/zig-$ARCH-linux-$ZIG_VERSION:$PATH"
    sh /src/scripts/host-archive.sh "$ARCH-unknown-linux-musl" /out
  '
