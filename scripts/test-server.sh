#!/bin/sh
# Starts the server that the tests of agents on a server reach over SSH:
# a Debian container with sshd and the stand-in agent, and the archive
# Pinrail installs there. It prints the variables the tests read, and
# `stop` removes the container.
#
#   eval "$(sh scripts/test-server.sh start target/test-server)"
#   sh scripts/test-server.sh stop
#
# The archive comes from PINRAIL_HOST_ARCHIVES when it is set. Otherwise,
# on Linux it packs the debug builds that the tests build anyway, which
# run on the server since its C library is at least as new as the
# runner's, and on macOS it builds the musl archive in Docker.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
name=pinrail-test-server
case "${1:-}" in
  stop)
    docker rm -f "$name" > /dev/null 2>&1 || true
    exit 0
    ;;
  start) ;;
  *)
    echo "usage: sh scripts/test-server.sh start <folder> | stop" >&2
    exit 2
    ;;
esac
dir=${2:?the folder for the key and the archive}
mkdir -p "$dir"
dir=$(cd "$dir" && pwd)

version=$(sed -n 's/^version = "\(.*\)"$/\1/p' "$root/desktop/Cargo.toml" | head -n 1)
arch=$(uname -m)
[ "$arch" = arm64 ] && arch=aarch64
archive="pinrail-host-$version-$arch-unknown-linux-musl.tar.gz"
archives=${PINRAIL_HOST_ARCHIVES:-}
if [ -z "$archives" ]; then
  if [ "$(uname -s)" = Linux ]; then
    archives="$dir/archives"
    cargo build --quiet --locked --manifest-path "$root/desktop/Cargo.toml" -p pinrail-host --bin pinrail-host >&2
    cargo build --quiet --locked --manifest-path "$root/cli/Cargo.toml" >&2
    staging=$(mktemp -d)
    cp "$root/desktop/target/debug/pinrail-host" "$root/cli/target/debug/pinrail" "$staging/"
    mkdir -p "$archives"
    (cd "$staging" && tar -czf - -- *) > "$archives/$archive"
    rm -rf "$staging"
  else
    archives="$root/desktop/target/host-archives"
    sh "$root/scripts/host-archive-docker.sh" "$arch" >&2
  fi
fi
if [ ! -f "$archives/$archive" ]; then
  echo "test-server: no $archive in $archives" >&2
  exit 1
fi

[ -f "$dir/key" ] || ssh-keygen -q -t ed25519 -N "" -C pinrail-test -f "$dir/key"
docker build --quiet -t "$name" -f "$root/desktop/core/tests/server/Dockerfile" "$root/desktop/core/tests" > /dev/null
docker rm -f "$name" > /dev/null 2>&1 || true
docker run --detach --name "$name" --publish 127.0.0.1::22 \
  --env AUTHORIZED_KEY="$(cat "$dir/key.pub")" "$name" > /dev/null
port=$(docker port "$name" 22/tcp | head -n 1 | sed 's/.*://')

# sshd takes a moment to start
tries=0
until ssh -i "$dir/key" -p "$port" -o BatchMode=yes -o StrictHostKeyChecking=no \
  -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR dev@127.0.0.1 true 2> /dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -ge 50 ]; then
    echo "test-server: the server does not let the key in" >&2
    docker logs "$name" >&2
    exit 1
  fi
  sleep 0.2
done

echo "export PINRAIL_TEST_SERVER=ssh://dev@127.0.0.1:$port"
echo "export PINRAIL_TEST_SERVER_KEY=$dir/key"
echo "export PINRAIL_HOST_ARCHIVES=$archives"
