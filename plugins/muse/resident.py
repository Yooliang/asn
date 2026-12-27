#!/usr/bin/env python3
import argparse
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asn

HERE = os.path.dirname(os.path.abspath(__file__))
HEARTBEAT = os.path.join(HERE, "heartbeat.py")
BELL_POLL = os.path.join(HERE, "bell_poll.py")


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


def tick(config_path=None, seconds=50, poll_interval=60, spawn=None, runner=None):
    config = asn.load_config(config_path=config_path)
    state_dir = config.resolved_state_dir()
    os.makedirs(state_dir, mode=0o700, exist_ok=True)
    heartbeat_started = ensure_heartbeat(config_path, spawn=spawn)
    if asn.recv_halted(state_dir):
        return {**summarize({"new": [], "doorbell": "halted", "halted": True},
                            heartbeat_started), "notice": halt_notice(state_dir)}
    bell = run_bell_poll(config_path, seconds, poll_interval, runner=runner)
    if bell.get("status") == 401 or bell.get("halted"):
        asn.write_recv_halt(state_dir)
        return {**summarize(bell, heartbeat_started), "notice": halt_notice(state_dir)}
    return summarize(bell, heartbeat_started)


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
