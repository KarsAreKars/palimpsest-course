#!/bin/bash
# Shared by the release archive's install.command and uninstall.command.
# Intentionally uses only tools shipped with macOS; Node.js is not required.

pc_fail() {
  printf 'Palimpsest Course: %s\n' "$*" >&2
  exit 1
}

pc_resolve_data_root() {
  if [ "$#" -gt 1 ]; then
    pc_fail 'Usage: pass at most one LearnHarness data directory.'
  fi
  PC_DATA_ROOT=${1:-${LH_DATA_DIR:-"$HOME/Library/Application Support/LearnHarness/data"}}
  [ -n "$PC_DATA_ROOT" ] || pc_fail 'The LearnHarness data directory is empty.'
  case "$PC_DATA_ROOT" in
    /*) ;;
    *) PC_DATA_ROOT="$PWD/$PC_DATA_ROOT" ;;
  esac
  PC_PLUGINS_DIR="$PC_DATA_ROOT/plugins"
  PC_PLUGIN_DIR="$PC_PLUGINS_DIR/palimpsest-course"
  PC_BACKUP_ROOT="$PC_DATA_ROOT/plugin-backups/palimpsest-course"
}

pc_require_directory() {
  # Existing symlinks are rejected rather than followed into another location.
  [ ! -L "$1" ] || pc_fail 'Refusing a symlink in the LearnHarness plugin path.'
  if [ -e "$1" ] && [ ! -d "$1" ]; then
    pc_fail 'Refusing a non-directory in the LearnHarness plugin path.'
  fi
}

pc_prepare_data_root() {
  pc_require_directory "$PC_DATA_ROOT"
  mkdir -p "$PC_DATA_ROOT"
  pc_require_directory "$PC_PLUGINS_DIR"
  mkdir -p "$PC_PLUGINS_DIR"
  pc_require_directory "$PC_PLUGIN_DIR"
}

pc_json_value() {
  plutil -extract "$1" raw -o - "$2" 2>/dev/null
}

pc_validate_manifest() {
  PC_SOURCE_DIST=$1
  [ -d "$PC_SOURCE_DIST" ] && [ ! -L "$PC_SOURCE_DIST" ] || pc_fail 'The package has no real dist directory.'
  command -v plutil >/dev/null 2>&1 || pc_fail 'macOS plutil is required to validate the manifest.'

  # Do not copy links, devices, sockets, or other special files. The output is
  # captured, not displayed: package/state contents are never dumped to a log.
  PC_UNSAFE_ENTRY=$(find "$PC_SOURCE_DIST" \( -type l -o \( ! -type d ! -type f \) \) -print -quit 2>/dev/null)
  [ -z "$PC_UNSAFE_ENTRY" ] || pc_fail 'Refusing symlinks or special files in dist.'

  PC_MANIFEST="$PC_SOURCE_DIST/manifest.json"
  [ -f "$PC_MANIFEST" ] && [ ! -L "$PC_MANIFEST" ] || pc_fail 'dist/manifest.json is missing.'
  # plutil -lint accepts plist syntax only on some macOS releases; -extract
  # parses JSON as well and therefore serves as both syntax and field checks.
  PC_MANIFEST_ID=$(pc_json_value id "$PC_MANIFEST") || pc_fail 'Manifest must be valid JSON with an id.'
  [ "$PC_MANIFEST_ID" = 'palimpsest-course' ] || pc_fail 'Manifest id does not match Palimpsest Course.'
  PC_API_VERSION=$(pc_json_value apiVersion "$PC_MANIFEST") || pc_fail 'Manifest apiVersion is missing.'
  [ "$PC_API_VERSION" = '1' ] || pc_fail 'This package requires plugin apiVersion 1.'

  PC_MANIFEST_VERSION=$(pc_json_value version "$PC_MANIFEST") || pc_fail 'Manifest version is missing.'
  PC_MIN_APP_VERSION=$(pc_json_value minAppVersion "$PC_MANIFEST") || pc_fail 'Manifest minAppVersion is missing.'
  printf '%s\n' "$PC_MANIFEST_VERSION" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || pc_fail 'Manifest version must be numeric x.y.z.'
  printf '%s\n' "$PC_MIN_APP_VERSION" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || pc_fail 'Manifest minAppVersion must be numeric x.y.z.'

  [ "$(pc_json_value main "$PC_MANIFEST")" = 'main.js' ] || pc_fail 'Manifest main must be main.js.'
  [ "$(pc_json_value backend "$PC_MANIFEST")" = 'backend.cjs' ] || pc_fail 'Manifest backend must be backend.cjs.'
  [ "$(pc_json_value styles "$PC_MANIFEST")" = 'styles.css' ] || pc_fail 'Manifest styles must be styles.css.'
  for PC_ENTRY in main.js backend.cjs styles.css; do
    [ -f "$PC_SOURCE_DIST/$PC_ENTRY" ] && [ ! -L "$PC_SOURCE_DIST/$PC_ENTRY" ] || pc_fail "dist/$PC_ENTRY is missing or unsafe."
  done
  [ -d "$PC_SOURCE_DIST/lib" ] && [ ! -L "$PC_SOURCE_DIST/lib" ] || pc_fail 'dist/lib is missing or unsafe.'
}

pc_backup_existing() {
  PC_BACKUP_DIR=''
  if [ ! -e "$PC_PLUGIN_DIR" ] && [ ! -L "$PC_PLUGIN_DIR" ]; then
    return 0
  fi
  pc_require_directory "$PC_PLUGIN_DIR"
  PC_UNSAFE_ENTRY=$(find "$PC_PLUGIN_DIR" \( -type l -o \( ! -type d ! -type f \) \) -print -quit 2>/dev/null)
  [ -z "$PC_UNSAFE_ENTRY" ] || pc_fail 'Refusing to back up a plugin containing symlinks or special files.'

  pc_require_directory "$PC_DATA_ROOT/plugin-backups"
  pc_require_directory "$PC_BACKUP_ROOT"
  mkdir -p "$PC_BACKUP_ROOT"
  PC_BACKUP_STAMP=$(date -u '+%Y%m%dT%H%M%SZ')
  PC_BACKUP_DIR=$(mktemp -d "$PC_BACKUP_ROOT/$PC_BACKUP_STAMP.XXXXXX") || pc_fail 'Could not create a backup directory.'
  cp -R "$PC_PLUGIN_DIR" "$PC_BACKUP_DIR/palimpsest-course" || pc_fail 'Could not back up the existing plugin; nothing was installed or removed.'
}
