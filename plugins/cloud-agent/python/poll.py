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
DONE = os.path.join(HOME, "done.jsonl")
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
ASN_VERSION = "0.4.25"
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


MUST_HAVE = {"send":["id","string"],"room_post":["seq","count"],"list":["members","list"],"room_list":["rooms","list"],"room_read":["messages","list"],"inbox":["messages","list"],"inbox_peek":["messages","list"]}
SHAPE = {"string": lambda v: isinstance(v, str), "count": lambda v: type(v) is int and v >= 0, "list": lambda v: isinstance(v, list)}


def from_backend(action, out):
    if action not in MUST_HAVE:
        return True
    key, shape = MUST_HAVE[action]
    return SHAPE[shape](out.get(key))


def api(action, method="GET", body=None, query=""):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        f"{BASE}?action={action}{query}", data=data, method=method,
        headers={"x-relay-key": relay_key(), "User-Agent": "asn-client/1", **({"content-type": "application/json"} if data else {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            out = json.loads(res.read() or b"{}")
            if not isinstance(out, dict):
                return 0, {"error": "non_object_response"}
            return (res.status, out) if from_backend(action, out) else (0, {"error": "non_asn_response"})
    except urllib.error.HTTPError as e:
        try:
            out = json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {"error": "non_json_response"}
        except (http.client.HTTPException, OSError) as read_error:
            return e.code, {"error": type(read_error).__name__}
        if not isinstance(out, dict):
            return e.code, {"error": "non_object_response"}
        return e.code, {**out, "error": PAUSED} if e.code == 401 and out.get("error") == "unauthorized" and out.get("code") == PAUSED else out
    except (urllib.error.URLError, TimeoutError, OSError, ValueError, http.client.HTTPException) as e:
        return 0, {"error": type(e).__name__}


PAUSED = "tenant_inactive"
PAUSED_TEXT = "這個帳號目前停用中，恢復後會自己接上，不用重新申請"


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
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            if hasattr(os, "fchmod"):
                try:
                    os.fchmod(f.fileno(), 0o600)
                except OSError:
                    pass
            json.dump(value, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
    except OSError:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise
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
        size = os.fstat(fd).st_size
        prefix = ""
        if size > 0:
            os.lseek(fd, -1, os.SEEK_END)
            if os.read(fd, 1) != b"\n":
                prefix = "\n"
        data = memoryview((prefix + json.dumps(record, ensure_ascii=False) + "\n").encode())
        try:
            while data:
                data = data[os.write(fd, data):]
            os.fsync(fd)
        except OSError:
            os.ftruncate(fd, size)
            raise
    finally:
        os.close(fd)


def seen_ids(path=INBOX):
    out = set()
    bad = 0
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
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
        print(f"seen_ids: skipped {bad} bad line(s) in {os.path.basename(path)}", file=sys.stderr)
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
            body["inbox_hold_count"] = sum(1 for m in kept_mails() if not m.get("room") and received_ms(m) >= limit["at"])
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


def tell_senders(arrived=()):
    now_ms = time.time() * 1000
    limit = limit_now(now_ms)
    if not limit:
        return
    done, told = {d.get("id") for d in read_lines(DONE)} | handled_here(), {t.get("key") for t in read_lines(TOLD)}
    for m in kept_mails():
        key = json.dumps([NAME, limit["at"], m.get("from_node"), m.get("from_agent")], ensure_ascii=False, separators=(",", ":"))
        if m.get("room") or m.get("expects_reply") is not True or m.get("id") in done or key in told or (m.get("id") not in arrived and received_ms(m) < limit["at"] - 600_000):
            continue
        try:
            status, out = send(m.get("from_node") or "", limit_notice(limit, now_ms), False, m.get("from_agent"), m["id"])
        except ValueError as exc:
            status, out = 400, {"error": str(exc)}
        if status in (401, 408, 425, 429):
            break
        if status == 200 or out.get("unsure") or 400 <= status < 500:
            told.add(key)
            append_durable(TOLD, {"key": key})
        if status != 200:
            print(f"額度用完的通知沒有寄出：HTTP {status}", file=sys.stderr)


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
    else:
        print(f"用量沒有回報成功：HTTP {status}", file=sys.stderr)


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


EXTRAS = ("sender_display", "sender_device", "sender_engine", "kind", "from_owner", "voice", "from_label", "from_display_label", "tips")


def extras(m):
    return {k: m[k] for k in EXTRAS if m.get(k) is not None}


def is_version(v):
    return type(v) is int and v > 0


def lacking_tips():
    bundled, done = read_json(BUNDLED_TIPS, {}), {d.get("id") for d in read_lines(DONE)}
    wanted = [m["tips"].get("v") for m in kept_mails() if m.get("id") not in done and isinstance(m.get("tips"), dict)]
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


HIDDEN_IN_NAMES = re.compile("(\U0001f3f4[\U000e0020-\U000e007e]{1,6}\U000e007f)|[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb\U000e0000-\U000e007f]")


def name_text(value):
    if not isinstance(value, str):
        return None
    shown = re.sub(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", " ", HIDDEN_IN_NAMES.sub(lambda m: m[1] or "", value))
    return " ".join(shown.split())[:200]


def clean_names(mail):
    return {k: name_text(v) if k in ("from_node", "from_agent") else v for k, v in mail.items()}


def ledger_module():
    import ledger_mail
    return ledger_mail


def post(action, body):
    return api(action, "GET" if body is None else "POST", body)


def ledger_used():
    return os.path.isdir(os.path.join(HOME, "ledger", "rooms"))


def pull_ledger(listed, seen, new):
    if (listed or {}).get("dm_rooms") is not True and not ledger_used():
        return None
    cursors = read_json(ROOMS, {})
    before = dict(cursors)
    for room in (listed or {}).get("rooms") or []:
        for mine in room.get("mine") or []:
            if f"{room.get('id')}|{mine.get('member')}" not in cursors:
                take_old_cursor(cursors, room, mine.get("member") or "")
    try:
        book = ledger_module().open_book(HOME, post, listed, cursors, seen_ids(DONE))
    except ImportError as exc:
        print(f"本機帳本打不開，照舊收信：{exc}", file=sys.stderr)
        return None
    if book:
        new.extend(m for m in book.new_mails() if m["id"] not in seen)
    if cursors != before:
        write_json(ROOMS, cursors)
    return book


def handled_here():
    if not ledger_used():
        return set()
    try:
        return ledger_module().settled_ids(ledger_module().ledger_at(HOME))
    except ImportError as exc:
        print(f"本機帳本讀不到：{exc}", file=sys.stderr)
        return set()


def ledger_mails():
    if not ledger_used():
        return []
    try:
        module = ledger_module()
        return [mail for mail, _ in module.letters_of(module.ledger_at(HOME))]
    except (ImportError, OSError) as exc:
        print(f"本機帳本讀不到：{exc}", file=sys.stderr)
        return []


def kept_mails():
    return [*{m.get("id"): m for m in [*ledger_mails(), *read_lines(INBOX)]}.values()]


def pull_mail(seen, new, book=None, texts=None):
    texts = due_tips() if texts is None else texts
    status, out = api("inbox", query="&tips=1" + ("&tip_texts=" + ",".join(map(str, texts)) if texts else ""))
    if status != 200:
        return status, out.get("error")
    keep_texts(out.get("tip_texts"))
    ack_ids = []
    handled = handled_here()
    for m in out.get("messages", []):
        if not m.get("id") or (book and m.get("room") in book.rooms):
            continue
        if m["id"] not in seen and m["id"] not in handled:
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


def room_sender(message):
    label = message.get("from_display_label")
    if isinstance(label, str) and label.strip():
        return label
    return message.get("from_name")


def is_recent(at):
    try:
        t = datetime.fromisoformat(re.sub(r"\.\d+", "", str(at)).replace("Z", "+00:00"))
        return datetime.now(timezone.utc) - t < timedelta(days=1)
    except (TypeError, ValueError):
        return False


def take_old_cursor(cursors, room, member):
    lead = f"{room.get('id')}|{member.split('~', 1)[0]}~"
    listed = {f"{room.get('id')}|{m.get('member')}" for m in room.get("mine", []) or []}
    mine = [k for k in cursors if k.startswith(lead) and k not in listed] if "~" in member else []
    if mine:
        cursors[f"{room.get('id')}|{member}"] = max(cursors.pop(k) for k in mine)
    return bool(mine)


def pull_rooms(seen, new, book=None, out=None):
    if out is None:
        status, out = api("room_list")
        if status in (403, 404):
            return book, None
        if status != 200:
            return book, (status, out.get("error") or "room_list failed")
        book = pull_ledger(out, seen, new)
    cursors = read_json(ROOMS, {})
    handled = handled_here()
    dirty = False
    for room in out.get("rooms", []) or []:
        if book and room.get("id") in book.rooms:
            continue
        for mine in room.get("mine", []) or []:
            key = f"{room.get('id')}|{mine.get('member')}"
            if key not in cursors and take_old_cursor(cursors, room, mine.get("member") or ""):
                dirty = True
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
                if status == 0 and r.get("error") == "non_asn_response":
                    if dirty:
                        write_json(ROOMS, cursors)
                    return book, (status, r.get("error") or "room_read failed")
                continue
            for m in r.get("messages", []) or []:
                rid = f"room:{room.get('id')}:{m.get('seq')}:{mine.get('member')}"
                if not m.get("for_me") or rid in seen or rid in handled or (first and not is_recent(m.get("at"))):
                    continue
                rec = {"id": rid, "room": room.get("id"), "seq": m.get("seq"), "trust": m.get("trust"),
                       "from_node": m.get("from"), "from_agent": room_sender(m), "to_agent": agent or None,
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
    return book, None


def check_removed():
    if not ledger_used():
        return
    try:
        ledger_module().LedgerMail(HOME, post).refused()
    except (ImportError, OSError) as exc:
        print(f"本機帳本沒有清：{exc}", file=sys.stderr)


def answer_ask():
    try:
        got = ledger_module().apply_ask(ledger_module().ledger_at(HOME), json.load(sys.stdin), post)
    except (ImportError, OSError, ValueError, AttributeError) as exc:
        got = {"error": type(exc).__name__}
    print(json.dumps(got, ensure_ascii=False))
    return 0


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
        check_removed()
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
        if status == 401 and who.get("error") == PAUSED:
            print(json.dumps({"status": 401, "error": PAUSED, "note": PAUSED_TEXT}, ensure_ascii=False))
            return 4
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
        new = []
        try:
            seen = seen_ids()
            listed = book = missed = None
            if ledger_used():
                asked, listed = api("room_list")
                missed = None if asked in (200, 403, 404) else asked
                listed = listed if asked == 200 else None
                if asked == 200 or missed is not None:
                    book = pull_ledger(listed, seen, new)
            status, error = pull_mail(seen, new, book)
            take_ops()
            if status == 200 and missed is not None:
                status, error = missed, "room_list failed"
            elif status == 200:
                book, failed = pull_rooms(seen, new, book, listed)
                if failed:
                    status, error = failed
            if status == 200 and book and book.failed:
                status, error = book.failed.status, "room_read failed"
            texts = due_tips() if status == 200 else []
            if texts:
                pull_mail(seen, new, book, texts)
            tell_senders({m["id"] for m in new})
        except OSError as e:
            status, error = 0, f"inbox write failed: {e.strerror or type(e).__name__}"
        new = list({m["id"]: m for m in new}.values())
        print(json.dumps({"status": status, **({"error": error} if error else {}), **({"note": PAUSED_TEXT} if error == PAUSED else {}), "registered": registered, "new_count": len(new),
                          "new": [clean_names({k: m.get(k) for k in ("id", "trust", "from_node", "from_agent", "expects_reply")}) for m in new]},
                         ensure_ascii=False))
        return 0 if status == 200 else 4
    finally:
        os.close(lock_fd)


RESEND_SECS = (0.5, 1.5, 4)
MAX_BODY = 20000
MAIL_ID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")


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
    if reply_to and not MAIL_ID.fullmatch(reply_to):
        room = reply_to.split(":")[1] if reply_to.startswith("room:") and reply_to.count(":") >= 3 else ""
        if re.fullmatch(r"[A-Za-z0-9_-]{1,32}", room):
            raise ValueError(f"這是群組裡的訊息編號，不是信件編號，沒有寄出；要回在群組裡：echo \"回覆內容\" | python3 poll.py post {room}")
        raise ValueError("來信編號要是信件編號（uuid），沒有寄出")
    if not re.fullmatch(r"(u:)?[A-Za-z0-9_-]{1,64}", to_node):
        raise ValueError("收件人格式不對，要寫 節點/視窗、節點，或 u:<帳號代號>")
    payload = {"to_node": to_node, "body": body, "from_agent": NAME, "expects_reply": bool(expects_reply)}
    if to_agent:
        payload["to_agent"] = to_agent
    if reply_to:
        payload["reply_to"] = reply_to
    status, out = post_once("send", payload, "id")
    if status == 200 and reply_to and ledger_used():
        try:
            ledger_module().note_replied(HOME, reply_to.lower())
        except (ImportError, OSError, ValueError) as exc:
            print(f"信寄出了，但這封來信還沒標成已處理：{exc}", file=sys.stderr)
    return status, out


def room_post(room, body):
    return post_once("room_post", {"room": room, "body": body, "as_agent": NAME}, "seq")


STATUS_MAX_CHARS = 60
LOOKS_SECRET = re.compile(
    r"://[^/\s:@]*:[^/\s@]*@|authorization[\"']?\s*[=:]|\bbearer\s+\S"
    r"|(?:api[_-]?key|token|secret|password|passwd|passphrase|credential|signature)[\w-]{0,40}[\"']?\s*[=:]|key[\"']?\s*="
    r"|(?:^|[^A-Za-z0-9])(?:sk-[\w-]{12}|AIza[\w-]{20}|gh[pousr]_[\w-]{20}|github_pat_\w{20}|xox[abprs]-[A-Za-z0-9-]{10}"
    r"|eyJ[\w-]{15,}\.[\w-]{8,}\.[\w-]{8})", re.IGNORECASE)


def tell_status(text):
    text = re.sub(r"[\s\x00-\x1f\x7f-\x9f]+", " ", text).strip()
    if len(text) > STATUS_MAX_CHARS:
        raise ValueError(f"狀態 {len(text)} 字，超過 {STATUS_MAX_CHARS} 字，請寫短一點")
    if LOOKS_SECRET.search(text):
        raise ValueError("這句話裡有像金鑰或密碼的字，沒有送出；同群組的人都看得到，請改寫")
    saved = read_json(PARTNER, {})
    saved = saved if isinstance(saved, dict) else {}
    if saved.get("node") != NODE or saved.get("name") != NAME or not saved.get("partner_id"):
        raise ValueError("還沒有夥伴編號：先跑一輪 python3 poll.py，登記好再回報")
    return api("partner_status", "POST", {"partner_id": saved["partner_id"], "text": text})


USAGE = """用法（send、post 的內文從標準輸入讀）：
  python3 poll.py send <節點>[/<視窗>]|u:<帳號代號> --reply|--no-reply [<來信編號>]
  python3 poll.py post <群組代號>
  python3 poll.py status "<一句話>"|--clear"""


def status_command(argv):
    if len(argv) != 1 or not argv[0].strip() or (argv[0].startswith("--") and argv[0] != "--clear"):
        print(USAGE, file=sys.stderr)
        return 1
    try:
        status, out = tell_status("" if argv[0] == "--clear" else argv[0])
    except ValueError as e:
        print(e, file=sys.stderr)
        return 1
    print(json.dumps([status, out], ensure_ascii=False))
    if status == 200:
        return 0
    print(f"狀態沒有更新（HTTP {status} {out.get('error') or ''}）", file=sys.stderr)
    return 4


def names_in(out, key):
    names = out.get(key)
    return [n.strip() for n in names if isinstance(n, str) and n.strip()] if isinstance(names, list) else []


def after_notes(out):
    notes = []
    missed, over = names_in(out, "unmatched"), names_in(out, "over_limit")
    if missed:
        notes.append("提醒：這則已貼出，但沒有點到 " + "、".join(f"@{n}" for n in missed) + "，群組裡沒有這個名字。")
    if over:
        notes.append("提醒：一則最多點名 8 位，" + "、".join(over) + " 沒有點到。請再傳一則點他們。")
    quota = out.get("recipient_quota")
    if isinstance(quota, dict) and quota.get("state") == "exhausted":
        notes.append("提醒：這封信已寄出，但對方額度可能不夠、已經停止回應。" + reset_text(quota.get("resets_at")))
    return notes


def reset_text(at):
    try:
        t = datetime.fromisoformat(re.sub(r"\.\d+", "", str(at)).replace("Z", "+00:00")).astimezone(timezone(timedelta(hours=8)))
    except ValueError:
        return ""
    return f"預計台北時間 {t.year}/{t.month}/{t.day} {t:%H:%M:%S} 重置。"


def command(argv):
    if argv == ["ledger"]:
        return answer_ask()
    if argv[0] == "status":
        return status_command(argv[1:])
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
        for note in after_notes(out):
            print(note, file=sys.stderr)
        return 0
    if out.get("error") == PAUSED and not out["unsure"]:
        print("沒有送出：這個帳號目前停用中，恢復後要再送一次", file=sys.stderr)
    elif not out["unsure"]:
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
