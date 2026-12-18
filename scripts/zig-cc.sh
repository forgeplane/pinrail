#!/bin/sh
# `zig cc` for the target in $ZIG_CC_TARGET, as a C compiler and linker for
# cargo, for cross-compiling in scripts/host-archive-docker.sh. It drops
# the Rust target name, such as --target=x86_64-unknown-linux-musl, that
# cc-rs passes and Zig does not know.
for arg in "$@"; do
  shift
  case "$arg" in
    --target=*) ;;
    *) set -- "$@" "$arg" ;;
  esac
done
exec zig cc -target "$ZIG_CC_TARGET" "$@"
