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
  curl -fsSL --retry 2 -o "$2" "$1" || fail "下載不到 $1，請檢查網路後重跑同一行指令"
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
    '' | *[!0-9.]* | .* | *. | *..*) fail "讀不到下載站目前的版號" ;;
  esac
  fetch "$base/$version/SHA256SUMS" "$tmp/SHA256SUMS"
  [ "$put" != as_user ] || fetch "$site/move-install.sh" "$tmp/move-install.sh"

  changed=no
  ! keep_newer || return 0
  for name in asn-bridge asn-cli; do
    file="${name}_${version}_linux_${arch}"
    say "下載 $file"
    fetch "$base/$version/$file" "$tmp/$name"
    want=$(awk -v n="$file" '$2 == n { print $1 }' "$tmp/SHA256SUMS")
    [ -n "$want" ] || fail "SHA256SUMS 裡沒有 $file"
    got=$(sha256sum "$tmp/$name" | awk '{ print $1 }')
    [ "$got" = "$want" ] || fail "$file 的 sha256 對不上，沒有安裝任何檔案"
    chmod 644 "$tmp/$name"
    old=
    [ ! -f "$dest/$name" ] || old=$(sha256sum "$dest/$name" | awk '{ print $1 }')
    [ "$old" = "$want" ] || changed=yes
  done

  place_binaries
  say "已安裝 asn-bridge 與 asn-cli $version 到 $dest"
}

newer_version() {
  awk -v a="$1" -v b="$2" 'BEGIN {
    n = split(a, x, ".")
    m = split(b, y, ".")
    if (m > n) n = m
    for (i = 1; i <= n; i++) {
      if (x[i] + 0 > y[i] + 0) exit 0
      if (x[i] + 0 < y[i] + 0) exit 1
    }
    exit 1
  }'
}

keep_newer() {
  [ "$put" = as_user ] && [ -f "$dest/asn-bridge" ] && [ -f "$dest/asn-cli" ] || return 1
  said=$(as_user "$dest/asn-bridge" --version </dev/null 2>&1) || said=
  have=$(printf '%s\n' "$said" | sed -n 's/^asn-bridge \([0-9][0-9.]*\)$/\1/p' | sed -n 1p)
  case "$have" in
    '' | .* | *. | *..*)
      say "讀不出 $dest/asn-bridge 現在的版本，照下載站的 $version 換掉。"
      [ -z "$said" ] || printf '%s\n' "$said" >&2
      return 1
      ;;
  esac
  newer_version "$have" "$version" || return 1
  for name in asn-bridge asn-cli; do
    as_user cat "$dest/$name" >"$tmp/$name" || fail "讀不到 $dest/$name，沒有改任何檔案"
  done
  note=
  ! self_updating || note="，服務也不重新啟動"
  say "服務在用的 asn-bridge 是 $have，比下載站的 $version 新（可能已經從手機更新過）：保留原本的，不換成下載站的版本$note。"
  version=$have
}

drop_staged() {
  $put rm -f "$dest/.asn-bridge.new" "$dest/.asn-cli.new" "$dest/.asn-bridge.old" "$dest/.asn-cli.old"
}

restore_previous() {
  for name in asn-bridge asn-cli; do
    if [ -f "$dest/.$name.old" ]; then
      $put mv -f "$dest/.$name.old" "$dest/$name"
    else
      $put rm -f "$dest/$name"
    fi
  done
}

place_binaries() {
  $put mkdir -p "$dest"
  for name in asn-bridge asn-cli; do
    $put install -m 755 "$tmp/$name" "$dest/.$name.new" || {
      drop_staged
      fail "寫不進 $dest，原本的檔案沒有動"
    }
  done
  for name in asn-bridge asn-cli; do
    [ ! -f "$dest/$name" ] || $put cp -p "$dest/$name" "$dest/.$name.old" || {
      drop_staged
      fail "備份不了 $dest/$name，原本的檔案沒有動"
    }
  done
  for name in asn-bridge asn-cli; do
    $put mv -f "$dest/.$name.new" "$dest/$name" || {
      restore_previous
      drop_staged
      fail "換不了 $dest/$name，已換回原本的狀態"
    }
  done
  drop_staged
}

pick_user() {
  if [ "$uid" -ne 0 ]; then
    user=$(id -un)
  else
    user=${ASN_USER:-${SUDO_USER:-}}
    if [ -n "$user" ]; then
      user_id=$(id -u "$user") || fail "沒有這個帳號：$user"
      [ "$user_id" -ne 0 ] || user=
    fi
  fi
}

service_value() {
  systemctl show asn-bridge.service --property=Environment --value | tr ' ' '\n' | sed -n "s/^$1=//p"
}

read_service() {
  service_exists=no
  service_active=no
  service_home=
  service_node=
  [ "$has_systemd" = yes ] || return 0
  systemctl cat asn-bridge.service >/dev/null 2>&1 || return 0
  service_exists=yes
  ! systemctl is-active --quiet asn-bridge.service || service_active=yes
  service_user=$(systemctl show asn-bridge.service --property=User --value)
  service_user=${service_user:-root}
  [ "$service_user" != root ] || fail "現有的服務 asn-bridge.service 用 root 帳號執行，這支安裝程式不接手，沒有改任何東西。$remove_hint"
  [ -n "$user" ] || user=$service_user
  [ "$user" = "$service_user" ] || fail "服務 asn-bridge.service 已經用帳號 $service_user 裝好，這次要用的是 $user：沒有改任何東西，也沒有登入。要沿用請執行 curl -fsSL $script_url | sudo ASN_USER=$service_user sh；要換帳號，$remove_hint"
  service_home=$(service_value ASN_HOME)
  service_node=$(service_value ASN_RELAY_ID)
  [ -z "$service_home" ] || plain_path "$service_home" || fail "現有服務的 ASN_HOME 含空白或特殊字元，不支援：$service_home"
  case "$service_node" in
    *[!A-Za-z0-9_-]*) fail "現有服務的 ASN_RELAY_ID 內容不對" ;;
  esac
}

find_other() {
  other=
  other_bin=
  other_user=
  [ "$has_systemd" = yes ] || return 0
  for unit in asn-inbox.service asn-respond.service; do
    if systemctl is-active --quiet "$unit"; then
      other=$unit
      other_bin=$(systemctl show "$unit" --property=ExecStart --value | sed -n 's/^{ path=\([^ ]*\) ;.*/\1/p' | sed -n 1p)
      other_user=$(systemctl show "$unit" --property=User --value)
      other_user=${other_user:-root}
      return 0
    fi
  done
}

other_moved() {
  [ "$other_user" = "$user" ] || return 1
  moved_home=$(readlink -f "$home") || return 1
  [ "$other_bin" = "$moved_home/.local/lib/asn-bridge/asn-bridge" ]
}

choose_home() {
  [ -n "$user" ] || return 0
  if [ "$uid" -eq 0 ]; then
    command -v runuser >/dev/null 2>&1 || fail "找不到指令 runuser，請改用 $user 登入後重跑"
  fi
  home=$(getent passwd "$user" | cut -d: -f6)
  [ -n "$home" ] || fail "查不到帳號 $user 的家目錄"
  plain_path "$home" || fail "家目錄的路徑含空白或特殊字元，不支援：$home"
}

pick_dest() {
  dest=$system_dir
  put=$sudo_cmd
  [ "$has_systemd" = yes ] && [ -n "$user" ] || return 0
  [ -z "$other" ] || other_moved || return 0
  real_home=$(readlink -f "$home") || fail "查不到家目錄 $home 的實際位置"
  plain_path "$real_home" || fail "家目錄的路徑含空白或特殊字元，不支援：$real_home"
  dest="$real_home/.local/lib/asn-bridge"
  put=as_user
}

need_user() {
  [ -z "$user" ] || return 0
  printf '%s\n' \
    "執行檔已裝好，但還沒登入、也沒有裝服務：服務開出的夥伴權限等於執行它的帳號，不能用 root 跑。" \
    "請建一個一般帳號，再指定它重跑（已經有一般帳號就把 asn 換成那個名字）：" \
    "  useradd -m asn" \
    "  curl -fsSL $script_url | ASN_USER=asn sh" >&2
  exit 1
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
  if [ -n "$service_home" ]; then
    asn_home=$service_home
  else
    find_asn_home
  fi
  if [ -n "$service_node" ]; then
    node=$service_node
    if as_user test -s "$asn_home/$node.key"; then
      say "這台已經登入過（節點 $node），沿用原本的金鑰。"
      return 0
    fi
    if [ "$service_active" = yes ]; then
      say "服務已經在執行（節點 $node），不重新登入。"
      return 0
    fi
    fail "服務設定的節點是 $node，但找不到金鑰 $asn_home/$node.key，沒有重新登入。要重來，$remove_hint"
  fi
  if as_user test -s "$asn_home/node"; then
    read_node
    if as_user test -s "$asn_home/$node.key"; then
      say "這台已經登入過（節點 $node），沿用原本的金鑰。"
      return 0
    fi
    if [ "$service_active" = yes ]; then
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
OOMPolicy=continue
NoNewPrivileges=true
LimitCORE=0

[Install]
WantedBy=multi-user.target
UNIT
}

keep_oom() {
  shown=$(systemctl cat asn-bridge.service) || {
    say "讀不出 asn-bridge.service 的設定（原因見上一行），所以沒有補上「記憶體用完時只停掉那個程序」的設定。"
    return 0
  }
  ! printf '%s\n' "$shown" | grep -Eq '^[[:space:]]*OOMPolicy[[:space:]]*=' || return 0
  drop="$unit_dir/asn-bridge.service.d/40-asn-oom.conf"
  printf '[Service]\nOOMPolicy=continue\n' >"$tmp/40-asn-oom.conf"
  if $sudo_cmd mkdir -p "$unit_dir/asn-bridge.service.d" && $sudo_cmd install -m 644 "$tmp/40-asn-oom.conf" "$drop"; then
    say "已替 asn-bridge.service 補上「記憶體用完時只停掉那個程序，不停整個服務」的設定（$drop），原本的設定沒有動。要改回原本的設定，刪掉這個檔再執行 sudo systemctl daemon-reload。"
  else
    say "寫不進 $drop（原因見上一行），asn-bridge.service 照原本的設定跑：記憶體用完時可能整個服務一起停掉。"
  fi
}

oom_supported() {
  [ -n "$(systemctl show asn-bridge.service --property=OOMPolicy --value 2>/dev/null)" ] && return 0
  say "這台的 systemd 版本太舊，不支援「記憶體用完時只停掉那個程序」的設定：記憶體用完時可能整個 asn-bridge 服務一起停掉。要這項保護，請把系統的 systemd 升到 243 以上。"
  return 1
}

self_updating() {
  [ "$service_exists" = yes ] || return 1
  case "$(systemctl show asn-bridge.service --property=ExecStart --value)" in
    *"path=$dest/asn-bridge ;"*) ;;
    *) return 1 ;;
  esac
  case "$(systemctl show asn-bridge.service --property=ExecStartPre --value)" in
    *"guard.sh prestart $dest "*) ;;
    *) return 1 ;;
  esac
}

tell_other() {
  apart="$other 正在跑，和完整模式不能同時啟用，所以沒有安裝或改動 asn-bridge 服務；要換成完整模式請先停掉它再重跑。"
  if [ "$other_bin" = "$dest/asn-bridge" ] && [ "$dest" != "$system_dir" ]; then
    if [ "$changed" = yes ]; then
      say "$other 在用的是 $dest 裡的那一份，已換成 $version；它重新啟動後才會用新版：sudo systemctl restart $other。$apart"
    else
      say "$other 在用的是 $dest 裡的那一份，已經是 $version，沒有換。$apart"
    fi
    return 0
  fi
  if [ "$other_bin" = "$dest/asn-bridge" ]; then
    say "執行檔已換成 $version，但 $other 正在跑，和完整模式不能同時啟用，所以沒有安裝或改動 asn-bridge 服務。$other 重新啟動後才會用新版；要換成完整模式請先停掉它再重跑。"
    return 0
  fi
  if [ -z "$other_bin" ]; then
    how="讀不出 $other 的啟動指令，請用 systemctl cat $other 確認它跑的是哪一份 asn-bridge。"
  else
    case "$other_bin" in
      */.local/lib/asn-bridge/asn-bridge) how="它是帳號 $other_user 的服務，要換它在用的那一份，請執行 curl -fsSL $script_url | sudo ASN_USER=$other_user sh。" ;;
      *) how="要讓它也能換新，請先執行 curl -fsSL $site/move-install.sh | sudo sh -s -- --unit $other，把它搬到能從手機更新的位置，再重跑這一行。" ;;
    esac
  fi
  say "執行檔已裝到 $dest（$version），但 $other 在用的不是這一份（${other_bin:-讀不出}），所以它沒有換到新版。$how$apart"
}

start_service() {
  if [ -n "$other" ]; then
    tell_other
    return 0
  fi
  find_claude
  if [ "$service_exists" = yes ]; then
    say "服務 asn-bridge.service 已經存在，保留原本的設定。"
    ! oom_supported || keep_oom
  else
    write_unit
    $sudo_cmd install -m 644 "$tmp/asn-bridge.service" "$unit_dir/asn-bridge.service" || fail "寫不進 $unit_dir/asn-bridge.service"
  fi
  $sudo_cmd systemctl daemon-reload
  [ "$service_exists" = yes ] || oom_supported || true
  if self_updating; then
    restart=$changed
    ! systemctl is-active --quiet systemd-oomd || say "這台開著 systemd-oomd：記憶體吃緊時它會把整個服務群組一起停掉（含夥伴），上面的設定擋不住它。要避開需要在這台的系統上另外設定，ASN 不會替你改。"
  else
    restart=no
    $sudo_cmd sh "$tmp/move-install.sh" --from "$tmp" </dev/null || fail "服務沒有改成能從手機更新的設定，原因見上一行"
  fi
  $sudo_cmd systemctl enable --now asn-bridge.service || fail "服務啟用失敗，原因請看 journalctl -u asn-bridge"
  if [ "$service_active" = yes ] && [ "$restart" = yes ]; then
    $sudo_cmd systemctl restart asn-bridge.service || fail "服務重新啟動失敗，原因請看 journalctl -u asn-bridge"
  fi
  sleep 3
  systemctl is-active --quiet asn-bridge.service || fail "服務起不來，原因請看 journalctl -u asn-bridge"
  say "完成：服務 asn-bridge 已啟動，開機會自動執行。狀態：systemctl status asn-bridge"
}

install_for_cloud() {
  [ -n "${HOME:-}" ] || fail "沒有設定家目錄（環境變數 HOME），不知道要裝到哪裡"
  dest=${ASN_BIN_DIR:-$HOME/.local/lib/asn-bridge-cloud}
  plain_path "$dest" || fail "安裝位置要是完整路徑，而且不含空白或特殊字元：$dest"
  mkdir -p "$dest" 2>/dev/null && [ -w "$dest" ] || fail "寫不進 $dest；用 ASN_BIN_DIR 換一個你寫得進去的完整路徑"
  put=
  has_systemd=no
  install_binaries
  can=$("$dest/asn-bridge" --help </dev/null 2>&1) || fail "asn-bridge 在這台跑不起來：$can"
  case "$can" in
    *--no-wait*) ;;
    *) fail "下載站目前的 $version 還不能登成雲端代理，請等下一版再試" ;;
  esac
  say "只放了執行檔：沒有登入、沒有裝服務，也沒有動這台原本的設定。"
  say "位置：$dest"
  say "接著照這份說明設好環境變數，再申請加入：$site/skill/asn-bridge-cloud.md"
}

main() {
  base=https://download.myasn.app
  site=https://www.myasn.app
  script_url=$site/install.sh
  system_dir=/usr/local/bin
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
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  chmod 755 "$tmp"

  case "${ASN_CLOUD:-}" in
    '') ;;
    1) install_for_cloud; return 0 ;;
    *) fail "ASN_CLOUD 只能設成 1（雲端代理用），或不要設" ;;
  esac

  uid=$(id -u)
  sudo_cmd=
  if [ "$uid" -ne 0 ]; then
    command -v sudo >/dev/null 2>&1 || fail "要安裝需要 root 權限：這台沒有 sudo，請改用 root 執行"
    sudo_cmd=sudo
  fi

  has_systemd=no
  if command -v systemctl >/dev/null 2>&1 && systemctl show-environment >/dev/null 2>&1; then
    has_systemd=yes
  fi
  remove_hint="先執行 sudo systemctl disable --now asn-bridge.service，刪掉 $unit_dir/asn-bridge.service，再 sudo systemctl daemon-reload 後重跑。"
  pick_user
  read_service
  find_other
  choose_home
  pick_dest
  install_binaries
  need_user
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
