#!/usr/bin/env python3
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asn

PARTNER_ID = re.compile(r"p_[0-9a-f]{20}")
NOT_HERE = "這個雲端節點上沒有這位夥伴，請重新整理名單"
CANNOT = "這是雲端夥伴，沒有視窗，不能從這裡操作"
UNSURE = "ASN 還沒確認新名字，下一輪會再送一次"
FORMER_MAX = 20


def save_name(config, record):
    os.makedirs(config.resolved_state_dir(), mode=0o700, exist_ok=True)
    path = asn.renamed_path(config)
    tmp = f"{path}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def register(config, record):
    status, out = asn.api("partner_sync", method="POST", config=config, body={"windows": [{
        "name": record["pending"], "partner_id": record["partner_id"], "engine": config.engine}]})
    if status > 400:
        raise asn.Unreachable(f"partner_sync: HTTP {status}")
    return status < 400 and not out.get("refused") and not out.get("dropped")


def settle(config, record):
    accepted = register(config, record)
    if accepted:
        former = [n for n in record["former"] if n != config.agent_name] + [config.agent_name]
        save_name(config, {**record, "to": record["pending"], "pending": None,
                           "former": former[-FORMER_MAX:]})
        config.agent_name = record["pending"]
    elif record["to"]:
        save_name(config, {**record, "pending": None})
    else:
        os.unlink(asn.renamed_path(config))
    return accepted


def rename(config, new_name, partner_id):
    if not isinstance(new_name, str) or not new_name:
        return "failed", "沒有收到新名字，請再試一次"
    if not PARTNER_ID.fullmatch(partner_id or ""):
        return "failed", "缺夥伴編號，不能改名"
    known = asn.read_renamed(config) or {"to": None, "former": []}
    record = {"from": config.configured_name, "to": known["to"], "former": known["former"],
              "partner_id": partner_id, "pending": new_name}
    save_name(config, record)
    try:
        if settle(config, record):
            return "ok", ""
    except (asn.Unreachable, OSError) as exc:
        print(f"rename: {type(exc).__name__}", file=sys.stderr)
        return "unconfirmed", UNSURE
    return "failed", "ASN 沒有收下這個名字，名字沒有改"


def finish_rename(config):
    record = asn.read_renamed(config)
    if not record or not record["pending"]:
        return False
    try:
        if settle(config, record):
            return True
    except asn.Unreachable as exc:
        print(f"rename: {exc}", file=sys.stderr)
        return False
    print("rename: refused later, kept the old name", file=sys.stderr)
    return False


def info(config):
    presence = asn.read_presence(config)
    label = config.cwd_label if config.cwd_label != asn.Config.cwd_label else None
    result = {"kind": "cloud", "engine": config.engine, "model": config.model, "cwd": label,
              "status": "quota" if asn.quota_out(config) else presence["status"]}
    return {k: v for k, v in result.items() if v}


def is_me(config, partner_id):
    return asn.own_id(config) in (None, partner_id)


def run_one(config, op):
    if not is_me(config, op.get("partner_id")):
        return {"status": "failed", "detail": NOT_HERE}
    if op.get("op") == "info":
        return {"status": "ok", "result": info(config)}
    if op.get("op") == "rename":
        status, detail = rename(config, op.get("new_name"), op.get("partner_id"))
        return {"status": status, "detail": detail,
                **({"result": {"new_name": op["new_name"]}} if status == "ok" else {})}
    return {"status": "failed", "detail": CANNOT}


def report(config, op_id, answer):
    for wait in (*asn.RESEND_SECS, None):
        try:
            status, _ = asn.api("partner_op_result", method="POST", config=config,
                                body={"id": op_id, **answer})
            why = f"HTTP {status}"
        except asn.Unreachable:
            status, why = 0, "Unreachable"
        if 0 < status < 500:
            break
        if wait is not None:
            time.sleep(wait)
    if status != 200:
        print(f"partner_op_result: {why}", file=sys.stderr)


def handle_pending(config):
    renamed = finish_rename(config)
    status, out = asn.api("partner_op_pending", config=config)
    if status == 404:
        return renamed
    if status != 200:
        print(f"partner_op_pending: HTTP {status}", file=sys.stderr)
        return renamed
    asn.mark_ops_pull(config)
    for op in out.get("ops") or []:
        before = config.agent_name
        try:
            answer = run_one(config, op)
        except OSError as exc:
            print(f"partner_op {op.get('op')}: {type(exc).__name__}", file=sys.stderr)
            answer = {"status": "failed", "detail": "Muse 這邊沒有做成，請再試一次"}
        renamed = renamed or config.agent_name != before
        report(config, op.get("id"), answer)
    return renamed
