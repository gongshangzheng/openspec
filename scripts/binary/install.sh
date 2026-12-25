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
  expected_libc=
  # Alpine and other musl distros cannot run the glibc build. Ask glibc first:
  # a glibc system can have musl installed alongside, loader and all.
  if [ "$os" = linux ] && ! getconf GNU_LIBC_VERSION >/dev/null 2>&1 &&
    { ldd --version 2>&1 | grep -qi musl || ls /lib/ld-musl-* >/dev/null 2>&1; }; then
    asset="$asset-musl"
    expected_libc=musl
  elif [ "$os" = linux ]; then
    expected_libc=glibc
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
  for destination in "$dir/$name" "$dir/graph" "$dir/schemas" "$dir/LICENSE" "$dir/RELEASE-MANIFEST.json"; do
    [ ! -L "$destination" ] || fail "installer: refusing managed destination link $destination"
  done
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
  sha256_file() {
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum "$1" | awk '{ print $1 }'
    else
      shasum -a 256 "$1" | awk '{ print $1 }'
    fi
  }
  json_value() {
    awk -v section="$2" -v key="$3" '
      function value(line) {
        sub(/^[^:]*: */, "", line)
        sub(/,?$/, "", line)
        gsub(/"/, "", line)
        return line
      }
      section == "root" && index($0, "\"" key "\":") {
        print value($0)
        exit
      }
      /^  "[a-zA-Z]+":/ {
        name = $0
        sub(/^  "/, "", name)
        sub(/".*/, "", name)
        current = name
      }
      current == section && index($0, "\"" key "\":") {
        print value($0)
        exit
      }
    ' "$1"
  }
  target_value() {
    awk -v target="$2" -v key="$3" '
      function value(line) {
        sub(/^[^:]*: */, "", line)
        sub(/,?$/, "", line)
        gsub(/"/, "", line)
        return line
      }
      /^    \{/ { asset = "" }
      /^      "asset":/ { asset = value($0) }
      asset == target && index($0, "\"" key "\":") {
        print value($0)
        exit
      }
    ' "$1"
  }
  target_count() {
    awk -v target="$2" '
      function value(line) {
        sub(/^[^:]*: */, "", line)
        sub(/,?$/, "", line)
        gsub(/"/, "", line)
        return line
      }
      /^      "asset":/ && value($0) == target { count++ }
      END { print count + 0 }
    ' "$1"
  }
  duplicate_target() {
    awk '
      function value(line) {
        sub(/^[^:]*: */, "", line)
        sub(/,?$/, "", line)
        gsub(/"/, "", line)
        return line
      }
      function flush() {
        if (asset != "") print "asset:" asset
        if (platform != "" || architecture != "" || libc != "") {
          print "runtime:" platform "-" architecture "-" libc
        }
        asset = platform = architecture = libc = ""
      }
      /^    \{/ { flush() }
      /^      "asset":/ { asset = value($0) }
      /^      "platform":/ { platform = value($0) }
      /^      "architecture":/ { architecture = value($0) }
      /^      "libc":/ { libc = value($0) }
      END { flush() }
    ' "$1" | sort | uniq -d | head -n 1
  }
  duplicate_asset() {
    awk '
      function value(line) {
        sub(/^[^:]*: */, "", line)
        sub(/,?$/, "", line)
        gsub(/"/, "", line)
        return line
      }
      /^      "asset":/ {
        asset = value($0)
        if (seen[asset]++ == 1) print asset
      }
    ' "$1"
  }
  verify_release() {
    manifest_sha=$(sha256_file "$tmp/release-manifest.json")
    manifest_schema=$(json_value "$tmp/release-manifest.json" root schemaVersion)
    [ "$manifest_schema" = 1 ] ||
      fail "unsupported release manifest schemaVersion"
    manifest_project=$(json_value "$tmp/release-manifest.json" release project)
    [ "$manifest_project" = torcho-spec ] ||
      fail "release manifest project is not torcho-spec"
    manifest_product=$(json_value "$tmp/release-manifest.json" release productName)
    [ "$manifest_product" = "Torcho Spec" ] ||
      fail "release manifest productName is not Torcho Spec"
    manifest_command=$(json_value "$tmp/release-manifest.json" release command)
    [ "$manifest_command" = tspec ] ||
      fail "release manifest command is not tspec"
    manifest_version=$(json_value "$tmp/release-manifest.json" release version)
    [ "$manifest_version" = "${tag#v}" ] ||
      fail "release manifest version does not match ${tag#v}"
    manifest_node=$(json_value "$tmp/release-manifest.json" release nodeRequirement)
    [ -n "$manifest_node" ] ||
      fail "release manifest nodeRequirement is missing"
    manifest_entry=$(json_value "$tmp/release-manifest.json" graph entry)
    [ "$manifest_entry" = graph/org-task-graph.mjs ] ||
      fail "release manifest graph entry is not graph/org-task-graph.mjs"
    manifest_interface=$(json_value "$tmp/release-manifest.json" graph interfaceEntry)
    [ "$manifest_interface" = graph/interface.json ] ||
      fail "release manifest graph interfaceEntry is not graph/interface.json"
    manifest_install_entry=$(json_value "$tmp/release-manifest.json" graph installEntry)
    [ "$manifest_install_entry" = graph/org-task-graph.mjs ] ||
      fail "release manifest graph installEntry is not graph/org-task-graph.mjs"
    manifest_install_schemas=$(json_value "$tmp/release-manifest.json" graph installSchemas)
    [ "$manifest_install_schemas" = schemas ] ||
      fail "release manifest graph installSchemas is not schemas"
    manifest_install_license=$(json_value "$tmp/release-manifest.json" graph installLicense)
    [ "$manifest_install_license" = LICENSE ] ||
      fail "release manifest graph installLicense is not LICENSE"
    manifest_interface_version=$(json_value "$tmp/release-manifest.json" graph interfaceVersion)
    [ -n "$manifest_interface_version" ] ||
      fail "release manifest graph interfaceVersion is missing"
    manifest_format_version=$(json_value "$tmp/release-manifest.json" graph formatVersion)
    case "$manifest_format_version" in
      "" | *[!0-9]*) fail "release manifest graph formatVersion is missing or invalid" ;;
    esac

    summary_schema=$(json_value "$tmp/release-summary.json" root schemaVersion)
    [ "$summary_schema" = 1 ] ||
      fail "unsupported release summary schemaVersion"
    summary_project=$(json_value "$tmp/release-summary.json" release project)
    [ "$summary_project" = torcho-spec ] ||
      fail "release summary project is not torcho-spec"
    summary_version=$(json_value "$tmp/release-summary.json" release version)
    [ "$summary_version" = "${tag#v}" ] ||
      fail "release summary version does not match ${tag#v}"
    summary_sha=$(json_value "$tmp/release-summary.json" release manifestSha256)
    [ "$summary_sha" = "$manifest_sha" ] ||
      fail "release manifest digest mismatch for ${tag#v}"

    duplicate=$(duplicate_target "$tmp/release-manifest.json")
    [ -z "$duplicate" ] ||
      fail "release manifest has duplicate target records: $duplicate"
    duplicate=$(duplicate_asset "$tmp/release-summary.json")
    [ -z "$duplicate" ] ||
      fail "release summary has duplicate target records: $duplicate"
    manifest_target_count=$(target_count "$tmp/release-manifest.json" "$asset_name")
    [ "$manifest_target_count" -eq 1 ] ||
      fail "release manifest has $manifest_target_count records for $asset_name; expected exactly one"
    summary_target_count=$(target_count "$tmp/release-summary.json" "$asset_name")
    [ "$summary_target_count" -eq 1 ] ||
      fail "release summary has $summary_target_count records for $asset_name; expected exactly one"

    manifest_platform=$(target_value "$tmp/release-manifest.json" "$asset_name" platform)
    manifest_architecture=$(target_value "$tmp/release-manifest.json" "$asset_name" architecture)
    manifest_libc=$(target_value "$tmp/release-manifest.json" "$asset_name" libc)
    [ "$manifest_libc" = "" ] || [ "$manifest_libc" = glibc ] || [ "$manifest_libc" = musl ] ||
      fail "release target $asset_name libc is $manifest_libc"
    case "$asset_name" in
      "$manifest_platform-$manifest_architecture"|"$manifest_platform-$manifest_architecture-$manifest_libc") ;;
      *) fail "release target $asset_name does not match its platform, architecture, and libc" ;;
    esac
    [ "$manifest_platform" = "$os" ] ||
      fail "release target $asset_name platform is $manifest_platform, expected $os"
    [ "$manifest_architecture" = "$arch" ] ||
      fail "release target $asset_name architecture is $manifest_architecture, expected $arch"
    [ "$manifest_libc" = "$expected_libc" ] ||
      fail "release target $asset_name libc is $manifest_libc, expected $expected_libc"
    manifest_archive=$(target_value "$tmp/release-manifest.json" "$asset_name" archive)
    manifest_cli=$(target_value "$tmp/release-manifest.json" "$asset_name" cliEntry)
    manifest_digest=$(target_value "$tmp/release-manifest.json" "$asset_name" packageSha256)
    [ "$manifest_archive" = "$file" ] ||
      fail "release target $asset_name archive is $manifest_archive, expected $file"
    [ "$manifest_cli" = tspec ] ||
      fail "release target $asset_name cliEntry is $manifest_cli, expected tspec"
    [ "$manifest_digest" = "$expected" ] ||
      fail "release manifest digest for $file does not match SHA256SUMS"
    manifest_target_release=$(target_value "$tmp/release-manifest.json" "$asset_name" releaseVersion)
    [ "$manifest_target_release" = "$manifest_version" ] ||
      fail "release target $asset_name releaseVersion is $manifest_target_release, expected $manifest_version"
    manifest_target_installed=$(target_value "$tmp/release-manifest.json" "$asset_name" installedModule)
    [ "$manifest_target_installed" = "$manifest_install_entry" ] ||
      fail "release target $asset_name installedModule is $manifest_target_installed, expected $manifest_install_entry"
    manifest_target_installed_schemas=$(target_value "$tmp/release-manifest.json" "$asset_name" installedSchemas)
    [ "$manifest_target_installed_schemas" = "$manifest_install_schemas" ] ||
      fail "release target $asset_name installedSchemas is $manifest_target_installed_schemas, expected $manifest_install_schemas"
    manifest_target_installed_license=$(target_value "$tmp/release-manifest.json" "$asset_name" installedLicense)
    [ "$manifest_target_installed_license" = "$manifest_install_license" ] ||
      fail "release target $asset_name installedLicense is $manifest_target_installed_license, expected $manifest_install_license"
    manifest_target_node=$(target_value "$tmp/release-manifest.json" "$asset_name" nodeRequirement)
    [ "$manifest_target_node" = "$manifest_node" ] ||
      fail "release target $asset_name nodeRequirement is $manifest_target_node, expected $manifest_node"
    manifest_target_graph=$(target_value "$tmp/release-manifest.json" "$asset_name" graphModule)
    [ "$manifest_target_graph" = "$manifest_entry" ] ||
      fail "release target $asset_name graphModule is $manifest_target_graph, expected $manifest_entry"
    manifest_target_graph_interface=$(target_value "$tmp/release-manifest.json" "$asset_name" graphInterface)
    [ "$manifest_target_graph_interface" = "$manifest_interface" ] ||
      fail "release target $asset_name graphInterface is $manifest_target_graph_interface, expected $manifest_interface"
    manifest_target_interface=$(target_value "$tmp/release-manifest.json" "$asset_name" interfaceVersion)
    [ "$manifest_target_interface" = "$manifest_interface_version" ] ||
      fail "release target $asset_name interfaceVersion is $manifest_target_interface, expected $manifest_interface_version"
    manifest_target_format=$(target_value "$tmp/release-manifest.json" "$asset_name" formatVersion)
    [ "$manifest_target_format" = "$manifest_format_version" ] ||
      fail "release target $asset_name formatVersion is $manifest_target_format, expected $manifest_format_version"
    summary_archive=$(target_value "$tmp/release-summary.json" "$asset_name" archive)
    [ "$summary_archive" = "$file" ] ||
      fail "release summary archive for $asset_name is $summary_archive, expected $file"
    summary_digest=$(target_value "$tmp/release-summary.json" "$asset_name" packageSha256)
    [ "$summary_digest" = "$expected" ] ||
      fail "release summary digest for $file does not match SHA256SUMS"
  }
  verify_archive() {
    tar -tzf "$1" > "$tmp/archive.names" || fail "could not list $1"
    awk '
      function reject(message) {
        print "tspec install: " message
        exit 1
      }
      {
        if ($0 ~ /^\// || $0 ~ /\\/ || $0 ~ /\.\.\//) reject("archive member escapes the release root: " $0)
        if ($0 == "tspec" || $0 == "LICENSE" || $0 == "graph/" || $0 == "schemas/" ||
            $0 ~ /^graph\/.+$/ || $0 ~ /^schemas\/.+$/) next
        reject("archive member is not part of the release package: " $0)
      }
    ' "$tmp/archive.names"
    tar -tvzf "$1" | awk '
      substr($0, 1, 1) == "l" || substr($0, 1, 1) == "h" {
        print "tspec install: archive contains a link, which is not allowed"
        exit 1
      }
    '
    for required in tspec LICENSE graph/org-task-graph.mjs graph/interface.json; do
      grep -Fxq "$required" "$tmp/archive.names" ||
        fail "archive is missing required file $required"
    done
    grep -Eq '^(graph|schemas)/' "$tmp/archive.names" ||
      fail "archive is missing graph or schema resources"
    tar -xOzf "$1" graph/interface.json > "$tmp/graph-interface.json" ||
      fail "archive is missing graph/interface.json"
    graph_interface_schema=$(json_value "$tmp/graph-interface.json" root schemaVersion)
    [ "$graph_interface_schema" = 1 ] ||
      fail "release graph interface has unsupported schemaVersion $graph_interface_schema"
    graph_interface_entry=$(json_value "$tmp/graph-interface.json" root entry)
    [ "$graph_interface_entry" = graph/org-task-graph.mjs ] ||
      fail "release graph interface entry is $graph_interface_entry, expected graph/org-task-graph.mjs"
    graph_interface_version=$(json_value "$tmp/graph-interface.json" root interfaceVersion)
    [ "$graph_interface_version" = "$manifest_interface_version" ] ||
      fail "release graph interface interfaceVersion is $graph_interface_version, expected $manifest_interface_version"
    graph_interface_format=$(json_value "$tmp/graph-interface.json" root formatVersion)
    [ "$graph_interface_format" = "$manifest_format_version" ] ||
      fail "release graph interface formatVersion is $graph_interface_format, expected $manifest_format_version"
    graph_interface_release=$(json_value "$tmp/graph-interface.json" root releaseVersion)
    [ "$graph_interface_release" = "$manifest_version" ] ||
      fail "release graph interface releaseVersion is $graph_interface_release, expected $manifest_version"
    graph_interface_node=$(json_value "$tmp/graph-interface.json" root nodeRequirement)
    [ "$graph_interface_node" = "$manifest_node" ] ||
      fail "release graph interface nodeRequirement is $graph_interface_node, expected $manifest_node"
    graph_interface_install_entry=$(json_value "$tmp/graph-interface.json" root installEntry)
    [ "$graph_interface_install_entry" = graph/org-task-graph.mjs ] ||
      fail "release graph interface installEntry is $graph_interface_install_entry, expected graph/org-task-graph.mjs"
    graph_interface_install_schemas=$(json_value "$tmp/graph-interface.json" root installSchemas)
    [ "$graph_interface_install_schemas" = schemas ] ||
      fail "release graph interface installSchemas is $graph_interface_install_schemas, expected schemas"
    graph_interface_install_license=$(json_value "$tmp/graph-interface.json" root installLicense)
    [ "$graph_interface_install_license" = LICENSE ] ||
      fail "release graph interface installLicense is $graph_interface_install_license, expected LICENSE"
  }
  verify_installed_module() {
    root=$1
    cli=$2
    interface_file="$root/graph/interface.json"
    exact_file() {
      [ -n "$(find "$1" -mindepth 1 -maxdepth 1 -type f -name "$2" -print -quit)" ] ||
        fail "installer: missing exact file $1/$2"
    }
    exact_dir() {
      [ -n "$(find "$1" -mindepth 1 -maxdepth 1 -type d -name "$2" -print -quit)" ] ||
        fail "installer: missing exact directory $1/$2"
    }
    exact_dir "$root" graph
    exact_file "$root" "$cli"
    exact_file "$root/graph" org-task-graph.mjs
    exact_file "$root/graph" interface.json
    exact_file "$root" LICENSE
    exact_dir "$root" schemas
    exact_file "$root" RELEASE-MANIFEST.json
    manifest_graph_entry=$(json_value "$root/RELEASE-MANIFEST.json" graph entry)
    [ "$manifest_graph_entry" = graph/org-task-graph.mjs ] ||
      fail "installer: installed manifest graph entry is $manifest_graph_entry"
    manifest_graph_install=$(json_value "$root/RELEASE-MANIFEST.json" graph installEntry)
    [ "$manifest_graph_install" = graph/org-task-graph.mjs ] ||
      fail "installer: installed manifest graph installEntry is $manifest_graph_install"
    manifest_graph_schemas=$(json_value "$root/RELEASE-MANIFEST.json" graph installSchemas)
    [ "$manifest_graph_schemas" = schemas ] ||
      fail "installer: installed manifest graph installSchemas is $manifest_graph_schemas"
    manifest_graph_license=$(json_value "$root/RELEASE-MANIFEST.json" graph installLicense)
    [ "$manifest_graph_license" = LICENSE ] ||
      fail "installer: installed manifest graph installLicense is $manifest_graph_license"
    [ -n "$(find "$root/schemas" -type f -name schema.yaml -print -quit)" ] ||
      fail "installer: schemas has no schema.yaml"
    [ -z "$(find "$root/graph" "$root/schemas" -type l -print -quit)" ] ||
      fail "installer: graph or schemas contains a symbolic link"
    interface_entry=$(json_value "$interface_file" root entry)
    [ "$interface_entry" = graph/org-task-graph.mjs ] ||
      fail "installer: graph interface entry is $interface_entry, expected graph/org-task-graph.mjs"
    interface_install_entry=$(json_value "$interface_file" root installEntry)
    [ "$interface_install_entry" = graph/org-task-graph.mjs ] ||
      fail "installer: graph interface installEntry is $interface_install_entry, expected graph/org-task-graph.mjs"
    interface_install_schemas=$(json_value "$interface_file" root installSchemas)
    [ "$interface_install_schemas" = schemas ] ||
      fail "installer: graph interface installSchemas is $interface_install_schemas, expected schemas"
    interface_install_license=$(json_value "$interface_file" root installLicense)
    [ "$interface_install_license" = LICENSE ] ||
      fail "installer: graph interface installLicense is $interface_install_license, expected LICENSE"
    interface_release=$(json_value "$interface_file" root releaseVersion)
    [ "$interface_release" = "${tag#v}" ] ||
      fail "installer: graph interface releaseVersion is $interface_release, expected ${tag#v}"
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
  [ -s "$tmp/SHA256SUMS" ] ||
    fail "release ${tag#v} is missing from $releases or has no standalone files"

  download "$base/release-manifest.json" "$tmp/release-manifest.json" ||
    fail "release-manifest.json is missing for ${tag#v}"
  download "$base/release-summary.json" "$tmp/release-summary.json" ||
    fail "release-summary.json is missing for ${tag#v}"

  file="$asset.tar.gz"
  expected=$(awk -v f="$file" '$2 == f { print $1 }' "$tmp/SHA256SUMS")
  [ -n "$expected" ] || fail "$asset is not listed in SHA256SUMS for ${tag#v}"
  asset_name=${asset#tspec-}
  verify_release

  echo "Downloading $file (${tag#v})..."
  download "$base/$file" "$tmp/$file" || fail "could not download $base/$file; release ${tag#v} has no $file"
  actual=$(sha256_file "$tmp/$file")
  [ "$actual" = "$expected" ] || fail "checksum mismatch for $file; refusing to install"
  verify_archive "$tmp/$file"

  mkdir "$tmp/unpacked"
  tar -xzf "$tmp/$file" -C "$tmp/unpacked" || fail "could not unpack $file"
  for required in tspec graph/org-task-graph.mjs graph/interface.json LICENSE; do
    [ -f "$tmp/unpacked/$required" ] || fail "unpacked package is missing $required"
  done
  [ -d "$tmp/unpacked/schemas" ] || fail "unpacked package is missing schemas"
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
  move_to_dir() {
    source=$1
    target=$2
    mkdir -p "$(dirname "$target")" || fail "cannot create $(dirname "$target")"
    cp "$source" "$target" || fail "cannot install $target"
  }
  release_host="$tmp/release"
  mkdir -p "$release_host/graph" || fail "cannot stage the release layout"
  cp "$tmp/$asset" "$release_host/$name" || fail "cannot stage $name"
  cp "$tmp/unpacked/graph/org-task-graph.mjs" "$release_host/graph/org-task-graph.mjs" ||
    fail "cannot stage graph/org-task-graph.mjs"
  cp "$tmp/unpacked/graph/interface.json" "$release_host/graph/interface.json" ||
    fail "cannot stage graph/interface.json"
  cp "$tmp/unpacked/LICENSE" "$release_host/LICENSE" || fail "cannot stage LICENSE"
  mkdir "$release_host/schemas" || fail "cannot stage schemas"
  cp -R "$tmp/unpacked/schemas/." "$release_host/schemas/" || fail "cannot stage schemas"
  cp "$tmp/release-manifest.json" "$release_host/RELEASE-MANIFEST.json" ||
    fail "cannot stage RELEASE-MANIFEST.json"
  verify_installed_module "$release_host" "$name" "$tmp/release-manifest.json" "$asset_name"
  for destination in "$dir/$name" "$dir/graph" "$dir/schemas" "$dir/LICENSE" "$dir/RELEASE-MANIFEST.json"; do
    [ ! -L "$destination" ] || fail "installer: refusing managed destination link $destination"
  done
  move_to_dir "$release_host/$name" "$dir/$name"
  move_to_dir "$release_host/graph/org-task-graph.mjs" "$dir/graph/org-task-graph.mjs"
  move_to_dir "$release_host/graph/interface.json" "$dir/graph/interface.json"
  move_to_dir "$release_host/LICENSE" "$dir/LICENSE"
  move_to_dir "$release_host/RELEASE-MANIFEST.json" "$dir/RELEASE-MANIFEST.json"
  rm -rf "$dir/schemas" || fail "cannot replace schemas in $dir"
  mkdir "$dir/schemas" || fail "cannot install schemas to $dir"
  cp -R "$release_host/schemas/." "$dir/schemas/" || fail "cannot install schemas to $dir"
  verify_installed_module "$dir" "$name" "$tmp/release-manifest.json" "$asset_name"
  echo "Installed tspec $installed to $dir/$name; graph module at $dir/graph/org-task-graph.mjs"

  case ":$PATH:" in
    *":$dir:"*) ;;
    *) echo "Add $dir to your PATH to run it, e.g.: export PATH=\"$dir:\$PATH\"" ;;
  esac
}

main "$@"
