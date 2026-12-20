#!/usr/bin/env bash
set -u
APP="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="${ASN_CLOUD_HOME:-${IRORI_CLOUD_HOME:-$HOME/asn-relay}}"
mkdir -p "$HOME_DIR" && chmod 700 "$HOME_DIR"
export PATH="$HOME_DIR/.node/bin:$PATH"

node_ok() { command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]; }
install_node() {
  local arch base file tmp
  case "$(uname -m)" in x86_64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) echo "不支援的 CPU" >&2; return 1 ;; esac
  base="https://nodejs.org/dist/latest-v22.x"; tmp="$(mktemp -d)"
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SUMS" || return 1
  file="$(grep -o "node-v[0-9.]*-linux-$arch\.tar\.gz" "$tmp/SUMS" | head -n1)"; [ -n "$file" ] || return 1
  curl -fsSL "$base/$file" -o "$tmp/$file" || return 1
  (cd "$tmp" && grep " $file\$" SUMS | sha256sum -c -) || return 1
  rm -rf "$HOME_DIR/.node" && mkdir -p "$HOME_DIR/.node" && tar -xzf "$tmp/$file" -C "$HOME_DIR/.node" --strip-components=1
  rm -rf "$tmp"
}

alive() {
  local pid; pid="$(cat "$1" 2>/dev/null)" || return 1
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && { [ ! -r "/proc/$pid/cmdline" ] || tr '\0' ' ' < "/proc/$pid/cmdline" | grep -q "$2"; }
}

ensure() {
  if [ -e "$HOME_DIR/recv.halt" ]; then echo "[asn] 金鑰失效而停止（$HOME_DIR/recv.halt）；請通知人，處理後刪掉這個檔再啟動" >&2; return 1; fi
  node_ok || { echo "[asn] 安裝 Node 22…"; install_node || { echo "[asn] Node 安裝失敗" >&2; return 1; }; }
  if alive "$HOME_DIR/recv.pid" recv.mjs; then return 0; fi
  nohup setsid node "$APP/recv.mjs" >> "$HOME_DIR/recv.out" 2>&1 &
  echo "[asn] recv 已啟動（記錄：$HOME_DIR/recv.log）"
}

if [ "${1:-}" = "--loop" ]; then
  if alive "$HOME_DIR/start.pid" start.sh; then exit 0; fi
  echo $$ > "$HOME_DIR/start.pid"
  while true; do ensure || true; sleep 60; done
else
  ensure
fi
