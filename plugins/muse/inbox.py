#!/usr/bin/env python3
import argparse
import fcntl
import hashlib
import json
import math
import os
import re
import secrets
import sys
import time
import unicodedata
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asn
import ledger_mail
import poll
import tips

DEFAULT_LIMIT = 5
MAX_LIMIT = 50
PREVIEW_CHARS = 80
MAX_ATTACHMENTS_SHOWN = 4
CLAIM_TTL_SECS = 600
ID_PATTERN = re.compile(r"^[A-Za-z0-9]")
PLAIN_FILE_ID = re.compile(r"^[^\s/\\]+$")


def valid_id(mail_id):
    return (isinstance(mail_id, str) and bool(ID_PATTERN.match(mail_id))
            and all(unicodedata.category(ch)
                    not in ("Cc", "Cf", "Cs", "Zl", "Zp")
                    or ch == "\u200d" for ch in mail_id)
            and 0 < len(mail_id.encode("utf-8")) <= 400)


def parse_time(value):
    if not isinstance(value, str) or not value:
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc)


def read_jsonl_tolerant(path):
    records = []
    problems = []
    name = os.path.basename(path)
    try:
        handle = open(path, "rb")
    except FileNotFoundError:
        return records, problems
    with handle:
        for lineno, raw in enumerate(handle, 1):
            if not raw.strip():
                continue
            try:
                text = raw.decode("utf-8")
            except UnicodeDecodeError:
                problems.append((name, lineno, "bad_utf8"))
                continue
            try:
                record = json.loads(text)
            except ValueError:
                problems.append((name, lineno, "bad_json"))
                continue
            if not isinstance(record, dict):
                problems.append((name, lineno, "not_object"))
                continue
            records.append((lineno, record))
    return records, problems


def skipped_fields(problems):
    if not problems:
        return {"skipped": 0}
    detail = ", ".join(f"{name}:{lineno}:{kind}"
                        for name, lineno, kind in problems[:20])
    if len(problems) > 20:
        detail += f", ... total {len(problems)}"
    print(f"inbox.py: skipped {len(problems)} line(s): {detail}",
          file=sys.stderr)
    return {"skipped": len(problems),
            "skipped_notice": f"信箱檔有 {len(problems)} 行讀不懂、編號不合規"
                              "或重複，已跳過，其餘信照常處理；"
                              "跳過的是哪幾行寫在 stderr。"}


def read_records(state_dir):
    mails = []
    seen = set()
    records, problems = read_jsonl_tolerant(
        os.path.join(state_dir, "inbox.jsonl"))
    for lineno, record in records:
        mail_id = record.get("id")
        if not valid_id(mail_id):
            problems.append(("inbox.jsonl", lineno, "bad_id"))
            continue
        if mail_id in seen:
            problems.append(("inbox.jsonl", lineno, "duplicate_id"))
            continue
        seen.add(mail_id)
        mails.append(record)
    done_records, done_problems = read_jsonl_tolerant(
        os.path.join(state_dir, "done.jsonl"))
    problems += done_problems
    done = set()
    for lineno, record in done_records:
        if valid_id(record.get("id")):
            done.add(record["id"])
        else:
            problems.append(("done.jsonl", lineno, "bad_id"))
    return mails, done, problems


class claim_lock:
    def __init__(self, state_dir):
        self.folder = os.path.join(state_dir, "processing")
        self.handle = None

    def __enter__(self):
        os.makedirs(self.folder, mode=0o700, exist_ok=True)
        self.handle = open(os.path.join(self.folder, ".lock"), "a+")
        fcntl.flock(self.handle, fcntl.LOCK_EX)
        return self

    def __exit__(self, *args):
        fcntl.flock(self.handle, fcntl.LOCK_UN)
        self.handle.close()


def claim_path(state_dir, mail_id):
    name = mail_id
    if (not PLAIN_FILE_ID.match(name) or ".." in name
            or len(name.encode("utf-8")) > 200):
        name = "id-" + hashlib.sha256(mail_id.encode("utf-8")).hexdigest()
    return os.path.join(state_dir, "processing", name)


def claim_age(state_dir, mail_id, now=None):
    try:
        mtime = os.stat(claim_path(state_dir, mail_id)).st_mtime
    except OSError:
        return None
    age = (now if now is not None else time.time()) - mtime
    return age if age >= -60 else CLAIM_TTL_SECS + 1


def is_claimed(state_dir, mail_id, now=None):
    age = claim_age(state_dir, mail_id, now=now)
    return age is not None and age <= CLAIM_TTL_SECS


def read_claim_token(state_dir, mail_id):
    try:
        with open(claim_path(state_dir, mail_id), encoding="utf-8") as f:
            return json.load(f).get("token")
    except Exception:
        return None


def select(mails, done, since=None, limit=DEFAULT_LIMIT, include_done=False):
    picked = [m for m in mails if include_done or m["id"] not in done]
    if since is not None:
        picked = [m for m in picked
                  if parse_time(m.get("created_at")) is not None
                  and parse_time(m.get("created_at")) >= since]
    picked = sorted(enumerate(picked),
                    key=lambda pair: (parse_time(pair[1].get("created_at"))
                                      or datetime.min.replace(tzinfo=timezone.utc),
                                      pair[0]))
    picked = [mail for _, mail in picked]
    total = len(picked)
    if limit is not None and limit > 0:
        picked = picked[-limit:]
    return picked, total


def clean_text(value):
    return "".join("\ufffd" if unicodedata.category(ch) == "Cs" else ch
                   for ch in value)


class LedgerBook:
    def __init__(self, state_dir):
        self.ledger = ledger_mail.ledger_at(state_dir)
        self.letters = {}
        self.mails = {}
        for mail, letter in (ledger_mail.letters_of(self.ledger, True)
                             if self.ledger else []):
            self.letters[mail["id"]] = letter
            self.mails[mail["id"]] = mail

    def join(self, mails, done):
        self.stored = {m["id"] for m in mails}
        fresh = [m for i, m in self.mails.items() if i not in self.stored]
        over = {m["id"] for m in fresh
                if self.letters[m["id"]]["phase"] in ("done", "failed")}
        return mails + fresh, done | over

    def owns(self, mail_id):
        return mail_id in self.letters and mail_id not in self.stored

    def held(self, mail_id):
        return self.owns(mail_id) and self.letters[mail_id]["phase"] == "held"

    def open(self, mail_id):
        return self.letters[mail_id]["phase"] == "open"

    def claim(self, mail_id):
        return ledger_mail.claim_letter(self.ledger, self.letters[mail_id])

    def check(self, mail_id, tokens):
        if self.held(mail_id) and self.letters[mail_id]["by"] not in tokens:
            raise ValueError("這封信正被認領，標記完成要帶認領時給的 --token")

    def mark(self, mail_id, step, tokens=(), **more):
        letter = self.letters[mail_id]
        if letter["by"] in tokens:
            more["by"] = letter["by"]
        return ledger_mail.mark_letter(self.ledger, letter, step, **more)


def mark_all_done(state_dir, book, mails, done, wants, tokens):
    ids = [resolve(mails, want) for want in wants]
    mine = [i for i in ids if book.owns(i)]
    rest = [i for i in ids if not book.owns(i)]
    for mail_id in mine:
        book.check(mail_id, tokens)
    problems = []
    if rest:
        _, problems = mark_done(state_dir, mails, done, rest, token=tokens)
    for mail_id in ids:
        if mail_id in book.letters:
            book.mark(mail_id, "done", tokens)
    return ids, problems


def present(state_dir, mail, done, with_body, now=None, held=False):
    body = clean_text(mail["body"]) if isinstance(mail.get("body"), str) else ""
    def scalar(value):
        if isinstance(value, str):
            return clean_text(value)[:200]
        if isinstance(value, float) and not math.isfinite(value):
            return None
        return value if isinstance(value, (int, float, bool)) or value is None else None
    item = {
        "id": clean_text(mail["id"]),
        "created_at": scalar(mail.get("created_at")),
        "from_node": asn.name_text(mail.get("from_node")),
        "from_agent": asn.name_text(mail.get("from_agent")),
        "sender": clean_text(tips.sender_line(mail)),
        "to_agent": asn.name_text(mail.get("to_agent")),
        "trust": scalar(mail.get("trust")),
        "expects_reply": scalar(mail.get("expects_reply")),
        "reply_to": scalar(mail.get("reply_to")),
        "done": mail["id"] in done,
        "claimed": held or is_claimed(state_dir, mail["id"], now=now),
        "body_chars": len(body),
        "preview": body[:PREVIEW_CHARS],
        "external": True,
    }
    if mail.get("room"):
        item["room"] = scalar(mail.get("room"))
        item["seq"] = scalar(mail.get("seq"))
    attachments = mail.get("attachments")
    if isinstance(attachments, list) and attachments:
        item["attachments"] = [
            {key: scalar(att[key]) for key in ("id", "name", "mime", "bytes", "size", "expired")
             if isinstance(att, dict) and key in att}
            for att in attachments[:MAX_ATTACHMENTS_SHOWN]]
        item["attachments_total"] = len(attachments)
        if any(isinstance(att, dict) and att.get("id") for att in attachments):
            item["attachments_hint"] = "python3 attach.py --id <附件編號>"
    if with_body:
        told, said = tips.show(state_dir, mail, body)
        if told:
            item["asn_tips"] = clean_text(told)
        item["body"] = said
    return item


def resolve(mails, want):
    exact = [m["id"] for m in mails if m["id"] == want]
    if exact:
        return exact[0]
    matches = [m["id"] for m in mails
               if len(want) >= 8 and m["id"].startswith(want)]
    if len(matches) != 1:
        raise ValueError("找不到這封信" if not matches else "編號前綴不唯一")
    return matches[0]


def claim(state_dir, mails, done, want, now=None):
    with claim_lock(state_dir):
        fresh_mails, fresh_done, problems = read_records(state_dir)
        mail_id, token = claim_locked(
            state_dir, fresh_mails, fresh_done, want, now=now)
        return mail_id, token, problems


def claim_locked(state_dir, mails, done, want, now=None):
    mail_id = resolve(mails, want)
    if mail_id in done:
        raise ValueError("這封信已處理過")
    folder = os.path.join(state_dir, "processing")
    os.makedirs(folder, mode=0o700, exist_ok=True)
    path = claim_path(state_dir, mail_id)
    token = secrets.token_hex(16)
    record = json.dumps({"pid": os.getpid(), "token": token,
                         "at": datetime.now(timezone.utc).isoformat()})
    for _ in range(3):
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            if is_claimed(state_dir, mail_id, now=now):
                raise ValueError("這封信已被認領（含自己先前認領）")
            stale = f"{path}.stale-{os.getpid()}-{secrets.token_hex(4)}"
            try:
                os.rename(path, stale)
            except OSError:
                continue
            try:
                age = (now if now is not None else time.time()) - os.stat(stale).st_mtime
            except OSError:
                age = CLAIM_TTL_SECS + 1
            if age <= CLAIM_TTL_SECS and age >= -60:
                try:
                    os.link(stale, path)
                except OSError:
                    pass
                try:
                    os.unlink(stale)
                except OSError:
                    pass
                raise ValueError("這封信已被認領（含自己先前認領）")
            try:
                os.unlink(stale)
            except OSError:
                pass
            continue
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(record)
            f.flush()
            os.fsync(f.fileno())
        return mail_id, token
    raise ValueError("這封信已被認領（含自己先前認領）")


def mark_done(state_dir, mails, done, wants, token=None):
    with claim_lock(state_dir):
        fresh_mails, fresh_done, problems = read_records(state_dir)
        marked = mark_done_locked(
            state_dir, fresh_mails, fresh_done, wants, token=token)
        return marked, problems


def mark_done_locked(state_dir, mails, done, wants, token=None):
    tokens = {token} if isinstance(token, str) else set(token or [])
    mail_ids = [resolve(mails, want) for want in wants]
    for mail_id in mail_ids:
        if is_claimed(state_dir, mail_id) and read_claim_token(state_dir, mail_id) not in tokens:
            raise ValueError("這封信正被認領，標記完成要帶認領時給的 --token")
    marked = []
    for mail_id in mail_ids:
        if mail_id not in done:
            done_path = os.path.join(state_dir, "done.jsonl")
            poll.seal_partial_line(done_path)
            poll.append_durable(
                done_path,
                {"id": mail_id,
                 "done_at": datetime.now(timezone.utc).isoformat()})
            done.add(mail_id)
        try:
            os.unlink(claim_path(state_dir, mail_id))
        except OSError:
            pass
        marked.append(mail_id)
    return marked


def build_parser():
    parser = argparse.ArgumentParser(prog="inbox.py")
    parser.add_argument("--config", default=None)
    sub = parser.add_subparsers(dest="cmd")
    p = sub.add_parser("list")
    p.add_argument("--since", default=None)
    p.add_argument("--limit", type=int, default=DEFAULT_LIMIT)
    p.add_argument("--id", default=None)
    p.add_argument("--body", action="store_true")
    p.add_argument("--all", action="store_true")
    p = sub.add_parser("claim")
    p.add_argument("id")
    p = sub.add_parser("done")
    p.add_argument("ids", nargs="+")
    p.add_argument("--token", action="append", default=[])
    p = sub.add_parser("fail")
    p.add_argument("id")
    p.add_argument("--token", action="append", default=[])
    p.add_argument("--why", default=None)
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        config = asn.load_config(config_path=args.config)
    except Exception as exc:
        return asn.emit(400, {"error": str(exc)})
    state_dir = config.resolved_state_dir()
    try:
        mails, done, problems = read_records(state_dir)
        book = LedgerBook(state_dir)
        mails, done = book.join(mails, done)
        if args.cmd == "claim" and book.owns(resolve(mails, args.id)):
            mail_id = resolve(mails, args.id)
            if mail_id in done:
                raise ValueError("這封信已處理過")
            token = book.claim(mail_id)
            asn.mark_activity(config)
            return asn.emit(200, {"claimed": mail_id, "token": token,
                                  **skipped_fields(problems)})
        if args.cmd == "fail":
            mail_id = resolve(mails, args.id)
            if not book.owns(mail_id):
                raise ValueError("這封在舊信箱，放著 10 分鐘就能再認領")
            got = book.mark(mail_id, "failed", args.token, why=args.why)
            asn.mark_activity(config)
            if got.get("gave_up"):
                letter = book.letters[mail_id]
                ledger_mail.tell_gave_up(
                    book.ledger, poll.ledger_post(config),
                    letter["room"], letter["member"], got["gave_up"])
            return asn.emit(200, {"failed": mail_id,
                                  **skipped_fields(problems)})
        if args.cmd == "claim":
            mail_id, token, problems = claim(state_dir, mails, done, args.id)
            asn.mark_activity(config)
            return asn.emit(200, {"claimed": mail_id, "token": token,
                                  **skipped_fields(problems)})
        if args.cmd == "done":
            marked, problems = mark_all_done(
                state_dir, book, mails, done, args.ids, args.token)
            asn.mark_activity(config)
            return asn.emit(200, {"done": marked,
                                  **skipped_fields(problems)})
        since = None
        if getattr(args, "since", None):
            since = parse_time(args.since)
            if since is None:
                raise ValueError("--since 要是 ISO 時間，例如 2026-12-18T08:00:00+08:00")
        limit = getattr(args, "limit", DEFAULT_LIMIT)
        if limit < 1 or limit > MAX_LIMIT:
            raise ValueError(f"--limit 要在 1 到 {MAX_LIMIT} 之間，"
                             "一次不要倒出太多信")
        want_id = getattr(args, "id", None)
        if want_id:
            mail_id = resolve(mails, want_id)
            picked = [m for m in mails if m["id"] == mail_id]
            total = 1
        else:
            picked, total = select(
                mails, done, since=since,
                limit=limit,
                include_done=getattr(args, "all", False))
        with_body = bool(getattr(args, "body", False) or want_id)
        return asn.emit(200, {
            "undone_total": sum(1 for m in mails if m["id"] not in done),
            "matched": total,
            "shown": len(picked),
            **skipped_fields(problems),
            "messages": [present(state_dir, m, done, with_body,
                                 held=book.held(m["id"])) for m in picked],
        })
    except ValueError as exc:
        return asn.emit(400, {"error": str(exc)})
    except OSError as exc:
        return asn.emit(500, {"error": f"讀寫信箱失敗：{exc.strerror or exc}"})


if __name__ == "__main__":
    raise SystemExit(main())
