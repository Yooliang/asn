#!/usr/bin/env bash
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

ASN_HOME_DIR="${ASN_HOME:-$HOME/workspace/asn-relay-bridge}"
BRIDGE_BIN="${ASN_BRIDGE_BIN:-$HOME/workspace/asn-bridge-bin/asn-bridge}"
INBOX_DIR="$ASN_HOME_DIR/inbox"
STATE_DIR="$HOME/hooks/state"
ANNOUNCED="$STATE_DIR/asn-bridge-announced.txt"
mkdir -p "$STATE_DIR" "$INBOX_DIR"
touch "$ANNOUNCED"

if [ -x "$BRIDGE_BIN" ] && [ "${HATCH_HOOK_DRY_RUN:-0}" != "1" ]; then
  if ! pgrep -f "^$BRIDGE_BIN run --inbox" >/dev/null 2>&1; then
    ASN_HOME="$ASN_HOME_DIR" ASN_INBOX_NAME="${ASN_INBOX_NAME:-皮皮}" ASN_INBOX_ENGINE="${ASN_INBOX_ENGINE:-muse}" \
      nohup "$BRIDGE_BIN" run --inbox >> "$ASN_HOME_DIR/bridge.out" 2>&1 &
    log "ASN bridge inbox started" '{}'
  fi
fi

NEW_IDS="$(INBOX_DIR="$INBOX_DIR" ANNOUNCED="$ANNOUNCED" python3 - <<'PY'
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
for name in ("inbox.jsonl",):
    for m in read_jsonl(name):
        mid = m.get("id") or (f"room:{m.get('room')}:{m.get('seq')}" if m.get("room") and m.get("seq") is not None else None)
        if mid and mid not in seen and mid not in done and mid not in announced:
            seen.add(mid)
            print(mid)
PY
)"

if [ -z "$NEW_IDS" ]; then
  silent "ASN 沒有新信" '{"new_count":0}'
  exit 0
fi

COUNT="$(printf '%s\n' "$NEW_IDS" | wc -l | tr -d ' ')"
if [ "${HATCH_HOOK_DRY_RUN:-0}" != "1" ]; then
  printf '%s\n' "$NEW_IDS" >> "$ANNOUNCED"
fi
IDS_JSON="$(printf '%s\n' "$NEW_IDS" | python3 -c 'import json,sys; print(json.dumps([l.strip()[:64] for l in sys.stdin if l.strip()]))')"
log "ASN new mail detected" "{\"new_count\":$COUNT}"
wake "ASN 有 $COUNT 封新信" "{\"new_count\":$COUNT,\"ids\":$IDS_JSON}"
