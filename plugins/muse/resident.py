#!/usr/bin/env python3
import argparse
import contextlib
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asn
import inbox
import poll

HERE = os.path.dirname(os.path.abspath(__file__))
HEARTBEAT = os.path.join(HERE, "heartbeat.py")
BELL_POLL = os.path.join(HERE, "bell_poll.py")
CATCH_UP_SECS = 20


def with_config(command, config_path):
    if config_path:
        return command + ["--config", config_path]
    return command


def ensure_heartbeat(config_path, spawn=None):
    command = with_config([sys.executable, HEARTBEAT], config_path)
    start = spawn or (lambda cmd: subprocess.Popen(
        cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, start_new_session=True))
    try:
        start(command)
        return True
    except Exception:
        return False


def run_bell_poll(config_path, seconds, poll_interval, runner=None):
    command = with_config([sys.executable, BELL_POLL], config_path)
    command += ["--seconds", str(seconds), "--poll-interval", str(poll_interval)]
    run = runner or (lambda cmd: subprocess.run(
        cmd, stdout=subprocess.PIPE, text=True, timeout=seconds + 120))
    try:
        proc = run(command)
        data = json.loads(proc.stdout)
        if not isinstance(data, dict):
            raise ValueError("bell_poll output is not an object")
        return data
    except Exception as exc:
        return {"new": [], "doorbell": "error", "error": type(exc).__name__}


def summarize(bell, heartbeat_started):
    new = bell.get("new") if isinstance(bell.get("new"), list) else []
    summary = {
        "new_count": len(new),
        "doorbell": bell.get("doorbell") or "unknown",
        "halted": bool(bell.get("halted")) or bell.get("status") == 401,
        "heartbeat_started": bool(heartbeat_started),
    }
    if bell.get("status") not in (None, 200):
        summary["status"] = bell["status"]
    if bell.get("error"):
        summary["error"] = str(bell["error"])[:80]
    return summary


def halt_notice(state_dir):
    try:
        with open(asn.halt_path(state_dir), encoding="utf-8", errors="replace") as f:
            refused = f.read(40).strip() == asn.HALT_UNAUTHORIZED
    except OSError as exc:
        print(f"recv.halt: {type(exc).__name__}", file=sys.stderr)
        refused = False
    if refused:
        return "ASN 不收這把金鑰，已停止收信。換好金鑰後刪掉狀態資料夾的 recv.halt 才會恢復"
    return "已停止收信。刪掉狀態資料夾的 recv.halt 就會恢復"


def told_path(state_dir):
    return os.path.join(state_dir, "told.json")


def mailbox_lines(state_dir):
    records, problems = inbox.read_jsonl_tolerant(os.path.join(state_dir, "inbox.jsonl"))
    return max([line for line, _ in records] + [line for _, line, _ in problems], default=0)


def unhandled_after(state_dir, line_no):
    _, done, _ = inbox.read_records(state_dir)
    records, _ = inbox.read_jsonl_tolerant(os.path.join(state_dir, "inbox.jsonl"))
    ids = {record.get("id") for line, record in records
           if line > line_no and inbox.valid_id(record.get("id"))}
    return sum(1 for mail_id in ids - done if not inbox.is_claimed(state_dir, mail_id))


def save_told(state_dir, note):
    tmp = f"{told_path(state_dir)}.{os.getpid()}.tmp"
    try:
        poll.write_json_durable(tmp, note)
        os.replace(tmp, told_path(state_dir))
    except OSError:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def load_told(state_dir):
    lines = mailbox_lines(state_dir)
    note = {"first": lines, "told": lines, "quota_out": False, "resets_at": None}
    try:
        with open(told_path(state_dir), encoding="utf-8") as f:
            data = json.load(f)
        old = {"first": int(data["first"]), "told": int(data["told"]),
               "quota_out": bool(data["quota_out"]),
               "resets_at": float(data["resets_at"]) if data["resets_at"] else None}
        if old["told"] <= lines:
            note = old
    except FileNotFoundError:
        pass
    except (ValueError, KeyError, TypeError) as exc:
        print(f"told.json: {type(exc).__name__}", file=sys.stderr)
    save_told(state_dir, note)
    return note


def quota_back(config, note):
    if asn.quota_out(config):
        return False
    if note["resets_at"] and time.time() >= note["resets_at"]:
        return True
    used = read_quota(config).get("used_pct")
    return isinstance(used, (int, float)) and used < 100


def read_quota(config):
    try:
        with open(asn.quota_path(config), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def count_waiting(config, state_dir, note):
    back = note["quota_out"] and quota_back(config, note)
    lines = mailbox_lines(state_dir)
    waiting = unhandled_after(state_dir, note["first"] if back else note["told"])
    if asn.quota_out(config):
        quota = {"quota_out": True, "resets_at": read_quota(config).get("resets_at")}
    else:
        quota = {"quota_out": note["quota_out"] and not back, "resets_at": note["resets_at"]}
    return waiting, {**note, "told": lines, **quota}


def tick(config_path=None, seconds=50, poll_interval=60, spawn=None, runner=None, after=None):
    config = asn.load_config(config_path=config_path)
    state_dir = config.resolved_state_dir()
    os.makedirs(state_dir, mode=0o700, exist_ok=True)
    heartbeat_started = ensure_heartbeat(config_path, spawn=spawn)
    if asn.recv_halted(state_dir):
        return {**summarize({"new": [], "doorbell": "halted", "halted": True},
                            heartbeat_started), "notice": halt_notice(state_dir)}
    note = None
    try:
        note = load_told(state_dir)
        left = unhandled_after(state_dir, note["told"])
        if left:
            print(f"上一輪有 {left} 封信收下了還沒叫醒過，這一輪補叫", file=sys.stderr)
            seconds = min(seconds, CATCH_UP_SECS)
    except OSError as exc:
        print(f"told.json: {type(exc).__name__}", file=sys.stderr)
    bell = run_bell_poll(config_path, seconds, poll_interval, runner=runner)
    if bell.get("status") == 401 or bell.get("halted"):
        asn.write_recv_halt(state_dir)
        return {**summarize(bell, heartbeat_started), "notice": halt_notice(state_dir)}
    summary = summarize(bell, heartbeat_started)
    if note is None or bell.get("locked"):
        return summary
    try:
        waiting, note = count_waiting(config, state_dir, note)
    except OSError as exc:
        print(f"told.json: {type(exc).__name__}", file=sys.stderr)
        return summary
    summary["new_count"] = max(summary["new_count"], waiting)
    if after:
        after(state_dir, note)
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(prog="resident.py")
    parser.add_argument("--config", default=None)
    parser.add_argument("--seconds", type=float, default=50)
    parser.add_argument("--poll-interval", type=float, default=60)
    args = parser.parse_args(argv)
    told = []
    summary = tick(config_path=args.config, seconds=max(1, args.seconds),
                   poll_interval=max(5, args.poll_interval),
                   after=lambda *note: told.append(note))
    print(json.dumps(summary, ensure_ascii=False), flush=True)
    for state_dir, note in told:
        try:
            save_told(state_dir, note)
        except OSError as exc:
            print(f"told.json: {type(exc).__name__}", file=sys.stderr)
    failed = (summary["doorbell"] == "error" or summary["halted"]
              or summary.get("error")
              or summary.get("status") not in (None, 200))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
