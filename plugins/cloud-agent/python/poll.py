#!/usr/bin/env python3
try:
    import fcntl
except ImportError:
    fcntl = None
    import msvcrt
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
from datetime import datetime, timedelta, timezone

HOME = os.environ.get("ASN_CLOUD_HOME") or os.path.expanduser("~/asn-relay")
INBOX = os.path.join(HOME, "inbox.jsonl")
DONE = os.path.join(HOME, "done.jsonl")
ROOMS = os.path.join(HOME, "rooms.json")
HALT = os.path.join(HOME, "recv.halt")
LOCK = os.path.join(HOME, "poll.lock")
PARTNER = os.path.join(HOME, "partner.json")
ACCT_STATE = os.path.join(HOME, "acct_report.json")
NAME = (os.environ.get("ASN_CLOUD_NAMES") or "Agent").split(",")[0].strip()
ENGINE = os.environ.get("ASN_CLOUD_ENGINE") or "agent"
MODEL = os.environ.get("ASN_CLOUD_MODEL") or ""
DETAIL = os.environ.get("ASN_CLOUD_DETAIL") or ""
NODE = os.environ.get("ASN_RELAY_ID") or ""
ASN_VERSION = "0.4.15"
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


def ensure_home():
    os.makedirs(HOME, mode=0o700, exist_ok=True)
    try:
        os.chmod(HOME, 0o700)
    except OSError:
        pass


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
    if os.path.exists(PARTNER):
        return True
    try:
        claim_key = hashlib.sha256(f"{NODE}/{NAME}".encode()).hexdigest()[:32]
        status, out = api("partner_claim", "POST", {"claim_key": claim_key, "engine": ENGINE})
        if status != 200 or not out.get("partner_id"):
            return False
        windows = [{"name": NAME, "partner_id": out["partner_id"], "engine": ENGINE}]
        status, out = api("partner_sync", "POST", {"windows": windows})
        if status != 200 or out.get("dropped") or out.get("refused"):
            return False
    except Exception:
        return False
    write_json(PARTNER, windows[0])
    return True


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


def asn_presence(latest_version=None):
    status, _ = presence()
    body = {"window_name": NAME[:40], "version": ASN_VERSION, "platform": "linux",
            "status": {"busy": "busy", "waiting": "away"}.get(status, "online"),
            "kind": "cloud-agent-python", "caps": {"cloud_presence": 1}}
    latest = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", latest_version or "")
    if latest:
        body["update_state"] = ("available" if tuple(map(int, latest.groups()))
                                > tuple(map(int, ASN_VERSION.split("."))) else "current")
    return api("asn_presence", "POST", body)


def roster():
    status, pres_detail = presence()
    agent = {"name": NAME, "status": status, "cwd_label": "cloud", "engine": ENGINE}
    if MODEL:
        agent["model"] = MODEL[:60]
    detail = "・".join(x for x in (pres_detail, DETAIL) if x)
    if detail:
        agent["detail"] = detail[:80]
    return api("roster", "POST", {"agents": [agent], "platform": "linux"})


def ledger_module():
    import ledger_mail
    return ledger_mail


def post(action, body):
    return api(action, "GET" if body is None else "POST", body)


def ledger_used():
    return os.path.isdir(os.path.join(HOME, "ledger", "rooms"))


def pull_ledger(listed, new):
    if listed.get("dm_rooms") is not True and not ledger_used():
        return None
    cursors = read_json(ROOMS, {})
    before = dict(cursors)
    try:
        book = ledger_module().open_book(HOME, post, listed, cursors, seen_ids(DONE))
    except ImportError as exc:
        print(f"本機帳本打不開，照舊收信：{exc}", file=sys.stderr)
        return None
    if cursors != before:
        write_json(ROOMS, cursors)
    if book:
        new.extend(book.new_mails())
    return book


def handled_here():
    if not ledger_used():
        return set()
    try:
        return ledger_module().settled_ids(ledger_module().ledger_at(HOME))
    except (ImportError, OSError) as exc:
        print(f"本機帳本讀不到：{exc}", file=sys.stderr)
        return set()


def pull_mail(seen, new, book=None):
    status, out = api("inbox")
    if status != 200:
        return status, out.get("error")
    ack_ids = []
    handled = handled_here()
    for m in out.get("messages", []):
        if not m.get("id") or (book and m.get("room") in book.rooms):
            continue
        if m["id"] not in seen and m["id"] not in handled:
            rec = {k: m.get(k) for k in ("id", "trust", "from_node", "from_agent", "to_agent", "reply_to", "created_at", "expects_reply", "body")}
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


def pull_rooms(seen, new, book=None, out=None):
    if out is None:
        status, out = api("room_list")
        if status != 200:
            return None
        book = pull_ledger(out, new)
    cursors = read_json(ROOMS, {})
    handled = handled_here()
    dirty = False
    for room in out.get("rooms", []) or []:
        if book and room.get("id") in book.rooms:
            continue
        for mine in room.get("mine", []) or []:
            key = f"{room.get('id')}|{mine.get('member')}"
            first = key not in cursors
            since = cursors.get(key)
            if first:
                last = room.get("last_seq") or 0
                read = mine.get("read_seq")
                since = max(last if read is None else read, last - 200)
            agent = mine["member"].split("~", 1)[1] if "~" in mine.get("member", "") else ""
            q = "&room=" + urllib.parse.quote(str(room.get("id"))) + f"&since={since}&limit=200"
            if agent:
                q += "&as_agent=" + urllib.parse.quote(agent)
            status, r = api("room_read", query=q)
            if status != 200:
                continue
            for m in r.get("messages", []) or []:
                rid = f"room:{room.get('id')}:{m.get('seq')}:{mine.get('member')}"
                if not m.get("for_me") or rid in seen or rid in handled or (first and not is_recent(m.get("at"))):
                    continue
                rec = {"id": rid, "room": room.get("id"), "seq": m.get("seq"), "trust": m.get("trust"),
                       "from_node": m.get("from"), "from_agent": m.get("from_name"), "to_agent": agent or None,
                       "reply_to": None, "created_at": m.get("at"), "expects_reply": None, "body": m.get("body")}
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
    return book


def check_removed():
    if not ledger_used():
        return
    try:
        ledger_module().LedgerMail(HOME, post).refused()
    except (ImportError, OSError) as exc:
        print(f"本機帳本沒有清：{exc}", file=sys.stderr)


def answer_ask():
    try:
        got = ledger_module().apply_ask(ledger_module().ledger_at(HOME), json.load(sys.stdin))
    except (ImportError, OSError, ValueError, AttributeError) as exc:
        got = {"error": type(exc).__name__}
    print(json.dumps(got, ensure_ascii=False))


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
        asn_presence(who.get("latest_version"))
        seen, new = seen_ids(), []
        listed = book = None
        if ledger_used():
            status, listed = api("room_list")
            listed = listed if status == 200 else None
            book = pull_ledger(listed, new) if listed else None
        status, error = pull_mail(seen, new, book)
        if status == 200:
            book = pull_rooms(seen, new, book, listed)
        if status == 200 and book and book.failed:
            status, error = book.failed.status, "room_read failed"
        print(json.dumps({"status": status, **({"error": error} if error else {}), "registered": registered, "new_count": len(new),
                          "new": [{k: m.get(k) for k in ("id", "trust", "from_node", "from_agent", "expects_reply")} for m in new]},
                         ensure_ascii=False))
        return 0 if status == 200 else 4
    finally:
        os.close(lock_fd)


def send(to_node, body, expects_reply, to_agent=None, reply_to=None):
    if to_node == NODE:
        raise ValueError("refusing to send to own node")
    if not re.fullmatch(r"(u:)?[A-Za-z0-9_-]{1,64}", to_node):
        raise ValueError("bad to_node")
    payload = {"to_node": to_node, "body": body[:20000], "from_agent": NAME, "expects_reply": bool(expects_reply)}
    if to_agent:
        payload["to_agent"] = to_agent
    if reply_to:
        payload["reply_to"] = reply_to
    status, out = api("send", "POST", payload)
    if status == 200 and reply_to and ledger_used():
        try:
            ledger_module().note_replied(HOME, reply_to.lower())
        except (ImportError, OSError, ValueError) as exc:
            print(f"信寄出了，但這封來信還沒標成已處理：{exc}", file=sys.stderr)
    return status, out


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
    if len(sys.argv) > 1 and sys.argv[1] == "send":
        print(json.dumps(send(sys.argv[2], sys.stdin.read(), sys.argv[3] == "--reply",
                              reply_to=sys.argv[4] if len(sys.argv) > 4 else None), ensure_ascii=False))
    elif sys.argv[1:] == ["ledger"]:
        answer_ask()
    else:
        raise SystemExit(poll())
