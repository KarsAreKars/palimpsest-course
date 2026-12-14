#!/bin/bash
# Remove Palimpsest Course code while retaining course data and a full backup.
set +x
set -euo pipefail
umask 077

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
# shellcheck source=macos-common.sh
. "$SCRIPT_DIR/macos-common.sh"
pc_resolve_data_root "$@"

if [ ! -e "$PC_PLUGIN_DIR" ] && [ ! -L "$PC_PLUGIN_DIR" ]; then
  printf 'Palimpsest Course is not installed at %s\n' "$PC_PLUGIN_DIR"
  exit 0
fi
pc_require_directory "$PC_DATA_ROOT"
pc_require_directory "$PC_PLUGINS_DIR"
pc_require_directory "$PC_PLUGIN_DIR"
if [ ! -e "$PC_PLUGIN_DIR/dist" ] && [ ! -L "$PC_PLUGIN_DIR/dist" ]; then
  printf 'Palimpsest Course has no installed dist at %s; no files were changed.\n' "$PC_PLUGIN_DIR"
  exit 0
fi

# Refuse to uninstall an unexpected or malformed package. Validation happens
# before backup/removal and does not print the manifest or any course state.
pc_validate_manifest "$PC_PLUGIN_DIR/dist"
pc_backup_existing
[ -d "$PC_PLUGIN_DIR/dist" ] && [ ! -L "$PC_PLUGIN_DIR/dist" ] || pc_fail 'Refusing an installed dist that is not a real directory.'
rm -rf "$PC_PLUGIN_DIR/dist"
rmdir "$PC_PLUGIN_DIR" 2>/dev/null || true

printf 'Uninstalled Palimpsest Course %s\n' "$PC_MANIFEST_VERSION"
printf 'Plugin and state backed up at: %s\n' "$PC_BACKUP_DIR"
if [ -d "$PC_PLUGIN_DIR/data" ]; then
  printf 'Course data remains at: %s\n' "$PC_PLUGIN_DIR/data"
fi
printf 'No provider credentials were read or printed.\n'
printf 'Fully quit and restart LearnHarness now to unload the plugin.\n'
