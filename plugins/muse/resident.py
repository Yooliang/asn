#!/usr/bin/env python3
import argparse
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
WAKE_GAP_MAX_SECS = 86400
WAKE_KEYS = ("at", "gap", "ids")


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


def read_quota(config):
    try:
        with open(asn.quota_path(config), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def quota_since(config, last, now):
    if asn.quota_out(config):
        return {"quota_out": True, "resets_at": read_quota(config).get("resets_at")}, False
    if not last.get("quota_out"):
        return {}, False
    resets, used = last.get("resets_at"), read_quota(config).get("used_pct")
    if (isinstance(resets, (int, float)) and now >= resets) or (isinstance(used, (int, float)) and used < 100):
        return {}, True
    return {"quota_out": True, "resets_at": resets}, False


def read_wake(path):
    try:
        with open(path, encoding="utf-8") as f:
            last = json.load(f)
        at, gap, ids = (last[key] for key in WAKE_KEYS)
        return last if at + gap > 0 and set(ids) else {}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def count_to_wake(state_dir, new, now=None, config=None):
    now = now if now is not None else time.time()
    wake_path = os.path.join(state_dir, "wake.json")
    with inbox.claim_lock(state_dir):
        mails, done, _ = inbox.read_records(state_dir)
        book = inbox.LedgerBook(state_dir)
        mails, done = book.join(mails, done)
        stored = {m["id"] for m in mails}
        waiting = [m["id"] for m in mails if m["id"] not in done
                   and (book.open(m["id"]) if book.owns(m["id"])
                        else not inbox.is_claimed(state_dir, m["id"], now=now))]
        last = read_wake(wake_path)
        quota, back = quota_since(config, last, now) if config else ({}, False)
        gap, due = inbox.CLAIM_TTL_SECS, True
        if last and not back and set(waiting) <= set(last["ids"]):
            due = not -60 <= now - last["at"] < last["gap"]
            gap = min(last["gap"] * 2, WAKE_GAP_MAX_SECS)
        told = {"at": now, "gap": gap, "ids": waiting} if due else {key: last[key] for key in WAKE_KEYS}
        if waiting and {**told, **quota} != last:
            poll.write_json_durable(wake_path, {**told, **quota})
    unstored = [m for m in new if m.get("id") not in stored]
    return len(unstored) + (len(waiting) if due else 0)


def summarize(bell, heartbeat_started, new_count=0):
    summary = {
        "new_count": new_count,
        "doorbell": bell.get("doorbell") or "unknown",
        "halted": bool(bell.get("halted")) or asn.key_refused(bell),
        "heartbeat_started": bool(heartbeat_started),
    }
    if bell.get("status") not in (None, 200):
        summary["status"] = bell["status"]
    if bell.get("error"):
        summary["error"] = str(bell["error"])[:80]
    if bell.get("error") == asn.PAUSED:
        summary["notice"] = asn.PAUSED_TEXT
    return summary


def tick(config_path=None, seconds=50, poll_interval=60, spawn=None, runner=None):
    config = asn.load_config(config_path=config_path)
    state_dir = config.resolved_state_dir()
    os.makedirs(state_dir, mode=0o700, exist_ok=True)
    heartbeat_started = ensure_heartbeat(config_path, spawn=spawn)
    if asn.recv_halted(state_dir):
        return {**summarize({"new": [], "doorbell": "halted", "halted": True},
                            heartbeat_started), "notice": halt_notice(state_dir)}
    bell = run_bell_poll(config_path, seconds, poll_interval, runner=runner)
    if asn.key_refused(bell) or bell.get("halted"):
        asn.write_recv_halt(state_dir)
    new = bell.get("new") if isinstance(bell.get("new"), list) else []
    try:
        new_count = count_to_wake(state_dir, new, config=config)
    except OSError as exc:
        new_count = len(new)
        bell = {**bell, "error": bell.get("error") or type(exc).__name__}
    summary = summarize(bell, heartbeat_started, new_count)
    return {**summary, "notice": halt_notice(state_dir)} if summary["halted"] else summary


def main(argv=None):
    parser = argparse.ArgumentParser(prog="resident.py")
    parser.add_argument("--config", default=None)
    parser.add_argument("--seconds", type=float, default=50)
    parser.add_argument("--poll-interval", type=float, default=60)
    args = parser.parse_args(argv)
    summary = tick(config_path=args.config, seconds=max(1, args.seconds),
                   poll_interval=max(5, args.poll_interval))
    print(json.dumps(summary, ensure_ascii=False))
    failed = (summary["doorbell"] == "error" or summary["halted"]
              or summary.get("error")
              or summary.get("status") not in (None, 200))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
