#!/usr/bin/env bash
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

ASN_HOME_DIR="${ASN_HOME:?請先設 ASN_HOME}"
BRIDGE_BIN="${ASN_BRIDGE_BIN:?請先設 ASN_BRIDGE_BIN}"
STATE_DIR="$HOME/hooks/state"
KEY="$(printf %s "$ASN_HOME_DIR" | md5sum | cut -c1-8)"
ANNOUNCED="$STATE_DIR/asn-bridge-announced-$KEY.txt"
PID_FILE="$STATE_DIR/asn-bridge-$KEY.pid"
ALERTED="$STATE_DIR/asn-bridge-alerted-$KEY.txt"
CLI_BIN="${ASN_CLI_BIN:-}"
if [ -z "$CLI_BIN" ] && [ -x "$(dirname "$BRIDGE_BIN")/asn-cli" ]; then
  CLI_BIN="$(dirname "$BRIDGE_BIN")/asn-cli"
fi
mkdir -p "$STATE_DIR"
touch "$ANNOUNCED"

alert_once() {
  if [ "$(cat "$ALERTED" 2>/dev/null || true)" = "$1" ]; then
    silent "ASN 橋仍未啟動（已告警過）" '{"bridge_alerted":true}'
  elif wake "$2" "$3"; then
    printf %s "$1" > "$ALERTED"
  fi
}

bridge_pids() {
  BRIDGE_BIN="$BRIDGE_BIN" python3 - <<'PY'
import os
want = os.environ["BRIDGE_BIN"] + " run --inbox"
for pid in os.listdir("/proc"):
    if not pid.isdigit():
        continue
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            cmd = f.read().decode("utf-8", "replace").replace("\0", " ").strip()
    except OSError:
        continue
    if cmd == want or cmd.startswith(want + " "):
        print(pid)
PY
}

pid_is_bridge() {
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  bridge_pids | grep -qxF "$1" || return 1
  local env_home=""
  if [ -r "/proc/$1/environ" ]; then
    env_home="$(tr '\0' '\n' < "/proc/$1/environ" | grep '^ASN_HOME=' | head -n 1 || true)"
  fi
  [ -z "$env_home" ] || [ "$env_home" = "ASN_HOME=$ASN_HOME_DIR" ]
}

bridge_running() {
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  if pid_is_bridge "$pid"; then
    return 0
  fi
  for pid in $(bridge_pids || true); do
    if pid_is_bridge "$pid" && [ -r "/proc/$pid/environ" ] \
      && tr '\0' '\n' < "/proc/$pid/environ" | grep -qxF "ASN_HOME=$ASN_HOME_DIR"; then
      printf %s "$pid" > "$PID_FILE"
      return 0
    fi
  done
  return 1
}

inbox_dir() {
  local old="$ASN_HOME_DIR/inbox" node owner
  node="${ASN_RELAY_ID:-}"
  node="${node//[[:space:]]/}"
  [ -n "$node" ] || node="$(tr -d '[:space:]' 2>/dev/null < "$ASN_HOME_DIR/node" || true)"
  owner="$(tr -d '[:space:]' 2>/dev/null < "$ASN_HOME_DIR/old-files-owner" || true)"
  if [ -z "$node" ] || { [ ! -d "$ASN_HOME_DIR/machine-$node/inbox" ] && [ "${owner:-$node}" = "$node" ]; }; then
    printf %s "$old"
  else
    printf %s "$ASN_HOME_DIR/machine-$node/inbox"
  fi
}

exec 9>"$STATE_DIR/asn-bridge-hook-$KEY.lock"
flock -n 9 || { silent "ASN hook 上一輪還在跑" '{"new_count":0}'; exit 0; }
if [ "${HATCH_HOOK_DRY_RUN:-0}" != "1" ]; then
  BRIDGE_OK=0
  if [ ! -x "$BRIDGE_BIN" ]; then
    alert_once missing "ASN 橋執行檔不存在，收信未啟動" '{"bridge_missing":true}'
  elif bridge_running; then
    BRIDGE_OK=1
  else
    mkdir -p "$ASN_HOME_DIR"
    ASN_HOME="$ASN_HOME_DIR" ASN_INBOX_NAME="${ASN_INBOX_NAME:?請先設 ASN_INBOX_NAME}" ASN_INBOX_ENGINE="${ASN_INBOX_ENGINE:-muse}" \
      nohup "$BRIDGE_BIN" run --inbox >> "$ASN_HOME_DIR/bridge.out" 2>&1 9>&- &
    BRIDGE_PID=$!
    printf %s "$BRIDGE_PID" > "$PID_FILE"
    sleep 2
    if kill -0 "$BRIDGE_PID" 2>/dev/null; then
      BRIDGE_OK=1
      log "ASN bridge inbox started" '{}'
    else
      alert_once dead "ASN 橋拉起即結束，收信未啟動" '{"bridge_dead":true}'
    fi
  fi
  if [ "$BRIDGE_OK" = "1" ]; then
    rm -f "$ALERTED"
  fi
fi

NEW_IDS=""
CLI_OK=0
if [ -n "$CLI_BIN" ] && [ -x "$CLI_BIN" ]; then
  if CLI_OUT="$(ASN_HOME="$ASN_HOME_DIR" "$CLI_BIN" inbox --json 2>/dev/null)"; then
    CLI_OK=1
  fi
fi
if [ "$CLI_OK" = "1" ]; then
  NEW_IDS="$(printf '%s\n' "$CLI_OUT" | ANNOUNCED="$ANNOUNCED" python3 -c '
import json, os, sys
try:
    announced = {line.strip() for line in open(os.environ["ANNOUNCED"], encoding="utf-8") if line.strip()}
except FileNotFoundError:
    announced = set()
seen = set()
for line in sys.stdin:
    try:
        rec = json.loads(line)
    except ValueError:
        continue
    if not isinstance(rec, dict):
        continue
    mid = rec.get("id")
    if isinstance(mid, str) and mid and mid not in seen and mid not in announced:
        seen.add(mid)
        print(mid)
')"
else
  NEW_IDS="$(INBOX_DIR="$(inbox_dir)" ANNOUNCED="$ANNOUNCED" python3 - <<'PYEOF'
import json, os
inbox = os.environ["INBOX_DIR"]
def read_jsonl(name):
    out = []
    try:
        with open(os.path.join(inbox, name), encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        rec = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(rec, dict):
                        out.append(rec)
    except FileNotFoundError:
        pass
    return out
done = {d["id"] for d in read_jsonl("done.jsonl") if isinstance(d.get("id"), str)}
try:
    with open(os.environ["ANNOUNCED"], encoding="utf-8") as f:
        announced = {line.strip() for line in f if line.strip()}
except FileNotFoundError:
    announced = set()
seen = set()
for m in read_jsonl("inbox.jsonl"):
    mid = m.get("id")
    if not isinstance(mid, str) or not mid:
        mid = f"room:{m.get('room')}:{m.get('seq')}" if m.get("room") and m.get("seq") is not None else None
    if mid and mid not in seen and mid not in done and mid not in announced:
        seen.add(mid)
        print(mid)
PYEOF
)"
fi

if [ -z "$NEW_IDS" ]; then
  silent "ASN 沒有新信" '{"new_count":0}'
  exit 0
fi

COUNT="$(printf '%s\n' "$NEW_IDS" | wc -l | tr -d ' ')"
IDS_JSON="$(printf '%s\n' "$NEW_IDS" | python3 -c 'import json,sys; print(json.dumps([l.strip()[:64] for l in sys.stdin if l.strip()]))')"
log "ASN new mail detected" "{\"new_count\":$COUNT}"
if [ "${HATCH_HOOK_DRY_RUN:-0}" = "1" ]; then
  silent "ASN dry-run 不叫醒" "{\"new_count\":$COUNT}"
  exit 0
fi
if wake "ASN 有 $COUNT 封新信" "{\"new_count\":$COUNT,\"ids\":$IDS_JSON}"; then
  printf '%s\n' "$NEW_IDS" >> "$ANNOUNCED"
fi
