#!/bin/bash
# Install the adjacent dist/ directory into LearnHarness without Node.js.
set +x
set -euo pipefail
umask 077

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
# shellcheck source=macos-common.sh
. "$SCRIPT_DIR/macos-common.sh"
pc_resolve_data_root "$@"
# Validate the complete package before creating or changing LearnHarness data.
pc_validate_manifest "$SCRIPT_DIR/dist"
pc_prepare_data_root
pc_backup_existing

if [ ! -e "$PC_PLUGIN_DIR" ]; then
  mkdir "$PC_PLUGIN_DIR"
fi
PC_STAGE=$(mktemp -d "$PC_PLUGIN_DIR/.install.XXXXXX")
PC_MOVED_OLD=0
PC_INSTALLED=0
PC_KEEP_STAGE=0

pc_finish() {
  PC_STATUS=$?
  trap - EXIT
  if [ "$PC_STATUS" -ne 0 ] && [ "$PC_MOVED_OLD" -eq 1 ] && [ "$PC_INSTALLED" -eq 0 ]; then
    if [ -d "$PC_STAGE/previous" ]; then
      if [ ! -e "$PC_PLUGIN_DIR/dist" ]; then
        mv "$PC_STAGE/previous" "$PC_PLUGIN_DIR/dist" || PC_KEEP_STAGE=1
      else
        PC_KEEP_STAGE=1
      fi
    fi
  fi
  if [ -d "$PC_STAGE" ] && [ "$PC_KEEP_STAGE" -eq 0 ]; then
    rm -rf "$PC_STAGE"
  fi
  if [ "$PC_STATUS" -ne 0 ]; then
    if [ "$PC_KEEP_STAGE" -eq 1 ]; then
      printf 'Palimpsest Course: installation and rollback failed. Previous code remains at %s; the full backup was also retained.\n' "$PC_STAGE/previous" >&2
    else
      printf 'Palimpsest Course: installation failed; the previous installation was restored when one existed. Backups were retained.\n' >&2
    fi
  fi
  exit "$PC_STATUS"
}
trap pc_finish EXIT
trap 'exit 1' HUP INT TERM

cp -R "$SCRIPT_DIR/dist" "$PC_STAGE/dist"
pc_validate_manifest "$PC_STAGE/dist"
if [ -e "$PC_PLUGIN_DIR/dist" ] || [ -L "$PC_PLUGIN_DIR/dist" ]; then
  [ -d "$PC_PLUGIN_DIR/dist" ] && [ ! -L "$PC_PLUGIN_DIR/dist" ] || pc_fail 'Refusing an installed dist that is not a real directory.'
  mv "$PC_PLUGIN_DIR/dist" "$PC_STAGE/previous"
  PC_MOVED_OLD=1
fi
mv "$PC_STAGE/dist" "$PC_PLUGIN_DIR/dist"
PC_INSTALLED=1
PC_MOVED_OLD=0
rm -rf "$PC_STAGE"
trap - EXIT HUP INT TERM

printf 'Installed Palimpsest Course %s in %s\n' "$PC_MANIFEST_VERSION" "$PC_PLUGIN_DIR"
if [ -n "$PC_BACKUP_DIR" ]; then
  printf 'Previous plugin and state backed up at: %s\n' "$PC_BACKUP_DIR"
fi
printf 'Existing course data was left in place. No provider credentials were read or printed.\n'
printf 'In LearnHarness Settings > Community plugins, Refresh and enable Palimpsest Course if needed.\n'
printf 'Fully quit and restart LearnHarness now; Refresh alone does not reload plugin code.\n'
