#!/usr/bin/env bash
# Удаление L-MPV, установленного install.sh: ассоциации, ярлык, ссылка и папка плеера.
# Настройки и история лежат в папке плеера и удаляются вместе с ней.
set -euo pipefail

dest="$HOME/.local/opt/l-mpv"

if [[ -x "$dest/l-mpv" ]]; then
  "$dest/l-mpv" --unregister-file-associations
fi
rm -f "$HOME/.local/bin/l-mpv"
rm -rf "$dest"
echo "L-MPV удалён"
