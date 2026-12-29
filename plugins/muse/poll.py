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
import ledger_mail
import ops
import tips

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
        return {"status": 0, "result": {"error": "unparsable",
                                        "stdout": asn.redact_emails(out.stdout),
                                        "stderr": asn.redact_emails(out.stderr)}}


def read_jsonl(path):
    records = []
    try:
        with open(path, "rb") as f:
            lines = f.readlines()
    except FileNotFoundError:
        return records
    for line in lines:
        try:
            record = json.loads(line.decode("utf-8"))
        except ValueError:
            continue
        if isinstance(record, dict):
            records.append(record)
    return records


def seal_partial_line(path):
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            if f.tell() == 0:
                return
            f.seek(-1, os.SEEK_END)
            if f.read(1) == b"\n":
                return
    except FileNotFoundError:
        return
    fd = os.open(path, os.O_WRONLY | os.O_APPEND, 0o600)
    with os.fdopen(fd, "ab") as f:
        f.write(b"\n")
        f.flush()
        os.fsync(f.fileno())


def append_durable(path, record):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    with open(path, "rb") as f:
        cut = f.seek(0, os.SEEK_END) > 0 and f.seek(-1, os.SEEK_END) >= 0 and f.read(1) != b"\n"
    with os.fdopen(fd, "a", encoding="utf-8") as f:
        f.write(("\n" if cut else "") + json.dumps(record, ensure_ascii=False) + "\n")
        f.flush()
        os.fsync(f.fileno())


def write_json_durable(path, value):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(value, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())


def subscription_detail_from_text(text):
    parsed = asn.parse_subscription(text)
    if parsed is None:
        return None
    detail = f"免費週額度已用 {parsed['used_pct']}%"
    reset = parsed["reset"]
    if reset and reset[0] in asn.MONTHS:
        detail += f"，{asn.MONTHS[reset[0]]}/{reset[1]}重置"
    return detail


def subscription_detail(config):
    try:
        text = asn.subscription_status_text(config)
        detail = subscription_detail_from_text(text)
    except Exception as exc:
        print(f"subscription_status: {type(exc).__name__}", file=sys.stderr)
        return None
    try:
        asn.write_quota(config, text)
    except (OSError, ValueError) as exc:
        print(f"quota.json: {type(exc).__name__}", file=sys.stderr)
    return detail


def carry_cursor(cursors, key, former, taken):
    node = key.partition("~")[0]
    for name in former:
        if f"{node}~{name}" in cursors and f"{node}~{name}" not in taken:
            cursors[key] = cursors.pop(f"{node}~{name}")
            return


def manage_partner(config):
    try:
        return ops.handle_pending(config)
    except Exception as exc:
        print(f"partner_ops: {type(exc).__name__}", file=sys.stderr)
        return False


def ledger_used(state_dir):
    return os.path.isdir(os.path.join(state_dir, "ledger", "rooms"))


def pull_ledger(config, state_dir, listed, new):
    if (listed or {}).get("dm_rooms") is not True \
            and not ledger_used(state_dir):
        return None
    rooms_path = os.path.join(state_dir, "rooms.json")
    cursors = read_cursors(rooms_path)
    before = dict(cursors)
    for room in (listed or {}).get("rooms") or []:
        settle_cursors(config, cursors, room)
    done_ids = {m.get("id") for m in read_jsonl(
        os.path.join(state_dir, "done.jsonl"))}
    book = ledger_mail.open_book(state_dir, ledger_post(config), listed,
                                 cursors, done_ids, unread_only=False)
    if cursors != before:
        write_json_durable(rooms_path, cursors)
    if book:
        book.moved = cursors != before
        new.extend(book.new_mails())
    return book


def ledger_post(config):
    def post(action, body):
        try:
            return asn.api(action, method="GET" if body is None else "POST",
                           body=body, config=config)
        except OSError as exc:
            return 0, {"error": type(exc).__name__}
    return post


def read_cursors(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def mail_record(message):
    record = {
        "id": message.get("id"), "trust": message.get("trust"),
        "from_node": message.get("from_node"), "from_agent": message.get("from_agent"),
        "to_agent": message.get("to_agent"), "reply_to": message.get("reply_to"),
        "created_at": message.get("created_at"),
        "expects_reply": message.get("expects_reply"), "body": message.get("body"),
    }
    if message.get("attachments"):
        record["attachments"] = message["attachments"]
    return keep_given(record, message, MAIL_GIVEN)


MAIL_GIVEN = ("sender_display", "sender_device", "sender_engine", "kind", "from_owner", "voice", "tips")


def keep_given(record, message, keys):
    return {**record, **{key: message[key] for key in keys if message.get(key) is not None}}


def pull_tip_texts(config_path, state_dir, records):
    missing = tips.versions_to_ask(state_dir, records, time.time())
    if not missing:
        return
    got = run_helper(config_path, "inbox", "--tips", "--tip-texts", ",".join(map(str, missing)))
    tips.save_texts(state_dir, (got.get("result") or {}).get("tip_texts"), missing)
    left = tips.missing_versions(state_dir, records)
    if left:
        print(f"tips: text_missing {left}", file=sys.stderr)


def ledger_open(state_dir):
    ledger = ledger_mail.ledger_at(state_dir)
    try:
        return [mail for mail, _ in ledger_mail.letters_of(ledger)] if ledger else []
    except OSError as exc:
        print(f"ledger: {type(exc).__name__}", file=sys.stderr)
        return []


def not_done(state_dir, records):
    try:
        done = {row.get("id") for row in read_jsonl(os.path.join(state_dir, "done.jsonl"))}
    except OSError as exc:
        print(f"done.jsonl: {type(exc).__name__}", file=sys.stderr)
        done = set()
    return [record for record in records if record.get("id") not in done]


def take_old_cursor(cursors, room, member):
    lead = f"{room.get('id')}|{member.split('~', 1)[0]}~"
    listed = {f"{room.get('id')}|{m.get('member')}" for m in room.get("mine", []) or []}
    mine = [k for k in cursors if k.startswith(lead) and k not in listed] if "~" in member else []
    if mine:
        cursors[f"{room.get('id')}|{member}"] = max(cursors.pop(k) for k in mine)
    return bool(mine)


def settle_cursors(config, cursors, room):
    before = dict(cursors)
    members = [m.get("member") or "" for m in room.get("mine") or []]
    ours = {f"{room.get('id')}|{member}" for member in members}
    for key in ours - cursors.keys():
        if key.endswith(f"~{config.agent_name}"):
            carry_cursor(cursors, key, asn.former_names(config), ours)
    for member in members:
        if f"{room.get('id')}|{member}" not in cursors:
            take_old_cursor(cursors, room, member)
    return cursors != before


def main(argv=None):
    parser = argparse.ArgumentParser(prog="poll.py")
    parser.add_argument("--config", default=None)
    parser.add_argument("--fast", action="store_true")
    parser.add_argument("--rooms-only", action="store_true")
    args = parser.parse_args(argv)
    try:
        config = asn.load_config(config_path=args.config)
    except Exception as exc:
        print(json.dumps({"status": 400, "error": str(exc), "new": []}, ensure_ascii=False))
        return 5
    state_dir = config.resolved_state_dir()
    inbox_path = os.path.join(state_dir, "inbox.jsonl")
    rooms_path = os.path.join(state_dir, "rooms.json")
    acct_state_path = os.path.join(state_dir, "acct_report.json")
    if asn.recv_halted(state_dir):
        if ledger_used(state_dir):
            ledger_mail.LedgerMail(state_dir, ledger_post(config)).refused()
        print(json.dumps({"halted": True, "new": []}, ensure_ascii=False))
        return 5
    os.makedirs(state_dir, mode=0o700, exist_ok=True)
    lock_fd = os.open(os.path.join(state_dir, "poll.lock"), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print(json.dumps({"status": 200, "skipped": "another poll is running", "new": []},
                         ensure_ascii=False))
        return 0
    seal_partial_line(inbox_path)
    kept = [m for m in read_jsonl(inbox_path) if isinstance(m.get("id"), str)]
    seen = {m["id"] for m in kept}
    fast = args.fast or args.rooms_only
    who = {"status": 200, "result": {}} if fast else run_helper(args.config, "whoami")
    if asn.account_paused(who):
        print(json.dumps({"status": 401, **asn.why_failed(who), "new": []}, ensure_ascii=False))
        return 5
    if who.get("status") == 401:
        asn.write_recv_halt(state_dir)
        print(json.dumps({"status": 401, "error": "unauthorized", "halted": True,
                          "new": []}, ensure_ascii=False))
        return 5
    if who.get("status") != 200:
        print(json.dumps({"status": who.get("status") or 0, "error": "whoami failed",
                          "new": []}, ensure_ascii=False))
        return 5
    detail = None if fast else subscription_detail(config)
    if fast:
        roster = {"result": {}}
    elif detail:
        roster = run_helper(args.config, "roster", "--detail", detail)
    else:
        roster = run_helper(args.config, "roster")
    acct_report = None
    if not fast:
        try:
            last = 0
            try:
                with open(acct_state_path, encoding="utf-8") as f:
                    last = json.load(f).get("last_sent", 0) or 0
            except Exception:
                last = 0
            now_ts = time.time()
            if now_ts - last >= config.acct_interval_secs:
                acct_report = run_helper(args.config, "acct_report")
                if acct_report.get("status") == 200:
                    write_json_durable(acct_state_path,
                                       {"last_sent": now_ts, "result": acct_report.get("result")})
        except Exception as exc:
            acct_report = {"status": 0, "result": {"error": type(exc).__name__}}
    new = []
    early = book = None
    if ledger_used(state_dir):
        early = run_helper(args.config, "room_list")
        if early.get("status") not in (403, 404):
            book = pull_ledger(config, state_dir, early["result"]
                               if early.get("status") == 200 else None, new)
    inbox = {"status": 200, "result": {"messages": []}} if args.rooms_only \
        else run_helper(args.config, "inbox", "--tips")
    if inbox.get("status") != 200:
        halted = asn.key_refused(inbox)
        if halted:
            asn.write_recv_halt(state_dir)
        print(json.dumps({"status": inbox.get("status") or 0, **asn.why_failed(inbox, "inbox failed"),
                          "halted": halted, "new": []}, ensure_ascii=False))
        return 5
    messages = inbox.get("result", {}).get("messages", [])
    ack_ids = []
    handled = ledger_mail.settled_ids(ledger_mail.ledger_at(state_dir)) \
        if ledger_used(state_dir) else set()
    for message in messages:
        mid = message.get("id")
        if not mid or (book and message.get("room") in book.rooms):
            continue
        if mid not in seen and mid not in handled:
            record = mail_record(message)
            append_durable(inbox_path, record)
            seen.add(mid)
            new.append(record)
        ack_ids.append(mid)
    pull_tip_texts(args.config, state_dir, [*not_done(state_dir, kept), *new, *ledger_open(state_dir)])
    if ack_ids:
        run_helper(args.config, "ack", *ack_ids[:100])
    if not args.rooms_only and manage_partner(config):
        run_helper(args.config, "roster")
    rooms = early or run_helper(args.config, "room_list")
    if asn.key_refused(rooms):
        asn.write_recv_halt(state_dir)
    if rooms.get("status") == 200 and not early:
        book = pull_ledger(config, state_dir, rooms.get("result", {}), new)
    cursors = read_cursors(rooms_path)
    dirty = False
    rooms_moved = bool(book and book.moved)
    if rooms.get("status") == 200:
        for room in rooms.get("result", {}).get("rooms", []) or []:
            if book and room.get("id") in book.rooms:
                continue
            dirty = settle_cursors(config, cursors, room) or dirty
            for mine in room.get("mine", []) or []:
                key = f"{room.get('id')}|{mine.get('member')}"
                if key not in cursors:
                    cursors[key] = max(0, (room.get("last_seq") or 0) - 200)
                    dirty = True
                last_seq = room.get("last_seq")
                if isinstance(last_seq, int) and last_seq <= cursors[key]:
                    continue
                member = mine.get("member", "")
                agent = member.split("~", 1)[1] if "~" in member else config.agent_name
                result = run_helper(args.config, "room_read", "--room", str(room.get("id")),
                                    "--since", str(cursors[key]), "--limit", "200",
                                    "--as-agent", agent, "--tips")
                if result.get("status") != 200:
                    continue
                room_messages = result.get("result", {}).get("messages", []) or []
                for message in room_messages:
                    if not message.get("for_me"):
                        continue
                    rid = f"room:{room.get('id')}:{message.get('seq')}:{member}"
                    if rid in seen or rid in handled:
                        continue
                    record = {
                        "id": rid, "room": room.get("id"), "seq": message.get("seq"),
                        "trust": message.get("trust"), "from_node": message.get("from"),
                        "from_agent": ledger_mail.room_sender(message), "to_agent": agent,
                        "reply_to": None, "created_at": message.get("at"),
                        "expects_reply": None, "body": message.get("body"),
                    }
                    if message.get("attachments"):
                        record["attachments"] = message["attachments"]
                    record = keep_given(record, message, ("from_display_label", "from_label", "tips"))
                    append_durable(inbox_path, record)
                    seen.add(rid)
                    new.append(record)
                if room_messages:
                    cursors[key] = room_messages[-1]["seq"]
                    dirty = True
                    rooms_moved = True
    pull_tip_texts(args.config, state_dir, [*(record for record in new if record.get("room")), *ledger_open(state_dir)])
    if dirty:
        write_json_durable(rooms_path, cursors)
    if new:
        try:
            if not asn.quota_out(config) and asn.read_presence(config)["status"] == "idle":
                asn.write_presence(config, "busy", detail="處理 ASN 信件", tasks=len(new))
            roster = run_helper(args.config, "roster",
                                *(("--detail", detail) if detail else ()))
        except Exception as exc:
            roster = {"status": 0, "result": {"error": f"presence: {type(exc).__name__}"}}
    status = rooms.get("status") or 0
    why = {"error": None} if status == 200 else asn.why_failed(rooms, "room_list failed")
    if book and book.failed:
        status = book.failed.status
        why = asn.why_failed({"status": status, "result": book.failed.answer}, "room_read failed")
    print(json.dumps({
        "status": status,
        **why,
        "whoami": asn.sanitize(who.get("result", {})),
        "roster": roster.get("result", {}),
        "acct_report": acct_report.get("result", {}) if acct_report else None,
        "inbox_count": len(messages),
        "rooms_moved": rooms_moved,
        "new": [asn.clean_names(m) for m in new],
    }, ensure_ascii=False))
    return 0 if status == 200 else 5


if __name__ == "__main__":
    raise SystemExit(main())
