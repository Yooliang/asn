#!/bin/sh
# 把無畫面版（asn-bridge、asn-cli）搬到「服務帳號自己寫得到」的位置，讓它能從手機遠端更新自己（#2863）。
# 在那台機器上用管理者身分跑一次就好：
#   sudo sh move-install.sh                       （服務名預設 asn-bridge.service）
#   sudo sh move-install.sh --unit asn-inbox.service
#   sudo sh move-install.sh --from <資料夾>        （那個資料夾裡放好這一版的 asn-bridge 與 asn-cli，不從網路下載）
# 做的事：
#   1. 執行檔放到 <服務帳號家目錄>/.local/lib/asn-bridge/，~/.local/bin 放連結。
#   2. 啟動失敗時換回上一版的腳本放到 /usr/local/lib/asn-bridge/guard.sh（管理者所有）。
#   3. 在服務單元旁加一個覆寫檔（原本的單元檔不改），然後重新啟動服務；起不來就撤掉覆寫檔、照原樣啟動。
# 重跑沒有害處。還原：刪掉那個覆寫檔，systemctl daemon-reload 後重啟服務。
set -eu

# ASN_MOVE_* 只給測試改路徑；正式執行（沒有 ASN_MOVE_TEST=1）一律忽略，免得 sudo -E 帶進來
if [ "${ASN_MOVE_TEST:-}" != 1 ]; then
  unset ASN_MOVE_LIB_DIR ASN_MOVE_UNIT_DIR ASN_MOVE_SYSTEMCTL ASN_MOVE_HOME ASN_MOVE_SETTLE
fi
GUARD_DIR=${ASN_MOVE_LIB_DIR:-/usr/local/lib/asn-bridge}
UNIT_DIR=${ASN_MOVE_UNIT_DIR:-/etc/systemd/system}
SYSTEMCTL=${ASN_MOVE_SYSTEMCTL:-systemctl}
SITE=https://myasn.app/update/latest.json
RELEASES=https://github.com/Yooliang/asn/releases/download

say() { printf '%s\n' "$*"; }
die() { printf '沒有完成：%s\n' "$*" >&2; exit 1; }

# 服務單元的啟動前、停止後步驟。放在這裡面是為了「只要帶一個檔到那台機器」
guard_script() {
cat <<'GUARD'
#!/bin/sh
# 由 move-install.sh 寫入，服務單元呼叫。
#   guard.sh prestart <資料夾>          啟動前：剛換上新版時數啟動次數，三次都沒確認就換回上一版
#   guard.sh stopped <資料夾>           停止後：新版以「不重啟」的結束碼（2、3）離開時，立刻換回上一版
#   guard.sh restart <資料夾> <服務名> [--user]  停止後（管理者身分）：上一步換回了就把服務再啟動起來。這一步不執行資料夾裡的任何東西
set -u
# 管理者身分那一步不能照服務環境的搜尋路徑找指令（裡面有服務帳號寫得到的資料夾）
PATH=/usr/sbin:/usr/bin:/sbin:/bin
step=$1
dir=$2
pending="$dir/update-pending"

# 換回上一版：先把兩個都複製成暫存檔，全部成功才改名蓋過去，不會留下新的指令列配舊的橋。
# 複製或改名失敗（例如磁碟滿了）：一個檔都不動、「等確認」記號留著（下次啟動前會再試），
# 原文寫進 update-rollback-failed 讓程式回報給手機，並回傳失敗。
rollback() {
  staged=
  for b in asn-bridge asn-cli; do
    if [ -f "$dir/$b.prev" ]; then
      if err=$(cp -p "$dir/$b.prev" "$dir/$b.back.tmp" 2>&1); then
        staged="$staged $b"
      else
        for s in $staged; do rm -f "$dir/$s.back.tmp"; done
        rm -f "$dir/$b.back.tmp"
        rollback_failed "$err"
        return 1
      fi
    fi
  done
  # 改名蓋過去之前，現在的檔先留一個硬連結（.undo）：後面的失敗時，已經換過的用它換回原狀，不留半套
  swapped=
  fresh=
  for b in $staged; do
    rm -f "$dir/$b.undo"
    had=0
    [ -e "$dir/$b" ] && had=1
    ok=1
    err=
    if [ "$had" = 1 ]; then
      # ln 遇到資料夾會連進資料夾裡面，所以先確認留底的位置是空的
      if [ -e "$dir/$b.undo" ]; then ok=0; err="$dir/$b.undo 清不掉"; else err=$(ln "$dir/$b" "$dir/$b.undo" 2>&1) || ok=0; fi
    fi
    [ "$ok" = 1 ] && { err=$(mv -f "$dir/$b.back.tmp" "$dir/$b" 2>&1) || ok=0; }
    if [ "$ok" = 1 ]; then
      if [ "$had" = 1 ]; then swapped="$swapped $b"; else fresh="$fresh $b"; fi
    else
      rm -f "$dir/$b.undo"
      for s in $swapped; do mv -f "$dir/$s.undo" "$dir/$s"; done
      for s in $fresh; do rm -f "$dir/$s"; done
      for s in $staged; do rm -f "$dir/$s.back.tmp"; done
      rollback_failed "$err"
      return 1
    fi
  done
  for s in $swapped; do rm -f "$dir/$s.undo"; done
  cp "$pending" "$dir/update-rolled-back"
  rm -f "$pending" "$dir/update-rollback-failed"
}

rollback_failed() {
  # 連記號都寫不進去時只能留著「等確認」記號，下次再試
  printf 'error=%s\n' "$1" > "$dir/update-rollback-failed" 2>/dev/null || :
}

case "$step" in
  prestart)
    [ -f "$pending" ] || exit 0
    tries=$(sed -n 's/^tries=\([0-9][0-9]*\)$/\1/p' "$pending")
    tries=${tries:-0}
    if [ "$tries" -ge 3 ]; then
      rollback
    else
      sed "s/^tries=.*/tries=$((tries + 1))/" "$pending" > "$pending.tmp" && mv -f "$pending.tmp" "$pending"
    fi
    ;;
  stopped)
    [ -f "$pending" ] || exit 0
    case "${EXIT_STATUS:-}" in
      2 | 3) rollback && : > "$dir/update-restart" ;;
    esac
    ;;
  restart)
    # 只認 systemd 自己給的值（服務帳號偽造不了）：服務自己以 2 或 3 結束；管理者手動停止時不會符合，不會被再啟動
    [ "${SERVICE_RESULT:-}" = exit-code ] || exit 0
    case "${EXIT_STATUS:-}" in 2 | 3) ;; *) exit 0 ;; esac
    [ -e "$dir/update-restart" ] || exit 0
    rm -f "$dir/update-restart"
    systemctl ${4:-} --no-block start "$3"
    ;;
esac
exit 0
GUARD
}

UNIT=asn-bridge.service
FROM=
while [ $# -gt 0 ]; do
  case "$1" in
    --unit) [ $# -ge 2 ] || die "--unit 後面要接服務名"; UNIT=$2; shift 2 ;;
    --from) [ $# -ge 2 ] || die "--from 後面要接資料夾"; FROM=$2; shift 2 ;;
    --print-guard) guard_script; exit 0 ;;
    *) die "不認得的參數：$1" ;;
  esac
done

[ "$SYSTEMCTL" != systemctl ] || [ "$(id -u)" = 0 ] || die "要用管理者身分執行（前面加 sudo）"

prop() { $SYSTEMCTL show "$UNIT" --property="$1" --value; }
[ -n "$(prop FragmentPath)" ] || die "找不到系統服務 $UNIT；只支援由系統服務啟動的安裝"

USER_NAME=$(prop User)
[ -n "$USER_NAME" ] || USER_NAME=$(id -un)
[ "$USER_NAME" != root ] || die "這個服務用 root 帳號執行，不支援"
HOME_DIR=${ASN_MOVE_HOME:-$(getent passwd "$USER_NAME" | cut -d: -f6)}
[ -n "$HOME_DIR" ] || die "查不到帳號 $USER_NAME 的家目錄"
# 程式查自己的位置拿到的是解開連結後的路徑，服務單元裡要寫同一個
HOME_DIR=$(readlink -f "$HOME_DIR")
DIR="$HOME_DIR/.local/lib/asn-bridge"
BIN_DIR="$HOME_DIR/.local/bin"
case "$DIR" in *[!A-Za-z0-9/._-]*) die "家目錄的路徑含空白或特殊字元，不支援：$HOME_DIR" ;; esac

# 家目錄裡的動作、以及執行任何一個要搬的執行檔，一律用服務帳號做
as_user() {
  if [ "$(id -u)" = 0 ]; then runuser -u "$USER_NAME" -- "$@"; else "$@"; fi
}

# 現在的啟動指令：{ path=/… ; argv[]=/… run ; … }
EXEC_LINE=$(prop ExecStart)
CUR_BIN=$(printf '%s' "$EXEC_LINE" | sed -n 's/^{ path=\([^ ]*\) ;.*/\1/p')
ARGV=$(printf '%s' "$EXEC_LINE" | sed -n 's/.*argv\[\]=\([^;]*\) ;.*/\1/p')
[ -n "$CUR_BIN" ] && [ -n "$ARGV" ] || die "讀不出 $UNIT 現在的啟動指令"
ARGS=${ARGV#"$CUR_BIN"}
case "$ARGS" in *run*) ;; *) die "$UNIT 的啟動指令不是 asn-bridge run：$ARGV" ;; esac

supports_update() { as_user "$1" --help 2>&1 | grep -q selfcheck; }

TMP=$(mktemp -d)
chmod 755 "$TMP"
trap 'rm -rf "$TMP"' EXIT

# 兩個執行檔先收到暫存資料夾，確認能自己更新才放到位
take() { [ -f "$1" ] && as_user cat "$1" > "$TMP/$2" && chmod 755 "$TMP/$2"; }

if [ -n "$FROM" ]; then
  # 管理者指定的資料夾，服務帳號不一定讀得到
  for b in asn-bridge asn-cli; do
    [ -f "$FROM/$b" ] || die "$FROM 裡找不到 $b"
    cat "$FROM/$b" > "$TMP/$b"
    chmod 755 "$TMP/$b"
  done
elif ! { take "$CUR_BIN" asn-bridge && supports_update "$TMP/asn-bridge" && take "$(dirname "$CUR_BIN")/asn-cli" asn-cli; }; then
  case "$(uname -m)" in
    x86_64) ARCH=x86_64 ;;
    aarch64 | arm64) ARCH=aarch64 ;;
    *) die "這台的處理器沒有提供執行檔" ;;
  esac
  fetch() { curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --output "$2" "$1"; }
  say "從官方發版下載這一版的執行檔…"
  fetch "$SITE" "$TMP/latest.json" || die "讀不到官網的版號"
  VERSION=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([0-9][0-9.]*\)".*/\1/p' "$TMP/latest.json" | head -n 1)
  [ -n "$VERSION" ] || die "讀不到官網的版號"
  for b in asn-bridge asn-cli; do
    fetch "$RELEASES/v$VERSION/${b}_${VERSION}_linux_$ARCH" "$TMP/$b" || die "這一版給無畫面主機的檔案還沒發出，晚一點再試"
    chmod 755 "$TMP/$b"
  done
fi
supports_update "$TMP/asn-bridge" || die "這個版本的 asn-bridge 還不能自己更新（這一版可能還沒發出）"

as_user mkdir -p "$DIR" "$BIN_DIR"
place() {
  # 用現在的身分讀、用服務帳號寫
  as_user sh -c 'cat > "$1.new" && chmod 755 "$1.new" && mv -f "$1.new" "$1"' sh "$DIR/$1" < "$TMP/$1"
}
place asn-bridge
place asn-cli

mkdir -p "$GUARD_DIR"
guard_script > "$GUARD_DIR/guard.sh.new"
chmod 755 "$GUARD_DIR/guard.sh.new"
mv -f "$GUARD_DIR/guard.sh.new" "$GUARD_DIR/guard.sh"

RESTART_LINE=
case "$(prop Restart)" in on-failure | always) ;; *) RESTART_LINE="Restart=on-failure
RestartSec=15" ;; esac

# 演練用的使用者層服務才需要多帶一個參數
USER_FLAG=
case "$SYSTEMCTL" in *--user*) USER_FLAG=" --user" ;; esac

DROP_DIR="$UNIT_DIR/$UNIT.d"
DROP="$DROP_DIR/50-asn-self-update.conf"
mkdir -p "$DROP_DIR"
OLD_DROP=
if [ -f "$DROP" ]; then OLD_DROP="$TMP/old.conf"; cp "$DROP" "$OLD_DROP"; fi
cat > "$DROP" <<EOF
# 由 move-install.sh 寫入（#2863）。刪掉這個檔再 daemon-reload，就回到原本的單元設定。
[Service]
ExecStart=
ExecStart=$DIR/asn-bridge$ARGS
ExecStartPre=-$GUARD_DIR/guard.sh prestart $DIR
ExecStopPost=-$GUARD_DIR/guard.sh stopped $DIR
ExecStopPost=-+$GUARD_DIR/guard.sh restart $DIR %n$USER_FLAG
KillMode=process
ReadWritePaths=-$DIR
$RESTART_LINE
EOF
chmod 644 "$DROP"

OOM_DROP="$DROP_DIR/40-asn-oom.conf"
OOM_NEW=
shown=$($SYSTEMCTL cat "$UNIT" 2>/dev/null) || shown=
if [ -n "$shown" ] && ! printf '%s\n' "$shown" | grep -Eq '^[[:space:]]*OOMPolicy[[:space:]]*='; then
  if [ -z "$(prop OOMPolicy 2>/dev/null)" ]; then
    say "這台的 systemd 版本太舊，不支援「記憶體用完時只停掉那個程序」的設定：記憶體用完時可能整個 $UNIT 服務一起停掉。要這項保護，請把系統的 systemd 升到 243 以上。"
  elif printf '[Service]\nOOMPolicy=continue\n' > "$OOM_DROP" && chmod 644 "$OOM_DROP"; then
    OOM_NEW=yes
    say "已替 $UNIT 補上「記憶體用完時只停掉那個程序，不停整個服務」的設定（$OOM_DROP），原本的設定沒有動。要改回原本的設定，刪掉這個檔再執行 sudo systemctl daemon-reload。"
  else
    rm -f "$OOM_DROP"
    say "寫不進 $OOM_DROP（原因見上一行），$UNIT 照原本的設定跑：記憶體用完時可能整個服務一起停掉。"
  fi
fi

$SYSTEMCTL daemon-reload
healthy() {
  $SYSTEMCTL restart "$UNIT" || return 1
  sleep "${ASN_MOVE_SETTLE:-5}"
  $SYSTEMCTL is-active --quiet "$UNIT"
}
if ! healthy; then
  if [ -n "$OLD_DROP" ]; then cp "$OLD_DROP" "$DROP"; else rm -f "$DROP"; fi
  if [ "$OOM_NEW" = yes ]; then rm -f "$OOM_DROP"; fi
  rmdir "$DROP_DIR" 2>/dev/null || true
  $SYSTEMCTL daemon-reload
  $SYSTEMCTL restart "$UNIT" || true
  die "新的位置起不來，已經照原本的設定啟動。原因請看 journalctl -u $UNIT"
fi

# 打指令時用到的也要是會跟著更新的那一份
for b in asn-bridge asn-cli; do
  if [ -e "$BIN_DIR/$b" ] && [ ! -L "$BIN_DIR/$b" ]; then
    as_user mv -f "$BIN_DIR/$b" "$BIN_DIR/$b.before-move"
  fi
  as_user ln -sfn "$DIR/$b" "$BIN_DIR/$b"
done

if $SYSTEMCTL is-active --quiet systemd-oomd; then
  say "這台開著 systemd-oomd：記憶體吃緊時它會把整個服務群組一起停掉（含夥伴），上面的設定擋不住它。要避開需要在這台的系統上另外設定，ASN 不會替你改。"
fi
say "完成。執行檔在 $DIR，之後可以從手機更新（遠端管理要開著：到手機或電腦版 ASN 的「設定 → 安全性」打開「允許我的其他設備」開頭的那一項）。"
if [ -e /usr/local/bin/asn-bridge ] || [ -e /usr/local/bin/asn-cli ]; then
  say "/usr/local/bin 裡的舊執行檔不會跟著更新；$BIN_DIR 在搜尋路徑裡排在它前面就用不到。"
fi
