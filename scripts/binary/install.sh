#!/bin/sh
# Installs the standalone `tspec` binary (no Node.js needed) on Linux or macOS.
#
# Run from a checked-out release tag:
#   sh scripts/binary/install.sh
#
# TSPEC_VERSION      exact stable release to install, e.g. 0.1.0 or v0.1.0 (default: latest stable)
# TSPEC_INSTALL_DIR  where to put it (default: ~/.local/bin)
# TSPEC_INSTALL_NAME file name to install as (default: tspec)
# TSPEC_RELEASES_URL releases page to install from (default: this project's GitHub Releases; loopback for tests)
set -eu

OFFICIAL_RELEASES=https://github.com/gongshangzheng/torcho-spec/releases
fail() { echo "tspec install: $*" >&2; exit 1; }

# The binary and SHA256SUMS come from the same place, so a remote plain HTTP
# source could swap both: only https, or http to this machine. The host is
# parsed, not prefix-matched: http://localhost:80@evil.example/ names
# evil.example, so anything with a user part is refused.
check_source() {
  case "$2" in
    https://*) scheme=https authority=${2#https://} ;;
    http://*) scheme=http authority=${2#http://} ;;
    *) fail "$1 must use https (or http to localhost): $2" ;;
  esac
  authority=${authority%%/*}
  authority=${authority%%\?*}
  authority=${authority%%#*}
  case "$authority" in *@*) fail "$1 must use https (or http to localhost): $2" ;; esac
  [ "$scheme" = https ] && return 0
  host=$authority
  case "$authority" in
    "[::1]:"* | localhost:* | 127.0.0.1:*)
      host=${authority%:*}
      case "${authority##*:}" in "" | *[!0-9]*) fail "$1 has an invalid port: $2" ;; esac
      ;;
  esac
  case "$host" in
    localhost | 127.0.0.1 | "[::1]") return 0 ;;
    *) fail "$1 must use https (or http to localhost): $2" ;;
  esac
}

check_releases_source() {
  [ "$1" = "$OFFICIAL_RELEASES" ] && return 0
  authority=${1#*://}
  authority=${authority%%/*}
  authority=${authority%%\?*}
  authority=${authority%%#*}
  case "$authority" in
    "[::1]" | "[::1]:"*) return 0 ;;
  esac
  host=${authority%%:*}
  case "$host" in
    localhost | 127.0.0.1) return 0 ;;
  esac
  fail "TSPEC_RELEASES_URL must point to $OFFICIAL_RELEASES (or localhost for tests): $1"
}

main() {
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) fail "unsupported OS $(uname -s). On Windows, use install.ps1." ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "unsupported CPU $(uname -m) for Torcho Spec standalone releases" ;;
  esac
  # An x64 shell under Rosetta still runs on an Apple Silicon Mac.
  if [ "$os" = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    arch=arm64
  fi
  asset="tspec-$os-$arch"
  # Alpine and other musl distros cannot run the glibc build. Ask glibc first:
  # a glibc system can have musl installed alongside, loader and all.
  if [ "$os" = linux ] && ! getconf GNU_LIBC_VERSION >/dev/null 2>&1 &&
    { ldd --version 2>&1 | grep -qi musl || ls /lib/ld-musl-* >/dev/null 2>&1; }; then
    asset="$asset-musl"
  fi

  version="${TSPEC_VERSION:-latest}"
  if [ "$version" = latest ]; then
    tag=latest
  else
    case "$version" in v*) ;; *) version="v$version" ;; esac
    if ! printf '%s\n' "$version" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
      fail "not a formal release version: $version; use a stable version like 0.1.0, or leave it out for the latest stable release"
    fi
    tag="$version"
  fi
  releases="${TSPEC_RELEASES_URL:-$OFFICIAL_RELEASES}"
  releases=${releases%/}
  check_source TSPEC_RELEASES_URL "$releases"
  check_releases_source "$releases"
  if [ -n "${TSPEC_DOWNLOAD_URL:-}" ]; then
    check_source TSPEC_DOWNLOAD_URL "$TSPEC_DOWNLOAD_URL"
  fi
  if [ -n "${TSPEC_INSTALL_DIR:-}" ]; then
    dir="$TSPEC_INSTALL_DIR"
  elif [ -n "${HOME:-}" ]; then
    dir="$HOME/.local/bin"
  else
    fail "HOME is not set; set TSPEC_INSTALL_DIR to choose where to install"
  fi

  # Staged inside the install dir, not /tmp: /tmp is often mounted noexec, and
  # a same-filesystem mv replaces an existing copy atomically.
  mkdir -p "$dir" || fail "cannot create $dir"
  # Absolute, so the PATH advice below works from any directory.
  dir=$(cd "$dir" && pwd) || fail "cannot use $dir"
  name="${TSPEC_INSTALL_NAME:-tspec}"
  tmp=$(mktemp -d "$dir/.tspec-install.XXXXXX") || fail "cannot write to $dir"
  trap 'rm -rf "$tmp"' EXIT
  download() {
    if command -v curl >/dev/null 2>&1; then
      curl -fsSL --retry 3 -o "$2" "$1"
    elif command -v wget >/dev/null 2>&1; then
      wget -q -O "$2" "$1"
    else
      fail "curl or wget is required"
    fi
  }
  fetch() {
    if command -v curl >/dev/null 2>&1; then
      curl -fsSL --retry 3 "$1"
    elif command -v wget >/dev/null 2>&1; then
      wget -q -O - "$1"
    else
      fail "curl or wget is required"
    fi
  }

  if [ -n "${TSPEC_DOWNLOAD_URL:-}" ]; then
    case "${TSPEC_DOWNLOAD_URL%%://*}" in
      http) scheme=http ;;
      *) scheme=other ;;
    esac
    authority=${TSPEC_DOWNLOAD_URL#*://}
    authority=${authority%%/*}
    authority=${authority%%\?*}
    authority=${authority%%#*}
    case "$authority" in *@*) fail "TSPEC_DOWNLOAD_URL must use http to localhost: $TSPEC_DOWNLOAD_URL" ;; esac
    host=$authority
    case "$authority" in
      "[::1]:"* | localhost:* | 127.0.0.1:*)
        host=${authority%:*}
        case "${authority##*:}" in "" | *[!0-9]*) fail "TSPEC_DOWNLOAD_URL has an invalid port: $TSPEC_DOWNLOAD_URL" ;; esac
        ;;
    esac
    case "$host" in
      localhost | 127.0.0.1 | "[::1]") [ "$scheme" = http ] || fail "TSPEC_DOWNLOAD_URL must use http to localhost: $TSPEC_DOWNLOAD_URL" ;;
      *) fail "TSPEC_DOWNLOAD_URL must use http to localhost: $TSPEC_DOWNLOAD_URL" ;;
    esac
    base=${TSPEC_DOWNLOAD_URL%/}
    if [ "$tag" = latest ]; then
      # A bare fixture base cannot select a release; the coordinator must name
      # the exact version it expects, and the script then checks that version.
      fail "loopback fixtures must set TSPEC_VERSION to an exact formal release"
    fi
  elif [ "$tag" != latest ]; then
    base="$releases/download/$tag"
  else
    # Stable tags from this project's release feed, newest first. Pre-release
    # and scoped tags do not match, and an incomplete newest release is not
    # replaced by an older one.
    tags=$(fetch "$releases.atom" 2>/dev/null |
      grep -o '/releases/tag/v[0-9]*\.[0-9]*\.[0-9]*"' | sed 's#.*/tag/##; s/"$//' | awk '!seen[$0]++') || tags=""
    tag=$(printf '%s\n' "$tags" | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1) || tag=""
    [ -n "$tag" ] || fail "found no stable release at $releases; refusing to install"
    base="$releases/download/$tag"
  fi

  if [ ! -s "$tmp/SHA256SUMS" ]; then
    download "$base/SHA256SUMS" "$tmp/SHA256SUMS" ||
      fail "release ${tag#v} is missing from $releases or has no standalone files"
  fi

  file="$asset.tar.gz"
  expected=$(awk -v f="$file" '$2 == f { print $1 }' "$tmp/SHA256SUMS")
  [ -n "$expected" ] || fail "$asset is not listed in SHA256SUMS for ${tag#v}"

  echo "Downloading $file (${tag#v})..."
  download "$base/$file" "$tmp/$file" || fail "could not download $base/$file; release ${tag#v} has no $file"
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$tmp/$file" | awk '{ print $1 }')
  else
    actual=$(shasum -a 256 "$tmp/$file" | awk '{ print $1 }')
  fi
  [ "$actual" = "$expected" ] || fail "checksum mismatch for $file; refusing to install"

  mkdir "$tmp/unpacked"
  tar -xzf "$tmp/$file" -C "$tmp/unpacked" tspec || fail "could not unpack $file"
  mv "$tmp/unpacked/tspec" "$tmp/$asset"
  chmod 755 "$tmp/$asset"
  if ! installed=$("$tmp/$asset" --version); then
    case "$asset" in
      *-musl) fail "$asset needs the C++ runtime (Alpine 3.17+): apk add libstdc++ libgcc" ;;
      tspec-darwin-*) fail "$asset needs macOS 13 or later" ;;
      *) fail "the downloaded $asset does not run on this machine" ;;
    esac
  fi
  [ "$installed" = "${tag#v}" ] || fail "downloaded $asset reports version $installed, expected ${tag#v}"
  mv -f "$tmp/$asset" "$dir/$name"
  echo "Installed tspec $installed to $dir/$name"

  case ":$PATH:" in
    *":$dir:"*) ;;
    *) echo "Add $dir to your PATH to run it, e.g.: export PATH=\"$dir:\$PATH\"" ;;
  esac
}

main "$@"
