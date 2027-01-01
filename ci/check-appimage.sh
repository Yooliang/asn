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
gst="$dir/usr/lib/gstreamer-1.0"
for part in coreelements app playback audioconvert audioresample autodetect pulseaudio wavparse audioparsers mpg123; do
  if [ ! -e "$gst/libgst$part.so" ]; then
    echo "::error::AppImage 裡沒有播聲音要用的 libgst$part.so，提示音會不響。看 tauri.conf.json 的 bundleMediaFramework 和 ci/apt-build-packages.txt" >&2
    bad=1
  fi
done
if [ ! -x "$dir/usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner" ]; then
  echo "::error::AppImage 裡沒有 gst-plugin-scanner，播放元件載不起來" >&2
  bad=1
fi
newest="${2:-}"
[ -n "$newest" ] || exit "$bad"
while IFS= read -r -d '' f; do
  need="$(objdump -T "$f" 2>/dev/null | grep -v ' w ' | grep -oE 'GLIBC_2\.[0-9]+' | cut -d_ -f2 | sort -Vu | tail -1 || true)"
  if [ -n "$need" ] && [ "$(printf '%s\n' "$newest" "$need" | sort -V | tail -1)" != "$newest" ]; then
    echo "::error::${f#"$dir"/} 需要 glibc $need，超過 $newest：Ubuntu 22.04、Debian 12 打不開。打包要在 ubuntu-22.04 上做" >&2
    bad=1
  fi
done < <(find "$dir/usr/bin" "$dir/usr/lib" -type f \( -name '*.so*' -o -perm -u+x \) -print0)
exit "$bad"
