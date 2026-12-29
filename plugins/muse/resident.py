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
        cmd, capture_output=True, text=True, timeout=seconds + 120))
    try:
        proc = run(command)
        data = json.loads(proc.stdout)
        if not isinstance(data, dict):
            raise ValueError("bell_poll output is not an object")
        return data
    except Exception as exc:
        return {"new": [], "doorbell": "error", "error": type(exc).__name__}


def count_to_wake(state_dir, new, now=None):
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
        gap, due = inbox.CLAIM_TTL_SECS, True
        try:
            with open(wake_path, encoding="utf-8") as f:
                last = json.load(f)
            if set(waiting) <= set(last["ids"]):
                due = not -60 <= now - last["at"] < last["gap"]
                gap = min(last["gap"] * 2, WAKE_GAP_MAX_SECS)
        except (OSError, ValueError, KeyError, TypeError):
            pass
        if waiting and due:
            poll.write_json_durable(wake_path, {"at": now, "gap": gap, "ids": waiting})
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
        return summarize({"new": [], "doorbell": "halted", "halted": True},
                         heartbeat_started)
    bell = run_bell_poll(config_path, seconds, poll_interval, runner=runner)
    if asn.key_refused(bell) or bell.get("halted"):
        asn.write_recv_halt(state_dir)
    new = bell.get("new") if isinstance(bell.get("new"), list) else []
    try:
        new_count = count_to_wake(state_dir, new)
    except OSError as exc:
        new_count = len(new)
        bell = {**bell, "error": bell.get("error") or type(exc).__name__}
    return summarize(bell, heartbeat_started, new_count)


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
