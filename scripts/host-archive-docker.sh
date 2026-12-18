#!/bin/sh
# Builds the server archive of scripts/host-archive.sh in Docker, as the
# release builds it on Ubuntu, for development: arm64 by default, or
# x86-64. Zig crashes under Rosetta, so on Apple silicon the x86-64 archive
# is cross-compiled in an arm64 container, with `zig cc` as the C compiler
# and the linker. The archive goes in desktop/target/host-archives/, and the
# build is kept in desktop/target/host-archive-build/.
#
#   sh scripts/host-archive-docker.sh [aarch64|x86_64]
set -eu

arch=${1:-aarch64}
case "$arch" in
  aarch64 | x86_64) ;;
  *) echo "host-archive-docker: aarch64 or x86_64, not $arch" >&2; exit 1 ;;
esac
# the container runs this computer's own CPU, so that Zig runs natively
case "$(uname -m)" in
  arm64 | aarch64) native=aarch64 platform=linux/arm64 ;;
  *) native=x86_64 platform=linux/amd64 ;;
esac
root=$(cd "$(dirname "$0")/.." && pwd)
rust=$(sed -n 's/^channel = "\(.*\)"$/\1/p' "$root/rust-toolchain.toml")
zig=$(sed -n 's/^zig = "\(.*\)"$/\1/p' "$root/mise.toml")
build="$root/desktop/target/host-archive-build/$arch"
if [ "$arch" != "$native" ]; then build="$build-cross"; fi
mkdir -p "$build" "$root/desktop/target/host-archives"

docker run --rm --platform "$platform" \
  -v "$root":/src:ro \
  -v "$build":/build \
  -v "$root/desktop/target/host-archives":/out \
  -v pinrail-host-archive-cargo:/usr/local/cargo/registry \
  -e CARGO_TARGET_DIR=/build \
  -e ARCH="$arch" -e NATIVE="$native" -e ZIG_VERSION="$zig" \
  "rust:$rust-bookworm" sh -c '
    set -eu
    apt-get update -qq > /dev/null
    apt-get install -y -qq musl-tools xz-utils > /dev/null
    rustup target add "$ARCH-unknown-linux-musl" > /dev/null
    curl -fsSL "https://ziglang.org/download/$ZIG_VERSION/zig-$NATIVE-linux-$ZIG_VERSION.tar.xz" | tar -xJ -C /opt
    export PATH="/opt/zig-$NATIVE-linux-$ZIG_VERSION:$PATH"
    if [ "$ARCH" != "$NATIVE" ]; then
      # zig cc for the target, without the Rust target name that cc-rs adds
      cp /src/scripts/zig-cc.sh /usr/local/bin/zig-cc
      printf "#!/bin/sh\nexec zig ar \"\$@\"\n" > /usr/local/bin/zig-ar
      chmod +x /usr/local/bin/zig-cc /usr/local/bin/zig-ar
      upper=$(echo "$ARCH" | tr a-z A-Z)_UNKNOWN_LINUX_MUSL
      export ZIG_CC_TARGET="$ARCH-linux-musl"
      export "CC_${ARCH}_unknown_linux_musl=zig-cc" "AR_${ARCH}_unknown_linux_musl=zig-ar"
      export "CARGO_TARGET_${upper}_LINKER=zig-cc"
      export "CARGO_TARGET_${upper}_RUSTFLAGS=-C link-self-contained=no"
    fi
    sh /src/scripts/host-archive.sh "$ARCH-unknown-linux-musl" /out
  '
