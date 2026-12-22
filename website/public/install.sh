#!/bin/sh
# Installs Pinrail (desktop app + `pinrail` CLI) on macOS and Linux:
#
#   curl -fsSL https://pinrail.dev/install.sh | sh
#
# macOS: verifies and installs Pinrail.app into /Applications (or ~/Applications
# when /Applications is not writable) and links ~/.local/bin/pinrail.
# Linux: verifies and installs the native .deb (Debian/Ubuntu), .rpm (Fedora/RHEL)
# or AppImage + desktop entry and ~/.local/bin/pinrail.
# With --server, it installs only what a server needs to be reached without
# SSH: the Pinrail host and a user service that starts it at login.
# Running this script again upgrades an existing installation.
set -eu

REPO="forgeplane/pinrail"
DOWNLOAD_PAGE="https://pinrail.dev/download/"
DOCS_URL="https://pinrail.dev/docs/getting-started/install/"
TMP_DIR=""
# the links to programs this script made, quoted, for the uninstall line
LINKED=""
STAGE_DIR=""
BACKUP_DIR=""
TARGET_APP=""
STAGE_FILE=""
CLEANED_UP=0

say() {
  printf '%s\n' "$*"
}

print_banner() {
  if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != "dumb" ]; then
    bold=$(printf '\033[1m')
    dim=$(printf '\033[2m')
    accent=$(printf '\033[38;5;167m')
    orange=$(printf '\033[38;5;209m')
    reset=$(printf '\033[0m')
  else
    bold=""
    dim=""
    accent=""
    orange=""
    reset=""
  fi
  # Skip 255 for equal odds. Fall back to the original if od is unavailable.
  choice=0
  while byte=$(od -An -N1 -tu1 /dev/urandom 2>/dev/null); do
    if [ "$((byte))" -lt 255 ]; then
      choice=$((byte % 3))
      break
    fi
  done

  tag='Run coding agents. Review their work.'
  printf '\n'
  case "$choice" in
    0) # Original
      cat <<EOF
  ${bold}┃  ${accent}╱${reset}${bold}┃${reset}   ${bold}█▀█ █ █▄ █ █▀█ ▄▀█ █ █${reset}
 ${bold}━╋━${accent}╱${reset}${bold}━╋━${reset}  ${bold}█▀▀ █ █ ▀█ █▀▄ █▀█ █ █▄▄${reset}
  ${bold}┃${accent}╱${reset}${bold}  ┃${reset}   ${dim}${tag}${reset}
EOF
      ;;
    1) # Express
      cat <<EOF
 ${bold}    ▄${orange}▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄${reset}
 ${bold}  ▄█▀▀▀█${orange}▐${reset}${bold} ▪ ▪ ▪ ▪ ${orange}▐${reset}${bold} ▪ ▪ ▪ ▪ ${orange}▐${reset}${bold} PINRAIL ${orange}▐${reset}
 ${orange} ◢━━━━━━┷━━━━━━━━━┷━━━━━━━━━┷━━━━━━━━━┛${reset}
 ${dim}━━━●━━●━━━━●━━●━━━━━━●━━●━━━━━━●━━●━━━━━━${reset}
 ${dim}${tag}${reset}
EOF
      ;;
    2) # Alpine
      cat <<EOF
 ${orange}      ◒${reset}   ${bold}╱╲${reset}       ${bold}█▀█ █ █▄ █ █▀█ ▄▀█ █ █${reset}
 ${dim}    ╱╲  ${reset}${bold}╱╲╱  ╲${reset}     ${bold}█▀▀ █ █ ▀█ █▀▄ █▀█ █ █▄▄${reset}
 ${dim}  ╱╲  ╲╱      ╲${reset}
 ${orange}◢██▌▪▪▪▐▪▪▪▐▪▪▪▌${reset}   ${dim}Run coding agents.${reset}
 ${dim}━┯━━┯━━┯━━┯━━┯━━${reset}   ${dim}Review their work.${reset}
EOF
      ;;
  esac
  printf '\n'
}

warn() {
  printf 'pinrail: warning: %s\n' "$*" >&2
}

fail() {
  printf 'pinrail: %s\n' "$*" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || fail "requires '$1' to be installed"
}

cleanup() {
  if [ "$CLEANED_UP" = "1" ]; then
    return 0
  fi
  CLEANED_UP=1
  set +e
  trap '' INT TERM HUP

  if [ -n "$BACKUP_DIR" ]; then
    if [ -n "$TARGET_APP" ]; then
      if [ -e "$BACKUP_DIR/Pinrail.app" ] || [ -L "$BACKUP_DIR/Pinrail.app" ]; then
        if [ ! -e "$TARGET_APP" ] && [ ! -L "$TARGET_APP" ]; then
          if mv "$BACKUP_DIR/Pinrail.app" "$TARGET_APP"; then
            warn "restored previous Pinrail.app at $TARGET_APP"
          fi
        fi
      fi
      if [ -e "$BACKUP_DIR/Pinrail.app" ] || [ -L "$BACKUP_DIR/Pinrail.app" ]; then
        warn "previous app backup preserved at $BACKUP_DIR/Pinrail.app"
      else
        rm -rf "$BACKUP_DIR" || true
      fi
    else
      rm -rf "$BACKUP_DIR" || true
    fi
  fi

  if [ -n "$STAGE_FILE" ] && { [ -e "$STAGE_FILE" ] || [ -L "$STAGE_FILE" ]; }; then
    rm -f "$STAGE_FILE" || true
  fi
  if [ -n "$STAGE_DIR" ] && [ -d "$STAGE_DIR" ]; then
    rm -rf "$STAGE_DIR" || true
  fi
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR" || true
  fi
}

install_file_atomic() {
  src=$1
  dest_dir=$2
  dest_name=$3
  STAGE_FILE=$(mktemp "$dest_dir/.$dest_name.new.XXXXXX")
  chmod 755 "$src"
  mv -f "$src" "$STAGE_FILE"
  chmod 755 "$STAGE_FILE"
  mv -f "$STAGE_FILE" "$dest_dir/$dest_name"
  STAGE_FILE=""
}

usage() {
  cat <<'EOF'
Install Pinrail (desktop app and `pinrail` CLI) on macOS and Linux.

Usage:
  curl -fsSL https://pinrail.dev/install.sh | sh
  curl -fsSL https://pinrail.dev/install.sh | sh -s -- [OPTIONS]

Options:
  --version <ver>       Install a specific release (for example 0.8.0 or v0.8.0)
  --format <fmt>        Linux format: auto (default), deb, rpm, or appimage
  --app-dir <dir>       macOS Applications directory (default: /Applications or ~/Applications)
  --bin-dir <dir>       Directory for CLI symlinks/binaries (default: ~/.local/bin)
  --server              Install the Pinrail host and a user service that starts it
                        at login, for a machine you pair with a code instead of SSH
                        (on macOS, it installs the app, which includes the host)
  --dry-run             Show what would be downloaded and installed without making changes
  -h, --help            Show this help message

Environment variables:
  PINRAIL_VERSION       Same as --version
  PINRAIL_FORMAT        Same as --format
  PINRAIL_APP_DIR       Same as --app-dir
  PINRAIL_BIN_DIR       Same as --bin-dir
  PINRAIL_RELEASES_BASE Override the release download base URL

Uninstall:
  macOS:          rm -rf /Applications/Pinrail.app ~/.local/bin/pinrail
  Linux (.deb):   sudo apt remove pinrail
  Linux (.rpm):   sudo dnf remove pinrail
  Linux AppImage: rm -rf ~/.local/share/pinrail/Pinrail.AppImage \
                    ~/.local/bin/pinrail ~/.local/bin/pinrail-desktop \
                    ~/.local/share/applications/pinrail.desktop \
                    ~/.local/share/icons/hicolor/scalable/apps/pinrail.svg

More details: https://pinrail.dev/docs/getting-started/install/
EOF
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{ print tolower($1) }'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{ print tolower($1) }'
  else
    fail "requires 'sha256sum' or 'shasum' to verify downloads"
  fi
}

lookup_sha256() {
  sums_file=$1
  asset_name=$2
  awk -v f="$asset_name" '
    {
      name = $2
      sub(/^\*/, "", name)
      if (name == f) {
        print tolower($1)
        exit
      }
    }
  ' "$sums_file"
}

download_and_verify() {
  base_url=$1
  sums_file=$2
  asset_name=$3
  dest_path=$4

  expected=$(lookup_sha256 "$sums_file" "$asset_name")
  if [ -z "$expected" ]; then
    fail "checksum for $asset_name not found in SHA256SUMS"
  fi

  say "Downloading $asset_name..."
  curl -fsSL "$base_url/$asset_name" -o "$dest_path" \
    || fail "failed to download $base_url/$asset_name"

  actual=$(sha256_file "$dest_path")
  if [ "$actual" != "$expected" ]; then
    fail "checksum mismatch for $asset_name (expected $expected, got $actual)"
  fi
  say "Verified SHA-256 for $asset_name."
}

print_path_hint() {
  bin_dir=$1
  case ":${PATH:-}:" in
    *":$bin_dir:"*) return 0 ;;
  esac
  say ""
  say "Note: $bin_dir is not on your PATH yet."
  case "${SHELL:-}" in
    */fish)
      say "Add it with:  fish_add_path \"$bin_dir\""
      ;;
    *)
      say "Add this line to your shell profile (~/.zshrc or ~/.bashrc), then open a new terminal:"
      say "  export PATH=\"$bin_dir:\$PATH\""
      ;;
  esac
}

detect_os() {
  raw_os=${PINRAIL_OS:-$(uname -s)}
  case "$raw_os" in
    Darwin) printf 'macos' ;;
    Linux) printf 'linux' ;;
    MINGW* | MSYS* | CYGWIN*)
      fail "this script installs Pinrail on macOS and Linux. On Windows, run 'irm https://pinrail.dev/install.ps1 | iex' in PowerShell, or download the installer from $DOWNLOAD_PAGE"
      ;;
    *)
      fail "unsupported operating system: $raw_os (see $DOWNLOAD_PAGE)"
      ;;
  esac
}

detect_arch() {
  raw_arch=${PINRAIL_ARCH:-$(uname -m)}
  case "$raw_arch" in
    x86_64 | amd64) printf 'x86_64' ;;
    aarch64 | arm64) printf 'aarch64' ;;
    *)
      fail "no Pinrail build for architecture: $raw_arch (supported: x86_64, aarch64; see $DOWNLOAD_PAGE)"
      ;;
  esac
}

choose_mac_app_dir() {
  explicit=$1
  if [ -n "$explicit" ]; then
    printf '%s' "$explicit"
    return 0
  fi
  if [ -d /Applications ] && [ -w /Applications ] \
    && { [ ! -e /Applications/Pinrail.app ] || [ -w /Applications/Pinrail.app ]; }; then
    printf '/Applications'
  else
    printf '%s/Applications' "$HOME"
  fi
}

can_elevate() {
  if [ "$(id -u)" = "0" ]; then
    return 0
  fi
  command -v sudo >/dev/null 2>&1
}

run_root() {
  if [ "$(id -u)" = "0" ]; then
    "$@"
  else
    sudo "$@"
  fi
}

choose_linux_format() {
  requested=$1
  case "$requested" in
    auto)
      if command -v apt-get >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1; then
        if can_elevate; then
          printf 'deb'
        else
          warn "apt-get found, but sudo is unavailable; falling back to AppImage"
          printf 'appimage'
        fi
      elif command -v dnf >/dev/null 2>&1; then
        if can_elevate; then
          printf 'rpm'
        else
          warn "dnf found, but sudo is unavailable; falling back to AppImage"
          printf 'appimage'
        fi
      else
        printf 'appimage'
      fi
      ;;
    deb | rpm | appimage)
      printf '%s' "$requested"
      ;;
    *)
      fail "unknown Linux format '$requested' (expected: auto, deb, rpm, or appimage)"
      ;;
  esac
}

install_macos() {
  base_url=$1
  app_dir=$2
  bin_dir=$3
  dry_run=$4
  server=$5
  if [ "$app_dir" != "/" ]; then
    app_dir=${app_dir%/}
  fi
  asset="pinrail-app-universal.app.tar.gz"
  app_path="$app_dir/Pinrail.app"

  if [ -z "${PINRAIL_OS:-}" ] && command -v sw_vers >/dev/null 2>&1; then
    mac_ver=$(sw_vers -productVersion 2>/dev/null || true)
    mac_major=${mac_ver%%.*}
    case "$mac_major" in
      '' | *[!0-9]*) ;;
      *)
        if [ "$mac_major" -lt 13 ]; then
          warn "Pinrail requires macOS 13 or later (detected macOS $mac_ver)"
        fi
        ;;
    esac
  fi

  if [ "$dry_run" = "1" ]; then
    say "[dry-run] OS: macOS (universal)"
    say "[dry-run] Checksums: $base_url/SHA256SUMS"
    say "[dry-run] Download:  $base_url/$asset"
    say "[dry-run] Install:   $app_path"
    say "[dry-run] CLI link:  $bin_dir/pinrail -> $app_path/Contents/MacOS/pinrail-cli"
    return 0
  fi

  need curl
  need tar
  need awk

  TMP_DIR=$(mktemp -d)
  say "Fetching SHA256SUMS..."
  curl -fsSL "$base_url/SHA256SUMS" -o "$TMP_DIR/SHA256SUMS" \
    || fail "failed to fetch $base_url/SHA256SUMS"

  download_and_verify "$base_url" "$TMP_DIR/SHA256SUMS" "$asset" "$TMP_DIR/$asset"

  say "Extracting Pinrail.app..."
  tar -xzf "$TMP_DIR/$asset" -C "$TMP_DIR"
  [ -d "$TMP_DIR/Pinrail.app" ] || fail "archive did not contain Pinrail.app"

  if [ "${PINRAIL_SKIP_CODESIGN:-0}" != "1" ] && [ -x /usr/bin/codesign ]; then
    /usr/bin/codesign --verify --deep --strict "$TMP_DIR/Pinrail.app" \
      || fail "code signature verification failed for Pinrail.app"
  fi

  mkdir -p "$app_dir"
  STAGE_DIR=$(mktemp -d "$app_dir/.Pinrail.stage.XXXXXX")
  mv "$TMP_DIR/Pinrail.app" "$STAGE_DIR/Pinrail.app" \
    || fail "could not stage Pinrail.app in $app_dir"

  if [ -e "$app_path" ] || [ -L "$app_path" ]; then
    BACKUP_DIR=$(mktemp -d "$app_dir/.Pinrail.backup.XXXXXX")
    TARGET_APP="$app_path"
    mv "$app_path" "$BACKUP_DIR/Pinrail.app" \
      || fail "could not back up existing $app_path"
  fi

  if ! mv "$STAGE_DIR/Pinrail.app" "$app_path"; then
    fail "could not move Pinrail.app into $app_dir"
  fi

  TARGET_APP=""
  if [ -n "$BACKUP_DIR" ]; then
    if rm -rf "$BACKUP_DIR"; then
      BACKUP_DIR=""
    fi
  fi
  if [ -n "$STAGE_DIR" ]; then
    if rm -rf "$STAGE_DIR"; then
      STAGE_DIR=""
    fi
  fi

  lsregister="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
  if [ -x "$lsregister" ]; then
    "$lsregister" -f "$app_path" >/dev/null 2>&1 || true
  fi

  mkdir -p "$bin_dir"
  if [ "$server" = "1" ]; then
    # a server: the host and the CLI, linked unless others are there
    LINKED=""
    host="$app_path/Contents/Helpers/Pinrail Host.app/Contents/MacOS/pinrail-host"
    link_command "$app_path/Contents/MacOS/pinrail-cli" "$bin_dir" "pinrail"
    link_command "$host" "$bin_dir" "pinrail-host"
    say ""
    say "Pinrail installed to $app_path"
    print_path_hint "$bin_dir"
    run=$(command_name "$bin_dir" "$host" pinrail-host)
    install_service "$host" "$run"
    say "Uninstall: $run service remove; $run stop; rm -rf \"$app_path\"; rm -f$LINKED"
    return 0
  fi
  ln -sfn "$app_path/Contents/MacOS/pinrail-cli" "$bin_dir/pinrail"

  say ""
  say "Pinrail installed to $app_path"
  say "CLI linked at $bin_dir/pinrail"
  print_path_hint "$bin_dir"
  say ""
  say "Next: open Pinrail (open -a \"$app_path\") to finish setup."
  say "Uninstall: rm -rf \"$app_path\" \"$bin_dir/pinrail\""
}

write_linux_icon() {
  icon_path=$1
  cat >"$icon_path" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><defs><mask id="c" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><g transform="rotate(20 12 13.4)"><rect x="9.6" y="2.2" width="4.8" height="20.6" rx="2.4" fill="#000"/></g></mask></defs><rect width="24" height="24" rx="5.4" fill="#1c1a17"/><g transform="translate(12 12) scale(0.8) translate(-12 -12.2)"><rect x="1.2" y="12.6" width="21.6" height="3.4" rx="1.7" fill="#f1ebdf"/><g mask="url(#c)"><rect x="4" y="3.4" width="3" height="17.6" rx="1.5" fill="#f1ebdf"/><rect x="17" y="3.4" width="3" height="17.6" rx="1.5" fill="#f1ebdf"/></g><g transform="rotate(20 12 13.4)"><rect x="10.5" y="3.2" width="3" height="18.6" rx="1.5" fill="#e5694f"/></g></g></svg>
EOF
}

install_linux() {
  base_url=$1
  arch=$2
  format=$3
  bin_dir=$4
  dry_run=$5

  if [ "$arch" = "x86_64" ]; then
    deb_asset="pinrail-app-amd64.deb"
    rpm_asset="pinrail-app-x86_64.rpm"
    appimage_asset="pinrail-app-amd64.AppImage"
    cli_asset="pinrail-cli-x86_64-unknown-linux-gnu.tar.gz"
  else
    deb_asset="pinrail-app-arm64.deb"
    rpm_asset="pinrail-app-aarch64.rpm"
    appimage_asset="pinrail-app-aarch64.AppImage"
    cli_asset="pinrail-cli-aarch64-unknown-linux-gnu.tar.gz"
  fi

  data_home=${XDG_DATA_HOME:-$HOME/.local/share}
  appimage_dest="$data_home/pinrail/Pinrail.AppImage"
  desktop_file="$data_home/applications/pinrail.desktop"
  icon_file="$data_home/icons/hicolor/scalable/apps/pinrail.svg"

  if [ "$dry_run" = "1" ]; then
    say "[dry-run] OS: Linux ($arch)"
    say "[dry-run] Format:    $format"
    say "[dry-run] Checksums: $base_url/SHA256SUMS"
    case "$format" in
      deb)
        say "[dry-run] Download:  $base_url/$deb_asset"
        say "[dry-run] Install:   apt-get update && apt-get install -y <tmp>/$deb_asset"
        ;;
      rpm)
        say "[dry-run] Download:  $base_url/$rpm_asset"
        say "[dry-run] Install:   dnf install -y <tmp>/$rpm_asset"
        ;;
      appimage)
        say "[dry-run] Download:  $base_url/$appimage_asset"
        say "[dry-run] Download:  $base_url/$cli_asset"
        say "[dry-run] AppImage:  $appimage_dest"
        say "[dry-run] Launcher:  $bin_dir/pinrail-desktop -> $appimage_dest"
        say "[dry-run] CLI:       $bin_dir/pinrail"
        say "[dry-run] Desktop:   $desktop_file"
        ;;
    esac
    return 0
  fi

  need curl
  need awk

  TMP_DIR=$(mktemp -d)
  say "Fetching SHA256SUMS..."
  curl -fsSL "$base_url/SHA256SUMS" -o "$TMP_DIR/SHA256SUMS" \
    || fail "failed to fetch $base_url/SHA256SUMS"

  case "$format" in
    deb)
      need apt-get
      can_elevate || fail "installing a .deb package requires root or sudo (or re-run with --format appimage)"
      download_and_verify "$base_url" "$TMP_DIR/SHA256SUMS" "$deb_asset" "$TMP_DIR/$deb_asset"
      chmod 755 "$TMP_DIR"
      chmod 644 "$TMP_DIR/$deb_asset"
      # without current package lists, apt cannot find the app's libraries
      say "Updating the package lists with apt..."
      run_root apt-get update \
        || warn "apt-get update failed; installing with the package lists as they are"
      say "Installing $deb_asset with apt..."
      run_root apt-get install -y "$TMP_DIR/$deb_asset"
      pkg_name="pinrail"
      if command -v dpkg-deb >/dev/null 2>&1; then
        detected_pkg=$(dpkg-deb -f "$TMP_DIR/$deb_asset" Package 2>/dev/null || true)
        [ -n "$detected_pkg" ] && pkg_name=$detected_pkg
      fi
      say ""
      say "Pinrail installed via apt (/usr/bin/pinrail-desktop and /usr/bin/pinrail)."
      say "Next: launch Pinrail from your application menu or run 'pinrail-desktop'."
      say "Uninstall: sudo apt remove $pkg_name"
      ;;
    rpm)
      need dnf
      can_elevate || fail "installing an .rpm package requires root or sudo (or re-run with --format appimage)"
      download_and_verify "$base_url" "$TMP_DIR/SHA256SUMS" "$rpm_asset" "$TMP_DIR/$rpm_asset"
      say "Installing $rpm_asset with dnf..."
      run_root dnf install -y "$TMP_DIR/$rpm_asset"
      pkg_name="pinrail"
      if command -v rpm >/dev/null 2>&1; then
        detected_pkg=$(rpm -qp --qf '%{NAME}' "$TMP_DIR/$rpm_asset" 2>/dev/null || true)
        [ -n "$detected_pkg" ] && pkg_name=$detected_pkg
      fi
      say ""
      say "Pinrail installed via dnf (/usr/bin/pinrail-desktop and /usr/bin/pinrail)."
      say "Next: launch Pinrail from your application menu or run 'pinrail-desktop'."
      say "Uninstall: sudo dnf remove $pkg_name"
      ;;
    appimage)
      need tar
      download_and_verify "$base_url" "$TMP_DIR/SHA256SUMS" "$appimage_asset" "$TMP_DIR/$appimage_asset"
      download_and_verify "$base_url" "$TMP_DIR/SHA256SUMS" "$cli_asset" "$TMP_DIR/$cli_asset"

      mkdir -p "$data_home/pinrail" "$bin_dir" "$data_home/applications" "$data_home/icons/hicolor/scalable/apps"
      install_file_atomic "$TMP_DIR/$appimage_asset" "$data_home/pinrail" "Pinrail.AppImage"
      ln -sfn "$appimage_dest" "$bin_dir/pinrail-desktop"

      mkdir -p "$TMP_DIR/cli"
      tar -xzf "$TMP_DIR/$cli_asset" -C "$TMP_DIR/cli"
      [ -f "$TMP_DIR/cli/pinrail" ] || fail "CLI archive did not contain pinrail"
      install_file_atomic "$TMP_DIR/cli/pinrail" "$bin_dir" "pinrail"

      write_linux_icon "$icon_file"
      cat >"$desktop_file" <<EOF
[Desktop Entry]
Type=Application
Name=Pinrail
Comment=Run coding agents and review their work in one place
Exec=$appimage_dest %U
Icon=pinrail
Terminal=false
Categories=Development;
StartupWMClass=pinrail-desktop
EOF
      if command -v update-desktop-database >/dev/null 2>&1; then
        update-desktop-database "$data_home/applications" >/dev/null 2>&1 || true
      fi
      if [ -f "$data_home/icons/hicolor/icon-theme.cache" ] && command -v gtk-update-icon-cache >/dev/null 2>&1; then
        gtk-update-icon-cache -f -t "$data_home/icons/hicolor" >/dev/null 2>&1 || true
      fi

      say ""
      say "Pinrail AppImage installed to $appimage_dest"
      say "Launcher linked at $bin_dir/pinrail-desktop"
      say "CLI installed at $bin_dir/pinrail"
      print_path_hint "$bin_dir"
      say ""
      say "Next: launch Pinrail from your application menu or run 'pinrail-desktop'."
      say "Uninstall: rm -rf \"$appimage_dest\" \"$bin_dir/pinrail\" \"$bin_dir/pinrail-desktop\" \"$desktop_file\" \"$icon_file\""
      ;;
  esac
}

# Links $bin_dir/$name to $target, unless something else is there
# already: a file, or a link to a program that is not Pinrail's. Adds the
# link to LINKED, for the uninstall line.
link_command() {
  target=$1
  bin_dir=$2
  name=$3
  link="$bin_dir/$name"
  if [ ! -e "$link" ] && [ ! -L "$link" ]; then
    ln -sfn "$target" "$link"
  elif [ -L "$link" ] && pinrail_link "$link"; then
    ln -sfn "$target" "$link"
  else
    warn "left $link as it is; $target is the $name this script installed"
    return 0
  fi
  LINKED="$LINKED \"$link\""
}

# Whether the link $1 leads to a program of Pinrail's: one installed for a
# server, or one inside the app.
pinrail_link() {
  case "$(readlink "$1")" in
    "$HOME/.local/share/pinrail/"* | */Pinrail.app/* | */pinrail-app*) return 0 ;;
    *) return 1 ;;
  esac
}

# How to run the program $2, linked in $1 as $3: by its name when $1 is
# on the PATH and the link is the script's, otherwise by its full path.
command_name() {
  case ":${PATH:-}:" in
    *":$1:"*)
      if [ "$(readlink "$1/$3" 2>/dev/null)" = "$2" ]; then
        printf '%s' "$3"
        return 0
      fi
      ;;
  esac
  printf '"%s"' "$2"
}

# Installs the service that starts the host at login, and says how to pair.
# $2 is how to run the host, as command_name gives it.
install_service() {
  host=$1
  run=$2
  "$host" service install || fail "could not install the service that starts the Pinrail host"
  say ""
  say "To pair this machine with Pinrail on your computer, run:"
  say ""
  say "  $run pair-code"
  say ""
  say "It prints a link to paste into Pinrail, in Settings > Hosts > Add a server > Pair with a code."
}

install_server_linux() {
  base_url=$1
  arch=$2
  bin_dir=$3
  dry_run=$4
  target="$arch-unknown-linux-musl"
  dest="$HOME/.local/share/pinrail/bin"

  if [ "$dry_run" = "1" ]; then
    say "[dry-run] OS: Linux ($arch), server"
    say "[dry-run] Checksums: $base_url/SHA256SUMS"
    say "[dry-run] Download:  $base_url/pinrail-host-<version>-$target.tar.gz"
    say "[dry-run] Install:   $dest/pinrail-host and $dest/pinrail"
    say "[dry-run] Links:     $bin_dir/pinrail-host, $bin_dir/pinrail"
    say "[dry-run] Service:   pinrail-host service install"
    return 0
  fi

  need curl
  need awk
  need tar

  # staged beside where it is installed: the programs run once before they
  # are installed, and /tmp may not allow that
  mkdir -p "$dest" "$bin_dir"
  TMP_DIR=$(mktemp -d "$dest/.install.XXXXXX")
  say "Fetching SHA256SUMS..."
  curl -fsSL "$base_url/SHA256SUMS" -o "$TMP_DIR/SHA256SUMS" \
    || fail "failed to fetch $base_url/SHA256SUMS"
  # the archive's name holds the release's version, which SHA256SUMS lists
  asset=$(awk -v t="$target" '
    {
      name = $2
      sub(/^\*/, "", name)
      if (name ~ ("^pinrail-host-.*-" t "\\.tar\\.gz$")) {
        print name
        exit
      }
    }
  ' "$TMP_DIR/SHA256SUMS")
  [ -n "$asset" ] || fail "this release has no Pinrail host for $target"
  download_and_verify "$base_url" "$TMP_DIR/SHA256SUMS" "$asset" "$TMP_DIR/$asset"

  mkdir -p "$TMP_DIR/host"
  tar -xzf "$TMP_DIR/$asset" -C "$TMP_DIR/host"
  for program in pinrail-host pinrail; do
    [ -f "$TMP_DIR/host/$program" ] || fail "the archive did not contain $program"
    "$TMP_DIR/host/$program" --version >/dev/null 2>&1 \
      || fail "the $program in the archive does not run on this machine"
  done
  install_file_atomic "$TMP_DIR/host/pinrail-host" "$dest" "pinrail-host"
  install_file_atomic "$TMP_DIR/host/pinrail" "$dest" "pinrail"
  link_command "$dest/pinrail-host" "$bin_dir" "pinrail-host"
  link_command "$dest/pinrail" "$bin_dir" "pinrail"

  say ""
  say "Pinrail host installed to $dest"
  print_path_hint "$bin_dir"
  run=$(command_name "$bin_dir" "$dest/pinrail-host" pinrail-host)
  install_service "$dest/pinrail-host" "$run"
  # the programs and the links this script made, one by one: the folder
  # is removed only once nothing else is left in it
  say "Uninstall: $run service remove; $run stop; rm -f \"$dest/pinrail-host\" \"$dest/pinrail\"$LINKED; rmdir \"$dest\" 2>/dev/null || true"
}

main() {
  version=${PINRAIL_VERSION:-}
  format=${PINRAIL_FORMAT:-auto}
  app_dir=${PINRAIL_APP_DIR:-}
  bin_dir=${PINRAIL_BIN_DIR:-$HOME/.local/bin}
  dry_run=0
  server=0

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --version)
        [ "$#" -ge 2 ] || fail "--version requires a value"
        version=$2
        shift 2
        ;;
      --version=*)
        version=${1#--version=}
        shift
        ;;
      --format)
        [ "$#" -ge 2 ] || fail "--format requires a value"
        format=$2
        shift 2
        ;;
      --format=*)
        format=${1#--format=}
        shift
        ;;
      --app-dir)
        [ "$#" -ge 2 ] || fail "--app-dir requires a value"
        app_dir=$2
        shift 2
        ;;
      --app-dir=*)
        app_dir=${1#--app-dir=}
        shift
        ;;
      --bin-dir)
        [ "$#" -ge 2 ] || fail "--bin-dir requires a value"
        bin_dir=$2
        shift 2
        ;;
      --bin-dir=*)
        bin_dir=${1#--bin-dir=}
        shift
        ;;
      --dry-run)
        dry_run=1
        shift
        ;;
      --server)
        server=1
        shift
        ;;
      -h | --help)
        usage
        exit 0
        ;;
      *)
        fail "unknown option: $1 (run with --help for usage)"
        ;;
    esac
  done

  trap cleanup EXIT
  trap 'cleanup; exit 130' INT
  trap 'cleanup; exit 143' TERM
  trap 'cleanup; exit 129' HUP

  if [ -n "${PINRAIL_RELEASES_BASE:-}" ]; then
    base_url=${PINRAIL_RELEASES_BASE%/}
  elif [ -n "$version" ]; then
    tag="v${version#v}"
    base_url="https://github.com/$REPO/releases/download/$tag"
  else
    base_url="https://github.com/$REPO/releases/latest/download"
  fi

  os=$(detect_os)
  arch=$(detect_arch)

  print_banner

  if [ "$os" = "macos" ]; then
    chosen_app_dir=$(choose_mac_app_dir "$app_dir")
    install_macos "$base_url" "$chosen_app_dir" "$bin_dir" "$dry_run" "$server"
    if [ "$server" = "1" ] && [ "$dry_run" = "1" ]; then
      say "[dry-run] Service:   pinrail-host service install"
    fi
  elif [ "$server" = "1" ]; then
    install_server_linux "$base_url" "$arch" "$bin_dir" "$dry_run"
  else
    chosen_format=$(choose_linux_format "$format")
    install_linux "$base_url" "$arch" "$chosen_format" "$bin_dir" "$dry_run"
  fi

  say "Docs: $DOCS_URL"
}

main "$@"
