#!/usr/bin/env python3
import argparse
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asn

HELPER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "asn.py")


def run_helper(config_path, *args):
    command = [sys.executable, HELPER]
    if config_path:
        command += ["--config", config_path]
    command += list(args)
    out = subprocess.run(command, capture_output=True, text=True, timeout=60)
    try:
        return json.loads(out.stdout)
    except Exception:
        return {"status": 0, "result": {"error": asn.redact_emails(out.stdout + out.stderr)}}


def main(argv=None):
    parser = argparse.ArgumentParser(prog="check.py")
    parser.add_argument("--config", default=None)
    args = parser.parse_args(argv)
    config = asn.load_config(config_path=args.config)
    ok = True

    def check(name, passed, note=""):
        nonlocal ok
        print(f"{'PASS' if passed else 'FAIL'}  {name}  {note}")
        if not passed:
            ok = False

    who = run_helper(args.config, "whoami")
    who_result = who.get("result", {}) if isinstance(who.get("result"), dict) else {}
    node = who_result.get("node")
    node_ok = bool(node) and (not config.node_id or node == config.node_id)
    check("whoami 200 且節點相符", who.get("status") == 200 and node_ok)
    check("門鈴主題有回來（不印值）", bool(who_result.get("bell_topic_present")))
    listing = run_helper(args.config, "list")
    me = None
    for member in listing.get("result", {}).get("members", []) or []:
        if node and member.get("id") == node:
            me = member
    agents = ", ".join(a.get("name", "") for a in (me or {}).get("agents", []) or [])
    check("名單上看得到自己且在線", bool(me and me.get("online")), f"agents={agents or '（尚無）'}")
    if node:
        self_send = run_helper(args.config, "send", "--to-node", node,
                               "--body", "x", "--expects-reply", "false")
        check("自己寄給自己被擋", self_send.get("status") == 400,
              f"status={self_send.get('status')}")
    else:
        check("自己寄給自己被擋", False, "查不到自己的節點")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
