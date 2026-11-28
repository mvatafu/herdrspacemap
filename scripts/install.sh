#!/usr/bin/env bash
# Embeds the collector, then links mod/ into Herdr's mods folder (copies if Herdr can't load through a link).
set -euo pipefail
cd "$(dirname "$0")/.."
HOME_DIR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
DEST="$HOME_DIR/mods/agent-map"
node scripts/embed.mjs
mkdir -p "$HOME_DIR/mods"
if [ -d "$DEST" ] && [ ! -L "$DEST" ]; then rm -rf "$DEST"; fi
ln -sfn "$PWD/mod" "$DEST"
if herdr-app check "$DEST" >/dev/null 2>&1; then
  echo "installed: symlink $DEST -> $PWD/mod"
else
  rm -f "$DEST"
  mkdir -p "$DEST"
  rsync -a --delete "$PWD/mod/" "$DEST/"
  echo "installed: COPY at $DEST (check failed through the symlink; re-run after edits)"
fi
