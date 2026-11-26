#!/usr/bin/env bash
# Установка L-MPV для текущего пользователя (без root):
#   ~/.local/opt/l-mpv/      — портативная папка плеера (config, logs, кэш — внутри)
#   ~/.local/bin/l-mpv       — ссылка для запуска из терминала
#   l-mpv.desktop + иконка   — и назначение плеером по умолчанию через xdg-mime.
set -euo pipefail

src="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dest="$HOME/.local/opt/l-mpv"
bin_dir="$HOME/.local/bin"

missing=()
for pkg in mpv ffmpeg libmediainfo webkit2gtk-4.1 gtk3; do
  pacman -Q "$pkg" >/dev/null 2>&1 || missing+=("$pkg")
done
if ((${#missing[@]})); then
  echo "Не установлены обязательные пакеты: ${missing[*]}"
  echo "Установите их: sudo pacman -S --needed ${missing[*]}"
  exit 1
fi
for pkg in yt-dlp deno; do
  pacman -Q "$pkg" >/dev/null 2>&1 || echo "Совет: для YouTube поставьте $pkg (sudo pacman -S $pkg) — иначе плеер скачает его сам при первом открытии ссылки."
done
command -v parec >/dev/null || echo "Совет: для аудио-визуализатора нужен parec (пакет libpulse)."

mkdir -p "$dest" "$bin_dir"
install -m755 "$src/l-mpv" "$dest/l-mpv"
install -m755 "$src/uninstall.sh" "$dest/uninstall.sh"
ln -sf "$dest/l-mpv" "$bin_dir/l-mpv"

"$dest/l-mpv" --register-file-associations
echo "L-MPV установлен в $dest"
