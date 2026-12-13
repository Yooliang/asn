#!/usr/bin/env bash
# CI 安裝 apt 套件：.deb 快取 + 鏡像探測排序 + 最多 3 輪重試（換鏡像）+ 每輪都有 timeout。
#
# 背景：#1796 build 的「安裝系統依賴」常卡在下載（要抓約 95 MB／203 個套件，鏡像慢時 240 秒切掉，exit 124）。
# 11-11 另有 Azure 鏡像整個抓不下的事故，所以保留「換官方站」的退路。
#
# 三道防線：
#  1. 快取：設了 APT_DEB_CACHE（目錄）就先把裡面的 .deb 放進 /var/cache/apt/archives，apt 發現已有就不再下載；
#     安裝成功後把 archives 的 .deb 複製回該目錄，讓 workflow 的 actions/cache 存起來。
#     APT_LISTS_CACHE（目錄）同理存 /var/lib/apt/lists：.deb 與索引都命中時先試「不 update、不下載」直接裝（只在命中快取時發生；
#     快取每週重建，安全更新最多晚一週進來），失敗就退回下面的正常流程。
#  2. 重試：Acquire::Retries=3＋連線 timeout 15 秒；整段失敗最多 3 輪，鏡像為預設、azure.archive.ubuntu.com、archive.ubuntu.com，第 1 輪前三個鏡像平行探測（curl dists/<suite>/InRelease，連線與總時限各 5 秒）依回應時間排序、最快先用，全部探測失敗才用原順序。
#     被 timeout 切掉的那輪已下載完的 .deb 會留在 archives，下一輪接著用，不重抓。
#  3. 逾時：每輪 update 90 秒、install 150／300／300 秒，3 輪最多約 15 分鐘；workflow step 的 timeout-minutes 給 20 當總上限。
#     正常（快取命中或鏡像正常）整步在 1～2 分鐘內完成。
#
# 用法：apt-install.sh [apt-get install 的選項與套件…]（-y 已經帶了）
set -uo pipefail

ARCHIVES=/var/cache/apt/archives
SOURCES_DIR=${APT_SOURCES_DIR:-/etc/apt/sources.list.d}
SOURCES_LIST=${APT_SOURCES_LIST:-/etc/apt/sources.list}
UPDATE_TIMEOUT=90
# 每輪 install 的上限與候選鏡像（空字串＝runner 預設，探測前解析成實際網址）；第 1 輪上限較短，慢鏡像盡快放棄，後兩輪較長；每輪已下載完的 .deb 都留著，下一輪接著用。
INSTALL_TIMEOUTS=(150 300 300)
MIRRORS=("" "http://azure.archive.ubuntu.com/ubuntu/" "http://archive.ubuntu.com/ubuntu/")
ROUNDS=3

APT=(sudo apt-get
  -o Acquire::Retries=3
  -o Acquire::http::Timeout=15
  -o Acquire::https::Timeout=15
  -o Dpkg::Lock::Timeout=60
  -o APT::Keep-Downloaded-Packages=true)

start=$(date +%s)
log() { echo "[apt-install +$(( $(date +%s) - start ))s] $*"; }

disable_third_party_sources() {
  local f host
  for f in "$SOURCES_DIR"/*.list "$SOURCES_DIR"/*.sources; do
    [ -f "$f" ] || continue
    case "$(basename "$f")" in ubuntu.*) continue ;; esac
    while read -r host; do
      [ -n "$host" ] || continue
      case "$host" in
        ubuntu.com|*.ubuntu.com) ;;
        *) sudo mv "$f" "$f.disabled" && log "已停用第三方 apt 來源 $(basename "$f")"; break ;;
      esac
    done <<EOF
$(grep -Eoh 'https?://[^/[:space:]]+' "$f" | sed -E 's#https?://([^@]*@)?##; s#:[0-9]+$##' | sort -u)
EOF
  done
  if [ -f "$SOURCES_LIST" ]; then
    sudo sed -i -E '/^[[:space:]]*deb(-src)?[[:space:]]/ { /ubuntu\.com|mirror\+file:/! s/^/# / }' "$SOURCES_LIST" || true
  fi
}

restore_cache() {
  [ -n "${APT_DEB_CACHE:-}" ] && [ -d "$APT_DEB_CACHE" ] || return 0
  local n
  n=$(find "$APT_DEB_CACHE" -maxdepth 1 -name '*.deb' | wc -l)
  [ "$n" -gt 0 ] || { log "快取是空的，全部從鏡像下載"; return 0; }
  sudo cp -n "$APT_DEB_CACHE"/*.deb "$ARCHIVES"/ 2>/dev/null || true
  log "從快取放入 $n 個 .deb"
}

save_cache() {
  [ -n "${APT_DEB_CACHE:-}" ] || return 0
  mkdir -p "$APT_DEB_CACHE"
  touch "$APT_DEB_CACHE/.keep"
  sudo cp -n "$ARCHIVES"/*.deb "$APT_DEB_CACHE"/ 2>/dev/null || true
  sudo chown -R "$(id -u):$(id -g)" "$APT_DEB_CACHE" || true
  log "快取目錄現有 $(find "$APT_DEB_CACHE" -maxdepth 1 -name '*.deb' | wc -l) 個 .deb"
}

attempt() {
  timeout "$UPDATE_TIMEOUT" "${APT[@]}" update && timeout "$1" "${APT[@]}" install -y "${@:2}"
}

use_mirror() {
  local url=$1 f esc= url_esc= s i c
  # 替換字串裡的 \、&、分隔符 # 對 sed 有特殊意義，先跳脫（預設鏡像網址可能含 &）
  for ((i = 0; i < ${#url}; i++)); do
    c=${url:i:1}
    case "$c" in '\' | '&' | '#') url_esc+="\\$c" ;; *) url_esc+="$c" ;; esac
  done
  local -a exprs=(-e "s#mirror\+file:[^[:space:]]+#$url_esc#g" -e "s#https?://[A-Za-z0-9.-]*ubuntu\.com/ubuntu/?#$url_esc#g")
  if [ -n "$DEFAULT_MIRROR" ]; then
    # 完整跳脫正則特殊字元（網址可能含 + 等）；來源檔裡的預設鏡像尾斜線可有可無，且後面要是空白或行尾，避免比對到 /ubuntu-extra 這類更長的路徑
    s=${DEFAULT_MIRROR%/}
    for ((i = 0; i < ${#s}; i++)); do
      c=${s:i:1}
      case "$c" in '.' | '+' | '*' | '?' | '(' | ')' | '[' | ']' | '{' | '}' | '^' | '$' | '|' | '\' | '#') esc+="\\$c" ;; *) esc+="$c" ;; esac
    done
    exprs+=(-e "s#$esc/?([[:space:]]|\$)#$url_esc\\1#g")
  fi
  for f in "$SOURCES_DIR/ubuntu.sources" "$SOURCES_LIST"; do
    [ -f "$f" ] || continue
    sudo sed -i -E "${exprs[@]}" "$f"
  done
}

DEFAULT_MIRROR=
resolve_default_mirror() {
  local uri file
  uri=$(grep -Eoh '^(URIs:[[:space:]]*)?(mirror\+file:[^[:space:]]+|https?://[^[:space:]]+)' "$SOURCES_DIR/ubuntu.sources" 2>/dev/null | head -n 1 | sed -E 's/^URIs:[[:space:]]*//')
  if [ -z "$uri" ] && [ -f "$SOURCES_LIST" ]; then
    uri=$(grep -E '^[[:space:]]*deb(-src)?[[:space:]]' "$SOURCES_LIST" 2>/dev/null | grep -Eoh 'mirror\+file:[^[:space:]]+|https?://[^[:space:]]+' | head -n 1)
  fi
  case "$uri" in
    mirror+file:*)
      file=${uri#mirror+file:}
      uri=$(grep -Ev '^[[:space:]]*(#|$)' "$file" 2>/dev/null | head -n 1 | awk '{print $1}')
      ;;
  esac
  case "$uri" in
    http://*|https://*) ;;
    *) return 1 ;;
  esac
  case "$uri" in */) ;; *) uri="$uri/" ;; esac
  DEFAULT_MIRROR=$uri
}

probe_mirrors() {
  [ "${APT_MIRROR_PROBE:-1}" != 0 ] || return 0
  command -v curl >/dev/null 2>&1 || { log "找不到 curl，鏡像用原順序"; return 0; }
  resolve_default_mirror || { log "解析不到預設鏡像網址，鏡像用原順序"; return 0; }
  MIRRORS[0]=$DEFAULT_MIRROR
  local suite tmp i t seen=" "
  local -a sorted=()
  suite=$(grep -Eoh '^Suites:[[:space:]]*[^[:space:]]+' "$SOURCES_DIR/ubuntu.sources" 2>/dev/null | head -n 1 | awk '{print $2}')
  [ -n "$suite" ] || suite=noble
  tmp=$(mktemp -d) || return 0
  for i in "${!MIRRORS[@]}"; do
    (
      t=$(curl -fsSL -o /dev/null --connect-timeout 5 --max-time 5 -w '%{time_total}' "${MIRRORS[$i]}dists/$suite/InRelease" 2>/dev/null) && printf '%s %s\n' "$t" "$i" > "$tmp/$i"
    ) &
  done
  wait
  if [ -z "$(ls -A "$tmp" 2>/dev/null)" ]; then
    log "三個鏡像探測都失敗，鏡像用原順序：${MIRRORS[*]}"
    rm -rf "$tmp"
    return 0
  fi
  while read -r t i; do
    sorted+=("${MIRRORS[$i]}")
    seen="$seen$i "
    log "鏡像探測 ${MIRRORS[$i]} 回應 ${t} 秒"
  done <<EOF
$(cat "$tmp"/* | sort -n)
EOF
  for i in "${!MIRRORS[@]}"; do
    case "$seen" in
      *" $i "*) ;;
      *) sorted+=("${MIRRORS[$i]}"); log "鏡像探測 ${MIRRORS[$i]} 失敗，排在成功者之後" ;;
    esac
  done
  rm -rf "$tmp"
  MIRRORS=("${sorted[@]}")
  log "鏡像順序（探測排序）：${MIRRORS[*]}"
}

restore_lists() {
  [ -n "${APT_LISTS_CACHE:-}" ] && [ -d "$APT_LISTS_CACHE/lists" ] || return 1
  [ -n "$(ls -A "$APT_LISTS_CACHE/lists" 2>/dev/null)" ] || return 1
  sudo cp -a "$APT_LISTS_CACHE/lists/." /var/lib/apt/lists/ && log "索引已從快取還原"
}

save_lists() {
  [ -n "${APT_LISTS_CACHE:-}" ] && [ "$mirror_swapped" = 0 ] || return 0
  mkdir -p "$APT_LISTS_CACHE/lists"
  sudo cp -a /var/lib/apt/lists/. "$APT_LISTS_CACHE/lists/" || true
  sudo rm -f "$APT_LISTS_CACHE/lists/lock"
  sudo chown -R "$(id -u):$(id -g)" "$APT_LISTS_CACHE" || true
}

mirror_swapped=0
disable_third_party_sources
restore_cache

# 快速路徑：.deb 與索引都來自快取才試；不 update、不下載，缺任何東西就失敗並退回正常流程
if restore_lists && timeout 180 "${APT[@]}" install -y --no-download "$@"; then
  log "快取命中，已跳過 apt update 與下載"
  exit 0
fi
log "快取沒命中或不完整，走正常流程"
probe_mirrors
current_mirror=$DEFAULT_MIRROR

for round in $(seq 1 "$ROUNDS"); do
  log "第 $round/$ROUNDS 輪（install 上限 ${INSTALL_TIMEOUTS[$((round - 1))]} 秒，鏡像 ${MIRRORS[$((round - 1))]:-預設}）"
  if [ "${MIRRORS[$((round - 1))]}" != "$current_mirror" ]; then
    use_mirror "${MIRRORS[$((round - 1))]}"
    current_mirror=${MIRRORS[$((round - 1))]}
    mirror_swapped=1
  fi
  if attempt "${INSTALL_TIMEOUTS[$((round - 1))]}" "$@"; then
    log "安裝完成"
    save_cache
    save_lists
    exit 0
  fi
  echo "::warning::第 $round 輪 apt 下載失敗或逾時"
  # 這輪若在安裝中途被 timeout 切掉，先把 dpkg 收拾好，才不會卡在鎖或半套狀態
  sudo dpkg --configure -a || true
done

echo "::error::apt 安裝 $ROUNDS 輪都失敗"
exit 1
