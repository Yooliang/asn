#!/usr/bin/env bash
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

ASN_HOME_DIR="${ASN_HOME:?請先設 ASN_HOME}"
BRIDGE_BIN="${ASN_BRIDGE_BIN:?請先設 ASN_BRIDGE_BIN}"
INBOX_DIR="$ASN_HOME_DIR/inbox"
STATE_DIR="$HOME/hooks/state"
KEY="$(printf %s "$ASN_HOME_DIR" | md5sum | cut -c1-8)"
ANNOUNCED="$STATE_DIR/asn-bridge-announced-$KEY.txt"
PID_FILE="$STATE_DIR/asn-bridge-$KEY.pid"
ALERTED="$STATE_DIR/asn-bridge-alerted-$KEY.txt"
LEDGER_SEEDED="$STATE_DIR/asn-bridge-ledger-seeded-$KEY.txt"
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

SEED_LEDGER=0; [ -f "$LEDGER_SEEDED" ] || SEED_LEDGER=1
NEW_IDS="$(INBOX_DIR="$INBOX_DIR" ASN_HOME_DIR="$ASN_HOME_DIR" ANNOUNCED="$ANNOUNCED" SEED_LEDGER="$SEED_LEDGER" ASN_RELAY_ID="${ASN_RELAY_ID:-}" python3 - <<'PY'
import glob, json, os
inbox = os.environ["INBOX_DIR"]
home = os.environ["ASN_HOME_DIR"]
def read_jsonl(name):
    out = []
    try:
        with open(os.path.join(inbox, name), encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        out.append(json.loads(line))
                    except ValueError:
                        pass
    except FileNotFoundError:
        pass
    return out
done = {d.get("id") for d in read_jsonl("done.jsonl")}
try:
    with open(os.environ["ANNOUNCED"], encoding="utf-8") as f:
        announced = {line.strip() for line in f if line.strip()}
except FileNotFoundError:
    announced = set()
seen = set()
def emit(mid):
    if mid and mid not in seen and mid not in done and mid not in announced:
        seen.add(mid)
        print(mid)
for name in ("inbox.jsonl",):
    for m in read_jsonl(name):
        emit(m.get("id") or (f"room:{m.get('room')}:{m.get('seq')}" if m.get("room") and m.get("seq") is not None else None))
own = {os.path.basename(k)[:-4] for k in glob.glob(os.path.join(home, "*.key"))}
if os.environ.get("ASN_RELAY_ID"):
    own.add(os.environ["ASN_RELAY_ID"])
seed = os.environ.get("SEED_LEDGER") == "1"
for path in sorted(glob.glob(os.path.join(home, "ledger", "rooms", "*.jsonl"))):
    room = os.path.basename(path)[:-6]
    try:
        lines = open(path, encoding="utf-8", errors="replace")
    except OSError:
        continue
    with lines:
        for line in lines:
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if not isinstance(rec, dict):
                continue
            msg = rec.get("msg")
            if rec.get("k") != "msg" or not isinstance(msg, dict):
                continue
            if msg.get("from_node") in own:
                continue
            legacy = msg.get("legacy_id")
            mid = legacy if isinstance(legacy, str) and legacy else (
                f"ledger:{room}:{rec['seq']}" if isinstance(rec.get("seq"), int) else None)
            if seed:
                if mid and mid not in announced:
                    with open(os.environ["ANNOUNCED"], "a", encoding="utf-8") as f:
                        f.write(mid + "\n")
                    announced.add(mid)
            else:
                emit(mid)
PY
)"
touch "$LEDGER_SEEDED"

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
