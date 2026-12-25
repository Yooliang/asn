#!/usr/bin/env bash
set -euo pipefail
dir="$1"
mods="$dir/usr/lib/gtk-3.0/3.0.0"
bad=0
for im in ibus fcitx5; do
  if ! grep -q "^\"im-$im.so\"" "$mods/immodules.cache" || [ ! -e "$mods/immodules/im-$im.so" ]; then
    echo "::error::AppImage 裡沒有 $im 的輸入法模組，用 $im 的人打不了中文。看 ci/apt-build-packages.txt 有沒有裝到" >&2
    bad=1
  fi
done
exit "$bad"
