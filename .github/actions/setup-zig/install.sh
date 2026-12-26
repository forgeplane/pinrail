#!/bin/sh
# Downloads the archive $FILE of Zig $VERSION, unless the cache had it,
# checks it against checksums.txt and puts Zig on the PATH of the steps
# that follow.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
# Windows' own paths have backslashes, which the shell's tools do not take
temp=$(printf '%s' "$RUNNER_TEMP" | tr '\\' '/')
kept="$temp/zig-archive"
archive="$kept/$FILE"

expected=$(awk -v file="$FILE" '$2 == file { print $1 }' "$here/checksums.txt")
if [ -z "$expected" ]; then
  echo "setup-zig: checksums.txt has no checksum for $FILE" >&2
  exit 1
fi

mkdir -p "$kept" "$temp/zig"
if [ ! -f "$archive" ]; then
  curl -fsSL --retry 5 --retry-all-errors -o "$archive" "https://ziglang.org/download/$VERSION/$FILE"
fi
if command -v sha256sum > /dev/null; then
  actual=$(sha256sum < "$archive" | cut -d ' ' -f 1)
else
  actual=$(shasum -a 256 < "$archive" | cut -d ' ' -f 1)
fi
if [ "$actual" != "$expected" ]; then
  echo "setup-zig: $FILE has the checksum $actual, not $expected" >&2
  rm -f "$archive"
  exit 1
fi

case "$FILE" in
  # Windows' own tar reads zip files; Git's does not, and Git has no unzip
  *.zip) "$(printf '%s' "$SYSTEMROOT" | tr '\\' '/')/System32/tar.exe" -xf "$archive" -C "$temp/zig" ;;
  *) tar -xJf "$archive" -C "$temp/zig" ;;
esac
name=${FILE%.zip}
name=${name%.tar.xz}
"$temp/zig/$name/zig" version
printf '%s\n' "$RUNNER_TEMP/zig/$name" >> "$GITHUB_PATH"
