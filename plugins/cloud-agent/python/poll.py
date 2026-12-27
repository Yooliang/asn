#!/usr/bin/env python3
try:
    import fcntl
except ImportError:
    fcntl = None
    import msvcrt
import contextlib
import errno
import hashlib
import http.client
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone

HOME = os.environ.get("ASN_CLOUD_HOME") or os.path.expanduser("~/asn-relay")
INBOX = os.path.join(HOME, "inbox.jsonl")
ROOMS = os.path.join(HOME, "rooms.json")
HALT = os.path.join(HOME, "recv.halt")
LOCK = os.path.join(HOME, "poll.lock")
PARTNER = os.path.join(HOME, "partner.json")
ACCT_STATE = os.path.join(HOME, "acct_report.json")
REPORT = os.path.join(HOME, "report.json")
TOLD = os.path.join(HOME, "limit-told.jsonl")
DONE = os.path.join(HOME, "done.jsonl")
USAGE_SENT = os.path.join(HOME, "usage-sent.json")
HOLDING = os.path.join(HOME, "holding.json")
RENAMED = os.path.join(HOME, "renamed.json")
TIPS = os.path.join(HOME, "tips")
TIPS_ASKED = os.path.join(TIPS, "asked.json")
TIPS_AGAIN_SECS = 600
BUNDLED_TIPS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mail-tips.json")
LAST_POLL = os.path.join(HOME, "last-poll.json")
OPS_WAIT_SECS = 90
_first = [x.strip() for x in (os.environ.get("ASN_CLOUD_NAMES") or "Agent").split(",")[0].split("→")]
NAME_BEFORE, NAME = _first[0] or _first[-1], _first[-1] or _first[0]
ENGINE = os.environ.get("ASN_CLOUD_ENGINE") or os.environ.get("ASN_CLOUD_VENDOR") or "agent"
MODEL = os.environ.get("ASN_CLOUD_MODEL") or ""
DETAIL = os.environ.get("ASN_CLOUD_DETAIL") or ""
NODE = os.environ.get("ASN_RELAY_ID") or ""
ASN_VERSION = "0.4.18"
LEGACY_RELAY_HOST = "etccgmkrosbzpltudlgt.supabase.co"
LEGACY_RELAY_URL = f"https://{LEGACY_RELAY_HOST}/functions/v1/relay"
NEW_RELAY_URL = "https://relay.myasn.app"
_stored_base = (os.environ.get("ASN_RELAY_URL") or "").strip().rstrip("/")


def _migrate_relay_url(url):
    try:
        p = urllib.parse.urlparse(url)
        port = p.port
    except ValueError:
        return url
    if (p.scheme.lower() == "https" and (p.hostname or "") == LEGACY_RELAY_HOST
            and not p.username and not p.password and port in (None, 443)
            and p.path.rstrip("/") == "/functions/v1/relay"):
        return NEW_RELAY_URL
    return url


BASE = _migrate_relay_url(_stored_base)
if BASE != _stored_base:
    print(f"後台網址存的是舊預設值 {LEGACY_RELAY_URL}，這台改用 {NEW_RELAY_URL}；自訂網址不受影響", file=sys.stderr)


def relay_key():
    raise RuntimeError("wire relay_key() to the platform secure connector; never hardcode, print, or write the key to a file")


def api(action, method="GET", body=None, query=""):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        f"{BASE}?action={action}{query}", data=data, method=method,
        headers={"x-relay-key": relay_key(), "User-Agent": "asn-client/1", **({"content-type": "application/json"} if data else {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            out = json.loads(res.read() or b"{}")
            return (res.status, out) if isinstance(out, dict) else (0, {"error": "non_object_response"})
    except urllib.error.HTTPError as e:
        try:
            out = json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {"error": "non_json_response"}
        except (http.client.HTTPException, OSError) as read_error:
            return e.code, {"error": type(read_error).__name__}
        return (e.code, out) if isinstance(out, dict) else (e.code, {"error": "non_object_response"})
    except (urllib.error.URLError, TimeoutError, OSError, ValueError, http.client.HTTPException) as e:
        return 0, {"error": type(e).__name__}


def read_json(path, fallback):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return fallback


def renames():
    kept = read_json(RENAMED, {})
    kept = kept if isinstance(kept, dict) and kept.get("node") == NODE else {}
    return kept.get("names") or {}, kept.get("former") or {}


WRITTEN_NAME = NAME
NAME = renames()[0].get(WRITTEN_NAME) or WRITTEN_NAME


def ensure_home():
    os.makedirs(HOME, mode=0o700, exist_ok=True)
    try:
        os.chmod(HOME, 0o700)
    except OSError:
        pass


@contextlib.contextmanager
def one_at_a_time(path):
    held, give_up = f"{path}.lock", time.time() + 5
    while True:
        try:
            os.close(os.open(held, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
            break
        except FileExistsError:
            try:
                old = time.time() - os.stat(held).st_mtime > 3 or time.time() > give_up
            except OSError:
                continue
            if old:
                with contextlib.suppress(OSError):
                    os.unlink(held)
            else:
                time.sleep(0.01)
    try:
        yield
    finally:
        with contextlib.suppress(OSError):
            os.unlink(held)


def write_json(path, value):
    ensure_home()
    tmp = f"{path}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        if hasattr(os, "fchmod"):
            try:
                os.fchmod(f.fileno(), 0o600)
            except OSError:
                pass
        json.dump(value, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def append_durable(path, record):
    ensure_home()
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_APPEND, 0o600)
    try:
        if hasattr(os, "fchmod"):
            try:
                os.fchmod(fd, 0o600)
            except OSError:
                pass
        prefix = ""
        if os.fstat(fd).st_size > 0:
            os.lseek(fd, -1, os.SEEK_END)
            if os.read(fd, 1) != b"\n":
                prefix = "\n"
        data = memoryview((prefix + json.dumps(record, ensure_ascii=False) + "\n").encode())
        while data:
            data = data[os.write(fd, data):]
        os.fsync(fd)
    finally:
        os.close(fd)


def seen_ids():
    out = set()
    bad = 0
    try:
        with open(INBOX, encoding="utf-8", errors="replace") as f:
            for line in f:
                if not line.strip():
                    continue
                try:
                    rec = json.loads(line)
                except ValueError:
                    bad += 1
                    continue
                if isinstance(rec, dict) and isinstance(rec.get("id"), str) and rec["id"]:
                    out.add(rec["id"])
                else:
                    bad += 1
    except FileNotFoundError:
        pass
    if bad:
        print(f"seen_ids: skipped {bad} bad line(s) in inbox.jsonl", file=sys.stderr)
    return out


def register_partner():
    saved = read_json(PARTNER, {})
    saved = saved if isinstance(saved, dict) else {}
    partner_id = saved.get("partner_id") if saved.get("node", NODE) == NODE else None
    if partner_id and (saved.get("node"), saved.get("name"), saved.get("engine")) == (NODE, NAME, ENGINE):
        return True
    try:
        for known in ([partner_id, None] if partner_id else [None]):
            if not known:
                claim_key = hashlib.sha256(f"{NODE}/{NAME_BEFORE}".encode()).hexdigest()[:32]
                status, out = api("partner_claim", "POST", {"claim_key": claim_key, "engine": ENGINE})
                known = out.get("partner_id")
                if status != 200 or not known:
                    return False
            window = {"name": NAME, "partner_id": known, "engine": ENGINE}
            status, out = api("partner_sync", "POST", {"windows": [window]})
            if status != 200 or out.get("dropped"):
                return False
            if not out.get("refused"):
                write_json(PARTNER, {**window, "node": NODE})
                return True
    except Exception:
        pass
    return False


def presence():
    try:
        with open(os.path.join(HOME, "presence.json"), encoding="utf-8") as f:
            d = json.load(f)
        if d.get("status") == "waiting":
            return "waiting", d.get("detail")
        if d.get("status") == "busy" and time.time() - (d.get("updated_at") or 0) <= (d.get("ttl_secs") or 900):
            return "busy", d.get("detail")
    except Exception:
        pass
    return "idle", None


def polls_often():
    last = read_json(LAST_POLL, None)
    write_json(LAST_POLL, time.time())
    return isinstance(last, (int, float)) and 0 < time.time() - last <= OPS_WAIT_SECS


def asn_presence(latest_version=None):
    status, _ = presence()
    body = {"window_name": NAME[:40], "version": ASN_VERSION, "platform": "linux",
            "status": {"busy": "busy", "waiting": "away"}.get(status, "online"),
            "kind": "cloud-agent-python", "caps": {"cloud_presence": 1, **({"partner_ops": 1} if polls_often() else {})}}
    latest = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", latest_version or "")
    if latest:
        body["update_state"] = ("available" if tuple(map(int, latest.groups()))
                                > tuple(map(int, ASN_VERSION.split("."))) else "current")
    return api("asn_presence", "POST", body)


def self_report():
    saved = read_json(REPORT, {})
    mine = saved.get(NAME) if isinstance(saved, dict) else None
    return mine if isinstance(mine, dict) else {}


def limit_now(now_ms):
    limit = self_report().get("limit")
    return limit if limit and not limit.get("cleared") and now_ms < limit["until"] else None


def taipei_clock(ms, now_ms):
    tz = timezone(timedelta(hours=8))
    at, now = (datetime.fromtimestamp(x / 1000, tz) for x in (ms, now_ms))
    return ("" if at.date() == now.date() else f"{at.month}/{at.day} ") + at.strftime("%H:%M")


def limit_detail(limit, now_ms):
    if limit["login"]:
        return "登入失效，要重新登入"
    return f"額度用完，台北時間 {taipei_clock(limit['until'], now_ms)} 重置" if limit["known"] else "額度用完"


def limit_notice(limit, now_ms):
    if limit["login"]:
        return f"{NAME} 登入失效，要等主人重新登入；信已收到，登入好後會處理。"
    if limit["known"]:
        return f"{NAME} 額度用完，約 {taipei_clock(limit['until'], now_ms)}（台北）重置；信已收到，重置後會處理。"
    return f"{NAME} 額度用完，還不知道什麼時候恢復；信已收到，恢復後會處理。"


def roster(was=None):
    status, pres_detail = presence()
    report, now_ms = self_report(), time.time() * 1000
    limit = limit_now(now_ms)
    agent = {"name": NAME, "status": status, "cwd_label": "cloud", "engine": ENGINE, **({"renamed_from": was} if was else {})}
    model = report.get("model") or MODEL
    if model:
        agent["model"] = model[:60]
    detail = "・".join(x for x in (pres_detail, DETAIL) if x)
    if limit:
        agent["status"], detail = "login-required" if limit["login"] else "quota", limit_detail(limit, now_ms)
    if detail:
        agent["detail"] = detail[:80]
    used, size = report.get("context_used"), report.get("context_limit")
    if used is not None:
        agent["context_used"] = used
        if size:
            agent["context_limit"], agent["context_pct"] = size, min(100, int(used * 100 / size + 0.5))
    body = {"agents": [agent], "platform": "linux"}
    if ENGINE == "claude" and (limit or read_json(HOLDING, False)):
        body["inbox_hold_until"] = limit["until"] if limit else None
        if limit:
            body["inbox_hold_count"] = sum(1 for m in read_lines(INBOX) if not m.get("room") and received_ms(m) >= limit["at"])
            if limit["login"]:
                body["inbox_hold_kind"] = "auth"
    status, out = api("roster", "POST", body)
    if status == 200 and "inbox_hold_until" in body:
        write_json(HOLDING, bool(limit))
    return status, out


def read_lines(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
    except FileNotFoundError:
        return []
    out = []
    for line in lines:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and not isinstance(row.get("id"), (dict, list)):
            out.append(row)
    return out


def received_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def received_ms(mail):
    at = str(mail.get("received_at") or mail.get("created_at"))
    part = re.search(r"\.\d+", at)
    try:
        return (datetime.fromisoformat(re.sub(r"\.\d+", "", at).replace("Z", "+00:00")).timestamp() + float(part.group() if part else 0)) * 1000
    except ValueError:
        return 0


def tell_senders():
    now_ms = time.time() * 1000
    limit = limit_now(now_ms)
    if not limit:
        return
    done, told = {d.get("id") for d in read_lines(DONE)}, {t.get("key") for t in read_lines(TOLD)}
    for m in read_lines(INBOX):
        key = json.dumps([NAME, limit["at"], m.get("from_node"), m.get("from_agent")], ensure_ascii=False)
        if m.get("room") or m.get("expects_reply") is not True or m.get("id") in done or key in told or received_ms(m) < limit["at"] - 600_000:
            continue
        status, out = send(m["from_node"], limit_notice(limit, now_ms), False, m.get("from_agent"), m["id"])
        if status in (401, 408, 425, 429):
            break
        if status == 200 or out.get("unsure") or 400 <= status < 500:
            told.add(key)
            append_durable(TOLD, {"key": key})


def sync_usage():
    usage, partner = self_report().get("usage"), read_json(PARTNER, {})
    partner_id = partner.get("partner_id") if isinstance(partner, dict) else None
    if not usage or not partner_id or read_json(USAGE_SENT, None) == usage:
        return
    row = {k: v for k, v in usage.items() if k != "at"}
    row["age_s"] = min(604_800, max(0, round(time.time() - usage["at"] / 1000)))
    window = {"name": NAME, "partner_id": partner_id, "engine": ENGINE, "session_id": usage["session_id"]}
    model = self_report().get("model") or MODEL
    if model:
        window["model"] = model[:60]
    status, _ = api("partner_sync", "POST", {"windows": [window], "usage": [row]})
    if status == 200:
        write_json(USAGE_SENT, usage)


def info():
    report, now_ms = self_report(), time.time() * 1000
    limit = limit_now(now_ms)
    out = {"kind": "cloud", "engine": ENGINE, "status": ("login-required" if limit["login"] else "quota") if limit else presence()[0],
           "model": report.get("model") or MODEL, "cwd": report.get("cwd"), "started_at": report.get("started_at")}
    if report.get("context_used") is not None:
        out["context"] = {"used": report["context_used"], **({"limit": report["context_limit"]} if report.get("context_limit") else {})}
    return {k: v for k, v in out.items() if v}


def keep_name(was, name):
    names, former = renames()
    moved = {old: name if now == was else now for old, now in {**former, was: was}.items() if old != name}
    write_json(RENAMED, {"node": NODE, "names": {**names, WRITTEN_NAME: name}, "former": moved})
    with one_at_a_time(REPORT):
        saved = read_json(REPORT, {})
        if isinstance(saved, dict) and was in saved:
            saved[name] = saved.pop(was)
            write_json(REPORT, saved)
    cursors = read_json(ROOMS, {})
    for key in [k for k in cursors if k.endswith("~" + was)]:
        cursors[key[:-len(was)] + name] = cursors[key]
    write_json(ROOMS, cursors)


def rename(name):
    global NAME
    if not name:
        return {"status": "failed", "detail": "沒有收到新名字，請再試一次"}
    was, partner = NAME, read_json(PARTNER, {})
    window = {"name": name, "partner_id": partner.get("partner_id"), "engine": ENGINE}
    status, out = api("partner_sync", "POST", {"windows": [window]})
    if status == 0 or status >= 500:
        write_json(PARTNER, {**partner, "name": None})
        return {"status": "unconfirmed", "detail": "ASN 沒有回應，還不確定有沒有改成"}
    if status != 200 or out.get("dropped") or out.get("refused"):
        return {"status": "failed", "detail": "ASN 沒有收下這個名字，名字沒有改，請換一個"}
    keep_name(was, name)
    NAME = name
    write_json(PARTNER, {**window, "node": NODE})
    roster(was)
    return {"status": "ok", "result": {"new_name": name}}


def run_op(op):
    if not op.get("partner_id") or op["partner_id"] != read_json(PARTNER, {}).get("partner_id"):
        return {"status": "failed", "detail": "這個雲端節點上沒有這位夥伴，請重新整理名單"}
    if op.get("op") == "info":
        return {"status": "ok", "result": info()}
    if op.get("op") == "rename":
        return rename(op.get("new_name"))
    return {"status": "failed", "detail": "這是雲端夥伴，沒有視窗，不能從這裡操作"}


def take_ops():
    status, out = api("partner_op_pending")
    if status != 200:
        if status not in (403, 404):
            print(f"partner_op_pending: HTTP {status}", file=sys.stderr)
        return
    for op in out.get("ops") or []:
        try:
            answer = run_op(op)
        except (OSError, ValueError, AttributeError, TypeError) as e:
            print(f"partner_op {op.get('op')}: {type(e).__name__}", file=sys.stderr)
            answer = {"status": "failed", "detail": "雲端夥伴那邊沒有做成，請稍後再試"}
        for wait in (*RESEND_SECS, None):
            status, _ = api("partner_op_result", "POST", {"id": op.get("id"), **answer})
            if 0 < status < 500 or wait is None:
                break
            time.sleep(wait)
        if status != 200:
            print(f"partner_op_result: HTTP {status}", file=sys.stderr)


EXTRAS = ("sender_display", "sender_device", "sender_engine", "kind", "from_owner", "voice", "from_label", "tips")


def extras(m):
    return {k: m[k] for k in EXTRAS if m.get(k) is not None}


def is_version(v):
    return type(v) is int and v > 0


def lacking_tips():
    bundled, done = read_json(BUNDLED_TIPS, {}), {d.get("id") for d in read_lines(DONE)}
    wanted = [m["tips"].get("v") for m in read_lines(INBOX) if m.get("id") not in done and isinstance(m.get("tips"), dict)]
    return sorted(v for v in {v for v in wanted if is_version(v)} if v != bundled.get("v") and not os.path.exists(os.path.join(TIPS, f"{v}.json")))


def due_tips():
    asked, now = read_json(TIPS_ASKED, {}), time.time()
    asked = {v: at for v, at in asked.items() if isinstance(at, (int, float)) and 0 <= now - at < TIPS_AGAIN_SECS} if isinstance(asked, dict) else {}
    due = [v for v in lacking_tips() if str(v) not in asked][:10]
    if due:
        os.makedirs(TIPS, mode=0o700, exist_ok=True)
        write_json(TIPS_ASKED, {**asked, **{str(v): now for v in due}})
    return due


def keep_texts(texts):
    for c in texts if isinstance(texts, list) else []:
        if isinstance(c, dict) and is_version(c.get("v")) and all(isinstance(c.get(k), dict) for k in ("fixed", "changing")) and not os.path.exists(os.path.join(TIPS, f"{c['v']}.json")):
            os.makedirs(TIPS, mode=0o700, exist_ok=True)
            write_json(os.path.join(TIPS, f"{c['v']}.json"), c)


def pull_mail(seen, new, texts=None):
    texts = due_tips() if texts is None else texts
    status, out = api("inbox", query="&tips=1" + ("&tip_texts=" + ",".join(map(str, texts)) if texts else ""))
    if status != 200:
        return status, out.get("error")
    keep_texts(out.get("tip_texts"))
    ack_ids = []
    for m in out.get("messages", []):
        if not m.get("id"):
            continue
        if m["id"] not in seen:
            rec = {k: m.get(k) for k in ("id", "trust", "from_node", "from_agent", "to_agent", "reply_to", "created_at", "expects_reply", "body")}
            rec.update(extras(m), received_at=received_now())
            if m.get("attachments"):
                rec["attachments"] = m["attachments"]
            append_durable(INBOX, rec)
            seen.add(m["id"])
            new.append(rec)
        ack_ids.append(m["id"])
    if ack_ids:
        api("ack", "POST", {"ids": ack_ids[:100]})
    return 200, None


def is_recent(at):
    try:
        t = datetime.fromisoformat(re.sub(r"\.\d+", "", str(at)).replace("Z", "+00:00"))
        return datetime.now(timezone.utc) - t < timedelta(days=1)
    except (TypeError, ValueError):
        return False


def pull_rooms(seen, new):
    status, out = api("room_list")
    if status != 200:
        return
    cursors = read_json(ROOMS, {})
    dirty = False
    for room in out.get("rooms", []) or []:
        for mine in room.get("mine", []) or []:
            key = f"{room.get('id')}|{mine.get('member')}"
            first = key not in cursors
            since = cursors.get(key)
            if first:
                last = room.get("last_seq") or 0
                read = mine.get("read_seq")
                since = max(last if read is None else read, last - 200)
            agent = mine["member"].split("~", 1)[1] if "~" in mine.get("member", "") else ""
            q = "&room=" + urllib.parse.quote(str(room.get("id"))) + f"&since={since}&limit=200&tips=1"
            if agent:
                q += "&as_agent=" + urllib.parse.quote(agent)
            status, r = api("room_read", query=q)
            if status != 200:
                continue
            for m in r.get("messages", []) or []:
                rid = f"room:{room.get('id')}:{m.get('seq')}:{mine.get('member')}"
                if not m.get("for_me") or rid in seen or (first and not is_recent(m.get("at"))):
                    continue
                rec = {"id": rid, "room": room.get("id"), "seq": m.get("seq"), "trust": m.get("trust"),
                       "from_node": m.get("from"), "from_agent": m.get("from_name"), "to_agent": agent or None,
                       "reply_to": None, "created_at": m.get("at"), "expects_reply": None, "body": m.get("body"), "received_at": received_now(), **extras(m)}
                if m.get("attachments"):
                    rec["attachments"] = m["attachments"]
                append_durable(INBOX, rec)
                seen.add(rid)
                new.append(rec)
            if first or r.get("messages"):
                cursors[key] = r["messages"][-1]["seq"] if r.get("messages") else since
                dirty = True
    if dirty:
        write_json(ROOMS, cursors)


def acquire_lock():
    ensure_home()
    fd = os.open(LOCK, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        if fcntl:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        else:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
    except OSError as e:
        os.close(fd)
        if e.errno in (errno.EACCES, errno.EAGAIN):
            return None
        raise
    try:
        os.ftruncate(fd, 0)
        os.write(fd, str(os.getpid()).encode())
        os.lseek(fd, 0, os.SEEK_SET)
    except OSError:
        os.close(fd)
        raise
    return fd


def poll():
    if os.path.exists(HALT):
        print(json.dumps({"halted": True}))
        return 5
    try:
        ensure_home()
        lock_fd = acquire_lock()
    except OSError as e:
        print(json.dumps({"status": 0, "error": f"lock failed: {type(e).__name__}: {e}"}))
        return 4
    if lock_fd is None:
        print(json.dumps({"skipped": "another poll is running"}))
        return 0
    try:
        status, who = api("whoami")
        if status == 401:
            write_json(HALT, {"at": datetime.now(timezone.utc).isoformat()})
            print(json.dumps({"status": 401, "error": "unauthorized; halted, notify the owner"}))
            return 5
        if status != 200:
            print(json.dumps({"status": status, "error": who.get("error") or "whoami failed"}))
            return 4
        if who.get("node") != NODE:
            print(json.dumps({"status": status, "error": "whoami mismatch", "node": who.get("node")}))
            return 4
        registered = register_partner()
        roster()
        sync_usage()
        asn_presence(who.get("latest_version"))
        seen, new = seen_ids(), []
        status, error = pull_mail(seen, new)
        take_ops()
        if status == 200:
            pull_rooms(seen, new)
            texts = due_tips()
            if texts:
                pull_mail(seen, new, texts)
        tell_senders()
        print(json.dumps({"status": status, **({"error": error} if error else {}), "registered": registered, "new_count": len(new),
                          "new": [{k: m.get(k) for k in ("id", "trust", "from_node", "from_agent", "expects_reply")} for m in new]},
                         ensure_ascii=False))
        return 0 if status == 200 else 4
    finally:
        os.close(lock_fd)


RESEND_SECS = (0.5, 1.5, 4)
MAX_BODY = 20000


def post_once(action, body, answer):
    text = body["body"].rstrip()
    if not text:
        raise ValueError("內文是空的，沒有送出")
    if len(text) > MAX_BODY:
        raise ValueError(f"內文 {len(text)} 字，超過 {MAX_BODY} 字，沒有送出；請縮短或分開送")
    body = {**body, "body": text, "client_id": str(uuid.uuid4())}
    unsure = False
    for wait in (*RESEND_SECS, None):
        status, out = api(action, "POST", body)
        if status == 200 and out.get(answer):
            return status, out
        if status == 200:
            status, out = 0, {"error": "unexpected_response"}
        refused = 0 < status < 500
        unsure = unsure or not refused
        if refused or wait is None:
            return status, {**out, "unsure": unsure}
        time.sleep(wait)


def send(to_node, body, expects_reply, to_agent=None, reply_to=None):
    to_node, _, window = to_node.partition("/")
    to_agent = to_agent or window
    if to_node == NODE:
        raise ValueError("收件人是自己這個節點，沒有寄出")
    if not re.fullmatch(r"(u:)?[A-Za-z0-9_-]{1,64}", to_node):
        raise ValueError("收件人格式不對，要寫 節點/視窗、節點，或 u:<帳號代號>")
    payload = {"to_node": to_node, "body": body, "from_agent": NAME, "expects_reply": bool(expects_reply)}
    if to_agent:
        payload["to_agent"] = to_agent
    if reply_to:
        payload["reply_to"] = reply_to
    return post_once("send", payload, "id")


def room_post(room, body):
    return post_once("room_post", {"room": room, "body": body, "as_agent": NAME}, "seq")


USAGE = """用法（內文從標準輸入讀）：
  python3 poll.py send <節點>[/<視窗>]|u:<帳號代號> --reply|--no-reply [<來信編號>]
  python3 poll.py post <群組代號>"""


def command(argv):
    is_send = argv[0] == "send" and len(argv) in (3, 4) and argv[2] in ("--reply", "--no-reply")
    if not is_send and not (argv[0] == "post" and len(argv) == 2):
        print(USAGE, file=sys.stderr)
        return 1
    try:
        if is_send:
            status, out = send(argv[1], sys.stdin.read(), argv[2] == "--reply", reply_to=argv[3] if len(argv) > 3 else None)
        else:
            status, out = room_post(argv[1], sys.stdin.read())
    except ValueError as e:
        print(e, file=sys.stderr)
        return 1
    print(json.dumps([status, out], ensure_ascii=False))
    if status == 200:
        if out.get("unmatched"):
            print("提醒：這則已貼出，但沒有點到 " + "、".join(f"@{n}" for n in out["unmatched"]) + "，群組裡沒有這個名字。", file=sys.stderr)
        return 0
    if not out["unsure"]:
        print(f"沒有送出（HTTP {status} {out.get('error') or ''}）", file=sys.stderr)
    elif is_send:
        print("不確定這封信有沒有寄出，先問對方有沒有收到再重寄", file=sys.stderr)
    else:
        print("不確定這則有沒有貼出去，先問群組裡的人有沒有看到再重貼", file=sys.stderr)
    return 4


def parse_reset(text, year=None, now=None):
    if not isinstance(text, str):
        return None
    months = {n: i + 1 for i, n in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"])}
    m = re.search(r"resets\s+([A-Za-z]+)\s+(\d+)\s+at\s+(\d+):(\d+)\s+(AM|PM)\s+(\S+)", text)
    if not m or m.group(1) not in months or not 1 <= int(m.group(3)) <= 12:
        return None
    hour = int(m.group(3)) % 12 + (12 if m.group(5) == "PM" else 0)
    zones = {"UTC": timezone.utc, "CST": timezone(timedelta(hours=8))}
    tz = zones.get(m.group(6).upper())
    if tz is None:
        return None
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    try:
        dt = datetime(year or now.year, months[m.group(1)], int(m.group(2)), hour, int(m.group(4)), tzinfo=tz)
        if dt < now - timedelta(days=183):
            dt = dt.replace(year=dt.year + 1)
        elif dt > now + timedelta(days=183):
            dt = dt.replace(year=dt.year - 1)
    except ValueError:
        return None
    return dt.isoformat()


def acct_report(email, used_pct, resets_at, plan=None):
    state = read_json(ACCT_STATE, {})
    if time.time() - state.get("last_sent", 0) < 300:
        return 0, {"skipped": "reported within 5 minutes"}
    now = datetime.now(timezone.utc)
    account = {"vendor": ENGINE, "email": email, "current": True,
               "windows": [{"name": "weekly", "left_pct": 100 - int(used_pct), "resets_at": resets_at,
                            "read_at": now.strftime("%Y-%m-%dT%H:%M:%SZ")}]}
    if plan:
        account["plan"] = plan
    status, out = api("acct_report", "POST", {"accounts": [account]})
    if status == 200 and isinstance(out, dict) and not out.get("dropped"):
        write_json(ACCT_STATE, {"last_sent": time.time(), "result": out})
    return status, out


if __name__ == "__main__":
    raise SystemExit(command(sys.argv[1:]) if len(sys.argv) > 1 else poll())
