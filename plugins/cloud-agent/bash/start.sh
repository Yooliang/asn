#!/usr/bin/env bash
set -u
APP="$(cd "$(dirname "$0")" && pwd)"
load_env() {
  local line key value given=" " at=0
  for key in $(compgen -e); do [ -z "${!key:-}" ] || given+="${key/#IRORI_/ASN_} "; done
  while IFS= read -r line || [ -n "$line" ]; do
    at=$((at + 1))
    [[ $line =~ ^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[2]}"
    [[ $given != *" ${key/#IRORI_/ASN_} "* ]] || continue
    if ! value="$(eval "export $key=${BASH_REMATCH[3]}" >/dev/null 2>&1 && printf '%s.' "${!key}")"; then
      echo "[asn] $APP/relay.env 第 $at 行看不懂，先跳過：$key" >&2
      continue
    fi
    export "$key=${value%.}"
  done < "$APP/relay.env"
}
if [ -r "$APP/relay.env" ]; then load_env; fi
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

living() {
  local pid; pid="$(cat "$1" 2>/dev/null)" || return 1
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && printf '%s' "$pid"
}
home_of() {
  local entry now="" old="" base=""
  while IFS= read -r -d '' entry; do
    case "$entry" in ASN_CLOUD_HOME=*) now="${entry#*=}" ;; IRORI_CLOUD_HOME=*) old="${entry#*=}" ;; HOME=*) base="${entry#*=}" ;; esac
  done < "/proc/$1/environ"
  now="${now:-${old:-${base:-.}/asn-relay}}"
  [[ $now == /* ]] || now="/proc/$1/cwd/$now"
  printf '%s' "$now"
}
receiving() {
  local pid arg; pid="$(living "$HOME_DIR/recv.pid")" || return 1
  [ -r "/proc/$pid/environ" ] || return 0
  while IFS= read -r -d '' arg; do
    if [ "${arg##*/}" = recv.mjs ] && [ "$(home_of "$pid")" -ef "$HOME_DIR" ]; then return 0; fi
  done < "/proc/$pid/cmdline"
  return 1
}
looping() {
  local pid arg; pid="$(living "$HOME_DIR/start.pid")" || return 1
  [ -r "/proc/$pid/cmdline" ] || return 0
  while IFS= read -r -d '' arg; do
    [[ $arg == /* ]] || arg="/proc/$pid/cwd/$arg"
    [ "$arg" -ef "$APP/start.sh" ] && return 0
  done < "/proc/$pid/cmdline"
  return 1
}
halted() { [ -e "$HOME_DIR/recv.halt" ] && echo "[asn] 金鑰失效而停止（$HOME_DIR/recv.halt）；請通知人，處理後刪掉這個檔再啟動" >&2; }

ensure() {
  if halted; then return 1; fi
  node_ok || { echo "[asn] 安裝 Node 22…"; install_node || { echo "[asn] Node 安裝失敗" >&2; return 1; }; }
  if receiving; then return 0; fi
  nohup setsid node "$APP/recv.mjs" >> "$HOME_DIR/recv.out" 2>&1 &
  local pid=$! tries
  for tries in {1..75}; do
    if receiving || ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.2
  done
  sleep 1
  if receiving; then echo "[asn] recv 已啟動（記錄：$HOME_DIR/recv.log）"; return 0; fi
  if halted; then return 1; fi
  echo "[asn] recv 沒有啟動成功，$HOME_DIR/recv.out 最後幾行：" >&2
  tail -n 5 "$HOME_DIR/recv.out" >&2
  return 1
}

if [ "${1:-}" = "--loop" ]; then
  if looping; then exit 0; fi
  echo $$ > "$HOME_DIR/start.pid"
  while true; do ensure || true; sleep 60; done
else
  ensure
fi
