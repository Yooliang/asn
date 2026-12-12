#!/usr/bin/env bash
set -u
WEZ="$1"; MUX="$2"; OUT="$3"; N="${4:-300}"; LIMIT_KB=8192
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
mkdir -p "$OUT"; cd "$OUT" || exit 1
unset DISPLAY WAYLAND_DISPLAY
SD="$(mktemp -d)"
SOCK="$SD/m.sock"
cat > "$OUT/wez.lua" <<LUA
return {
  unix_domains = { { name = 'sub2460', socket_path = '$SOCK', no_serve_automatically = true } },
  default_prog = { '/bin/bash', '--norc', '-c', 'sleep 100000' },
}
LUA
rm -f "$SOCK"
WEZTERM_CONFIG_FILE="$OUT/wez.lua" "$MUX" >"$OUT/mux.log" 2>&1 &
PID=$!
cleanup() { kill "$PID" 2>/dev/null; rm -rf "$SD"; }
trap cleanup EXIT
for _ in $(seq 1 50); do [ -S "$SOCK" ] && break; sleep 0.2; done
[ -S "$SOCK" ] || { echo "::error::mux-server 沒有開出 socket" >&2; cat "$OUT/mux.log" >&2; exit 1; }
rss() { awk '/RssAnon/{print $2}' "/proc/$PID/status"; }
export WEZTERM_UNIX_SOCKET="$SOCK"
for _ in $(seq 1 20); do "$WEZ" cli --no-auto-start list >/dev/null 2>&1; done
before=$(rss)
ok=0
for _ in $(seq 1 "$N"); do "$WEZ" cli --no-auto-start list --format json >/dev/null 2>"$OUT/cli.err" && ok=$((ok + 1)); done
after=$(rss)
if [ "$ok" -ne "$N" ] || [ -z "$before" ] || [ -z "$after" ]; then
  echo "::error::量測不算數：$N 次連線只成功 $ok 次，記憶體讀到「$before」→「$after」" >&2
  cat "$OUT/cli.err" "$OUT/mux.log" >&2
  exit 1
fi
grew=$((after - before))
echo "[subscription] 連線 $N 次：私有記憶體 ${before} KB → ${after} KB（增加 ${grew} KB，門檻 ${LIMIT_KB} KB）"
{
  echo "### 連線結束後訂閱放掉（補丁 0004）"
  echo "連線 $N 次，窗格不出聲：私有記憶體 ${before} KB → ${after} KB，增加 ${grew} KB（門檻 ${LIMIT_KB} KB）"
} >> "$SUMMARY"
if [ "$grew" -gt "$LIMIT_KB" ]; then
  echo "::error::連線結束後訂閱沒放掉：$N 次連線私有記憶體增加 ${grew} KB（門檻 ${LIMIT_KB} KB）" >&2
  exit 1
fi
