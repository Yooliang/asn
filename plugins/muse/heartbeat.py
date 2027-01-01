#!/usr/bin/env python3
import argparse
import fcntl
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asn

HELPER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "asn.py")


def beat(config_path):
    command = [sys.executable, HELPER]
    if config_path:
        command += ["--config", config_path]
    command.append("roster")
    out = subprocess.run(command, capture_output=True, text=True, timeout=60)
    try:
        answer = json.loads(out.stdout)
        return asn.PAUSED if asn.account_paused(answer) else answer.get("status")
    except Exception:
        return None


def main(argv=None):
    parser = argparse.ArgumentParser(prog="heartbeat.py")
    parser.add_argument("--config", default=None)
    parser.add_argument("--interval", type=float,
                        default=float(os.environ.get("ASN_HEARTBEAT_INTERVAL_SECS", "45")))
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args(argv)
    config = asn.load_config(config_path=args.config)
    state_dir = config.resolved_state_dir()
    os.makedirs(state_dir, mode=0o700, exist_ok=True)
    lock_fd = os.open(os.path.join(state_dir, "heartbeat.lock"), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return 0
    state_path = os.path.join(state_dir, "heartbeat.json")
    beats = 0
    while True:
        if asn.recv_halted(state_dir):
            print(json.dumps({"beats": beats, "last_status": None, "halted": True},
                             ensure_ascii=False))
            return 1
        try:
            status = beat(args.config)
        except Exception:
            status = None
        beats += 1
        try:
            fd = os.open(state_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump({"beats": beats, "last_status": status, "updated_at": time.time()}, f)
        except Exception:
            pass
        if status == 401:
            asn.write_recv_halt(state_dir)
            print(json.dumps({"beats": beats, "last_status": status, "halted": True},
                             ensure_ascii=False))
            return 1
        if args.once:
            print(json.dumps({"beats": beats, "last_status": status}, ensure_ascii=False))
            return 0 if status == 200 else 1
        time.sleep(max(5, args.interval))


if __name__ == "__main__":
    raise SystemExit(main())
