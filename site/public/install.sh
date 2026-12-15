#!/bin/sh
set -eu

fail() {
  printf '安裝失敗：%s\n' "$1" >&2
  exit 1
}

say() {
  printf '%s\n' "$1"
}

fetch() {
  curl -fsSL --retry 2 -o "$2" "$1" || fail "下載不到 $1"
}

as_user() {
  if [ "$uid" -eq 0 ]; then
    runuser -u "$user" -- env HOME="$home" "$@"
  else
    "$@"
  fi
}

plain_path() {
  case "$1" in
    /*) ;;
    *) return 1 ;;
  esac
  case "$1" in
    *[!A-Za-z0-9/._~-]*) return 1 ;;
  esac
}

install_binaries() {
  fetch "$base/latest.json" "$tmp/latest.json"
  version=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$tmp/latest.json" | sed -n 1p)
  case "$version" in
    '' | *[!0-9.]*) fail "讀不到下載站目前的版號" ;;
  esac
  fetch "$base/$version/SHA256SUMS" "$tmp/SHA256SUMS"

  for name in asn-bridge asn-cli; do
    file="${name}_${version}_linux_${arch}"
    say "下載 $file"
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
  say "已安裝 asn-bridge 與 asn-cli $version 到 $dest"
}

choose_user() {
  if [ "$uid" -ne 0 ]; then
    user=$(id -un)
  else
    user=${ASN_USER:-${SUDO_USER:-}}
    if [ -n "$user" ]; then
      user_id=$(id -u "$user") || fail "沒有這個帳號：$user"
      [ "$user_id" -ne 0 ] || user=
    fi
  fi
  if [ -z "$user" ]; then
    printf '%s\n' \
      "執行檔已裝好，但還沒登入、也沒有裝服務：服務開出的夥伴權限等於執行它的帳號，不能用 root 跑。" \
      "請建一個一般帳號，再指定它重跑（已經有一般帳號就把 asn 換成那個名字）：" \
      "  useradd -m asn" \
      "  curl -fsSL $script_url | ASN_USER=asn sh" >&2
    exit 1
  fi
  if [ "$uid" -eq 0 ]; then
    command -v runuser >/dev/null 2>&1 || fail "找不到指令 runuser，請改用 $user 登入後重跑"
  fi
  home=$(getent passwd "$user" | cut -d: -f6)
  [ -n "$home" ] || fail "查不到帳號 $user 的家目錄"
  plain_path "$home" || fail "家目錄的路徑含空白或特殊字元，不支援：$home"
}

find_asn_home() {
  asn_home="$home/.asn"
  if ! as_user test -s "$asn_home/node" && as_user test -s "$home/.irori-relay/node"; then
    asn_home="$home/.irori-relay"
  fi
}

read_node() {
  node=$(as_user cat "$asn_home/node" | tr -d '[:space:]')
  case "$node" in
    '' | *[!A-Za-z0-9_-]*) fail "節點代號檔的內容不對：$asn_home/node" ;;
  esac
}

log_in() {
  find_asn_home
  if as_user test -s "$asn_home/node"; then
    read_node
    if as_user test -s "$asn_home/$node.key"; then
      say "這台已經登入過（節點 $node），沿用原本的金鑰。"
      return 0
    fi
    if [ "$has_systemd" = yes ] && systemctl is-active --quiet asn-bridge.service; then
      say "服務已經在執行（節點 $node），不重新登入。"
      return 0
    fi
    fail "有節點代號檔 $asn_home/node，但沒有金鑰 $asn_home/$node.key。要重新登入請先把節點代號檔移走再重跑"
  fi
  say "接著登入：請照下面的說明，在手機或電腦上核准。"
  as_user "$dest/asn-bridge" login --home "$asn_home" </dev/null || fail "登入沒有完成。重跑同一行指令即可"
  read_node
}

find_claude() {
  claude_dir=
  for dir in "$home/.local/bin" /usr/local/bin /usr/bin /bin; do
    [ ! -x "$dir/claude" ] || return 0
  done
  if [ "$uid" -ne 0 ]; then
    found=$(command -v claude 2>/dev/null || true)
    if [ -n "$found" ] && plain_path "$found"; then
      claude_dir=${found%/*}
      return 0
    fi
  fi
  say "這台找不到 claude：收信服務照常執行，但開夥伴之前，請用 $user 安裝並登入 claude。"
}

write_unit() {
  path_line="$home/.local/bin:/usr/local/bin:/usr/bin:/bin"
  [ -z "$claude_dir" ] || path_line="$path_line:$claude_dir"
  cat >"$tmp/asn-bridge.service" <<UNIT
[Unit]
Description=ASN 完整模式（節點 $node）
After=network-online.target
Wants=network-online.target
Conflicts=asn-inbox.service asn-respond.service

[Service]
Type=simple
User=$user
Environment=ASN_HOME=$asn_home
Environment=ASN_RELAY_ID=$node
Environment=HOME=$home
Environment=PATH=$path_line
Environment=LANG=C.UTF-8
ExecStart=$dest/asn-bridge run
Restart=on-failure
RestartSec=15
RestartPreventExitStatus=3 2
TimeoutStopSec=30
KillMode=process
NoNewPrivileges=true
LimitCORE=0

[Install]
WantedBy=multi-user.target
UNIT
}

start_service() {
  for other in asn-inbox.service asn-respond.service; do
    if systemctl is-active --quiet "$other"; then
      say "這台正在跑 $other，和完整模式不能同時啟用，所以沒有動服務。要換過去請先停掉它再重跑。"
      return 0
    fi
  done
  find_claude
  if systemctl cat asn-bridge.service >/dev/null 2>&1; then
    say "服務 asn-bridge.service 已經存在，保留原本的設定。"
  else
    write_unit
    $sudo_cmd install -m 644 "$tmp/asn-bridge.service" "$unit_dir/asn-bridge.service" || fail "寫不進 $unit_dir/asn-bridge.service"
  fi
  $sudo_cmd systemctl daemon-reload
  $sudo_cmd systemctl enable --now asn-bridge.service || fail "服務啟用失敗，原因請看 journalctl -u asn-bridge"
  $sudo_cmd systemctl restart asn-bridge.service || fail "服務重新啟動失敗，原因請看 journalctl -u asn-bridge"
  sleep 3
  systemctl is-active --quiet asn-bridge.service || fail "服務起不來，原因請看 journalctl -u asn-bridge"
  say "完成：服務 asn-bridge 已啟動，開機會自動執行。狀態：systemctl status asn-bridge"
}

main() {
  base=https://asn-download.web.app
  script_url=https://asnmessenger.web.app/install.sh
  dest=/usr/local/bin
  unit_dir=/etc/systemd/system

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
  uid=$(id -u)
  sudo_cmd=
  if [ "$uid" -ne 0 ]; then
    command -v sudo >/dev/null 2>&1 || fail "要寫入 $dest 需要 root：這台沒有 sudo，請改用 root 執行"
    sudo_cmd=sudo
  fi

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT

  install_binaries
  choose_user
  has_systemd=no
  if command -v systemctl >/dev/null 2>&1 && systemctl show-environment >/dev/null 2>&1; then
    has_systemd=yes
  fi
  log_in

  if [ "$has_systemd" = yes ]; then
    start_service
  elif [ "$uid" -ne 0 ]; then
    say "這台沒有 systemd，沒有裝服務。手動啟動：asn-bridge run"
  else
    say "這台沒有 systemd，沒有裝服務。手動啟動：runuser -u $user -- env HOME=$home $dest/asn-bridge run"
  fi
}

main
