#!/bin/sh
set -eu

fail() {
  printf '安裝失敗：%s\n' "$1" >&2
  exit 1
}

fetch() {
  curl -fsSL --retry 2 -o "$2" "$1" || fail "下載不到 $1"
}

main() {
  base=https://asn-download.web.app
  dest=/usr/local/bin

  os=$(uname -s)
  [ "$os" = Linux ] || fail "這支安裝程式只支援 Linux，這台是 $os"
  machine=$(uname -m)
  case "$machine" in
    x86_64 | amd64) arch=x86_64 ;;
    aarch64 | arm64) arch=aarch64 ;;
    *) fail "不支援的處理器架構：$machine（只有 x86_64 與 aarch64）" ;;
  esac
  for tool in curl sha256sum awk sed mktemp install; do
    command -v "$tool" >/dev/null 2>&1 || fail "找不到指令 $tool，請先安裝"
  done
  sudo_cmd=
  if [ "$(id -u)" -ne 0 ]; then
    command -v sudo >/dev/null 2>&1 || fail "要寫入 $dest 需要 root：這台沒有 sudo，請改用 root 執行"
    sudo_cmd=sudo
  fi

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT

  fetch "$base/latest.json" "$tmp/latest.json"
  version=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$tmp/latest.json" | sed -n 1p)
  case "$version" in
    '' | *[!0-9.]*) fail "讀不到下載站目前的版號" ;;
  esac
  fetch "$base/$version/SHA256SUMS" "$tmp/SHA256SUMS"

  for name in asn-bridge asn-cli; do
    file="${name}_${version}_linux_${arch}"
    printf '下載 %s\n' "$file"
    fetch "$base/$version/$file" "$tmp/$name"
    want=$(awk -v n="$file" '$2 == n { print $1 }' "$tmp/SHA256SUMS")
    [ -n "$want" ] || fail "SHA256SUMS 裡沒有 $file"
    got=$(sha256sum "$tmp/$name" | awk '{ print $1 }')
    [ "$got" = "$want" ] || fail "$file 的 sha256 對不上，沒有安裝任何檔案"
  done

  $sudo_cmd mkdir -p "$dest"
  for name in asn-bridge asn-cli; do
    $sudo_cmd install -m 755 "$tmp/$name" "$dest/$name" || fail "寫不進 $dest/$name"
  done

  printf '已安裝 asn-bridge 與 asn-cli %s 到 %s\n下一步：asn-bridge login\n' "$version" "$dest"
}

main
