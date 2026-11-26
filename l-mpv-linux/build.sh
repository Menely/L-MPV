#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(dirname "$here")"
version="$(node -p "require('$root/package.json').version")"
name="L-MPV-v${version}-linux-x86_64"
out="$here/dist/$name"

cd "$root"
npm ci --no-audit --no-fund
# beforeBuildCommand (npm run build) собирает фронтенд; бандлы deb/AppImage не нужны.
npx tauri build --no-bundle

rm -rf "$out" "$here/dist/$name.tar.gz" "$here/dist/$name.tar.gz.sha256"
mkdir -p "$out"
install -m755 "$root/src-tauri/target/release/l-mpv" "$out/l-mpv"
install -m755 "$here/install.sh" "$here/uninstall.sh" "$out/"
install -m644 "$here/README.md" "$out/"

tar -C "$here/dist" -czf "$here/dist/$name.tar.gz" "$name"
(cd "$here/dist" && sha256sum "$name.tar.gz" > "$name.tar.gz.sha256")
echo "Готово: $here/dist/$name.tar.gz"
