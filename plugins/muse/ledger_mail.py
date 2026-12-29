import json
import os
import re
import secrets
import sys
from datetime import datetime, timezone

import ledger_files as files

PAGE = 100
PAGES = 50
HISTORY = 200
DAY_MS = 86400000
SWEEP_MS = 15 * 60000
REMOVED_MS = 3600000
REMOVED_GAP_MS = 360000
REMOVED_TIMES = 10
UUID = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.I)
GAVE_UP = "交出去四次都沒有做完，不再重試"
TROUBLE = {
    "taken": "這封信已被認領（含自己先前認領）",
    "wait": "剛才沒做成，還沒到可以再試的時間",
    "spent": "已經試了四次都沒做完，不再交出來",
    "settled": "這封信已處理過",
    "no_message": "找不到這封信",
    "not_member": "已經不在這個對話裡",
    "not_holder": "這封信正被認領，要帶認領時給的 token",
}
MAIL_FIELDS = ("id", "trust", "from_node", "from_agent", "to_agent",
               "reply_to", "created_at", "expects_reply", "body")
EXTRA_FIELDS = ("sender_display", "sender_device", "sender_engine", "kind",
                "from_owner", "voice", "from_label", "from_display_label",
                "tips")


class Trouble(Exception):
    pass


class Offline(Exception):
    def __init__(self, status, answer=None):
        super().__init__(f"HTTP {status}")
        self.status = status
        self.answer = answer


def trouble_of(code):
    return TROUBLE.get(code, f"本機帳本記不進去（{code}）")


def window_of(label):
    return label.split("~", 1)[1] if label and "~" in label else ""


def room_sender(message):
    label = message.get("from_display_label")
    if isinstance(label, str) and label.strip():
        return label
    return message.get("from_name")


def mail_of(letter):
    msg, seq, room = letter["msg"], letter["seq"], letter["room"]
    label = letter["label"]
    given = {**msg, **letter["own"], **(letter["own"].get("letter") or {})}
    if letter["kind"] == "pair":
        own = letter["own"].get("letter") or {}
        known = {"from_node": msg.get("from_node"), "to_agent": label,
                 "from_agent": msg.get("from_name"),
                 "trust": msg.get("trust"), **own}
        legacy = msg.get("legacy_id")
        known["id"] = (legacy if isinstance(legacy, str)
                       and UUID.fullmatch(legacy)
                       else f"room:{room}:{seq}:{letter['member']}")
        known["created_at"] = msg.get("at")
        known["expects_reply"] = msg.get("expects_reply")
        known["body"] = msg["body"]
        mail = {key: known.get(key) for key in MAIL_FIELDS}
    else:
        mail = {"id": f"room:{room}:{seq}:{label or letter['member']}",
                "room": room, "seq": seq, "trust": msg.get("trust"),
                "from_node": msg.get("from"),
                "from_agent": room_sender(msg),
                "to_agent": window_of(label) or None, "reply_to": None,
                "created_at": msg.get("at"), "expects_reply": None,
                "body": msg["body"]}
    if msg.get("attachments"):
        mail["attachments"] = msg["attachments"]
    mail.update({key: given[key] for key in EXTRA_FIELDS
                 if given.get(key) is not None})
    return mail


def ledger_at(home):
    ledger = files.Ledger(home)
    return ledger if ledger.used() else None


def letters_of(ledger, include_done=False, now=None):
    got = files.ledger_mailbox(ledger, now or files.now_ms(), include_done)
    if "error" in got:
        raise OSError(f"本機帳本讀不到（{got['error']}）")
    for room, why in got["broken"].items():
        files.note(f"對話 {room} 讀不到：{why}")
    return [(mail_of(letter), letter) for letter in got["letters"]]


def settled_ids(ledger):
    try:
        return {mail["id"] for mail, letter in letters_of(ledger, True)
                if letter["phase"] in ("done", "failed")}
    except OSError as exc:
        files.note(str(exc))
        return set()


def claim_letter(ledger, letter, now=None):
    token = secrets.token_hex(16)
    got = files.ledger_take(ledger, letter["room"], letter["member"],
                            letter["seq"], token, now or files.now_ms())
    if "error" in got:
        raise ValueError(trouble_of(got["error"]))
    return token


def mark_letter(ledger, letter, step, now=None, **more):
    got = files.ledger_mark(ledger, letter["room"], letter["member"],
                            {"step": step, "seqs": [letter["seq"]], **more},
                            now or files.now_ms())
    code = got.get("error") or next(
        (why for _, why in got["refused"] if why != "settled"), None)
    if code:
        raise ValueError(trouble_of(code))
    return got


def note_replied(home, mail_id):
    ledger = ledger_at(home)
    for mail, letter in letters_of(ledger, True) if ledger else []:
        if mail["id"] == mail_id:
            mark_letter(ledger, letter, "done", replied=True)
            return True
    return False


def apply_ask(ledger, request, post=None, now=None):
    now = now or files.now_ms()
    room, member = request.get("room"), request.get("member")
    if request.get("op") == "take":
        return files.ledger_take(ledger, room, member, request.get("seq"),
                                 request.get("by"), now)
    if request.get("op") == "mark" and isinstance(request.get("mark"), dict):
        got = files.ledger_mark(ledger, room, member, request["mark"], now)
        if got.get("gave_up") and post:
            tell_gave_up(ledger, post, room, member, got["gave_up"])
        return got
    return {"error": "bad_request"}


def open_book(home, post, listed, cursors, done_ids, unread_only=True):
    book = LedgerMail(home, post, unread_only)
    if listed is None:
        return book.hold()
    if listed.get("dm_rooms") is not True:
        if book.ledger.used():
            book.turned_off()
        return None
    try:
        if not book.open():
            return book.hold() if book.busy else None
        book.failed = book.pull(listed, cursors, done_ids)
        return book
    except (OSError, ValueError, KeyError, TypeError) as exc:
        files.note(f"這一輪沒有做完，還沒收的照舊收信："
                   f"{type(exc).__name__}: {exc}")
        return book.hold()


def seat_cursor(seat):
    cursor = seat.get("cursor") or {}
    return {"read_seq": seat.get("read_seq"),
            "delivered_seq": cursor.get("delivered_seq") or 0,
            "acked_seq": cursor.get("acked_seq") or 0,
            "acked_ahead": cursor.get("acked_ahead") or []}


def whole_views(got):
    shared = {m["seq"]: m for m in got.get("messages") or []}
    return {view["id"]: [{**shared.get(own["seq"], {}), **own}
                         for own in view.get("messages") or []]
            for view in got["views"]}


def pair_seats(seats, page, _starts):
    merged = {s["id"]: s for s in seats}
    merged.update({s["id"]: {**s, "label": s.get("agent")} for s in page})
    return list(merged.values())


def group_seats(seats, page, starts):
    named = {s.get("agent") or "": s for s in page}
    out = []
    for was in seats:
        now = named.get(window_of(was["label"]), {})
        if now and now["id"] != was["id"]:
            starts[now["id"]] = {"read_seq": now.get("read_seq"),
                                 "acked_seq": was.get("acked_seq")}
        out.append({**was, **now, "label": was["label"]})
    return out


def is_recent(at, now):
    try:
        moment = datetime.fromisoformat(
            re.sub(r"\.\d+", "", str(at)).replace("Z", "+00:00"))
    except ValueError:
        return False
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return now - moment.timestamp() * 1000 < DAY_MS


class LedgerMail:
    def __init__(self, home, post, unread_only=True, now=files.now_ms):
        self.ledger = files.Ledger(home)
        self.post = post
        self.unread_only = unread_only
        self.now = now
        self.rooms = {}
        self.refused_rooms = set()
        self.stored = []
        self.failed = None
        self.busy = self.moved = False
        self.times_path = os.path.join(self.ledger.root, "times.json")

    def ask(self, action, body):
        status, out = self.post(action, body)
        if status != 200:
            raise Offline(status, out)
        return out

    def open(self):
        if not self.ledger.open_writer():
            files.note("有別的程式在寫本機帳本，帳本裡的對話留給它收")
            self.busy = True
            return False
        boot = files.ledger_boot(self.ledger)
        if boot.get("error") or boot.get("broken"):
            files.note(f"打開時有問題：{boot}")
        files.make_dir(os.path.join(self.ledger.root, "rooms"))
        return "error" not in boot

    def hold(self):
        if self.times().get("on") is not False:
            for room in self.ledger.rooms():
                if room not in self.refused_rooms:
                    self.rooms.setdefault(room, "held")
        return self if self.rooms else None

    def local(self, act, *args, **more):
        got = act(self.ledger, *args, **more)
        if "error" in got:
            raise Trouble(got["error"])
        return got

    def jobs(self, listed):
        jobs = {}
        for pair in listed.get("pairs") or []:
            key = pair.get("key")
            if not pair.get("room") or not key or files.is_person(key):
                continue
            job = jobs.setdefault(pair["room"], {
                "kind": "pair", "last": 0, "seats": [], "starts": {}})
            job["seats"].append({**pair, "id": key, "label": None})
            job["last"] = max(job["last"], pair.get("last_seq") or 0)
        for room in listed.get("rooms") or []:
            seats = [{"label": m["member"], "read_seq": m.get("read_seq")}
                     for m in room.get("mine") or []
                     if m.get("member") and not m["member"].startswith("~")]
            if seats:
                jobs[room["id"]] = {"kind": "group", "seats": seats,
                                    "last": room.get("last_seq") or 0,
                                    "starts": {}}
        return jobs

    def pull(self, listed, cursors, done_ids):
        jobs = self.jobs(listed)
        times = self.times()
        on_before = times.get("on") is True
        for room in self.ledger.rooms():
            if room not in jobs:
                files.ledger_sync(self.ledger, room, self.now(), members=[])
        failed = None
        for room, job in jobs.items():
            try:
                if job["kind"] == "group":
                    job = self.seat_group(room, cursors, **job)
                written = self.collect(room, **job)
            except Offline as offline:
                if offline.status not in (400, 403, 404, 409):
                    self.rooms[room] = job["kind"]
                    failed = failed or offline
                    continue
                files.note(f"對話 {room} 後台不給讀（{offline}），照舊收")
                self.refused_rooms.add(room)
                continue
            except Trouble as trouble:
                files.note(f"對話 {room} 不能用（{trouble}），照舊收")
                self.refused_rooms.add(room)
                continue
            self.rooms[room] = job["kind"]
            for seat in job["seats"] if job["kind"] == "group" else []:
                key = f"{room}|{seat['label']}"
                cursors[key] = max(cursors.get(key) or 0, written)
        if not on_before:
            self.import_done(done_ids)
        self.upkeep(times)
        for room in self.rooms:
            self.report(room)
        return failed

    def seat_group(self, room, cursors, kind, last, seats, starts):
        had = files.ledger_seats(self.ledger, room)
        known = {s["label"]: s for s in had.get("seats") or []}
        kept = [{**known[s["label"]], **s} for s in seats
                if s["label"] in known]
        fresh = []
        for seat in (s for s in seats if s["label"] not in known):
            start = cursors.get(f"{room}|{seat['label']}")
            first = start is None
            if first:
                read = seat["read_seq"] if self.unread_only else 0
                start = max(last if read is None else read, last - HISTORY)
            fresh.append({**seat, "first": first and self.unread_only,
                          "acked_seq": min(start, last)})
        if not fresh:
            return {"kind": kind, "last": last, "seats": kept, "starts": {}}
        page, old = self.recent_from(room, min(s["acked_seq"] for s in fresh),
                                     any(s["first"] for s in fresh))
        for seat in page["seats"]:
            mine = next((s for s in fresh if window_of(s["label"])
                         == (seat.get("agent") or "")), None)
            if not mine:
                continue
            kept.append({"id": seat["id"], "label": mine["label"],
                         "visible_from_seq": seat.get("visible_from_seq")})
            acked = max(mine["acked_seq"], old if mine["first"] else 0)
            starts[seat["id"]] = {
                "read_seq": mine["read_seq"],
                **({} if had.get("error") == "broken_state"
                   else {"acked_seq": acked})}
        if not kept:
            raise Trouble("後台沒有列出這台的成員")
        return {"kind": kind, "last": page["last_seq"], "seats": kept,
                "starts": starts}

    def recent_from(self, room, since, skip_old):
        while True:
            page = self.read_page(room, since)
            recent = next((m["seq"] for m in page["all"]
                           if is_recent(m.get("at"), self.now())), None)
            if recent is not None:
                return page, recent - 1
            if not skip_old or not page["full"]:
                return page, page["last_seq"]
            since = page["all"][-1]["seq"]

    def collect(self, room, kind, last, seats, starts):
        def sync():
            cursors = {s["id"]: seat_cursor(s) for s in seats
                       if s.get("cursor")} if kind == "pair" else {}
            return self.local(files.ledger_sync, room, self.now(), kind=kind,
                              members=seats, cursors=cursors, starts=starts)

        got = sync()
        for _ in range(PAGES):
            if got["written_seq"] >= last and not got.get("pull"):
                break
            since = got["written_seq"]
            page = self.read_page(room, since)
            seats = (pair_seats if kind == "pair" else group_seats)(
                seats, page["seats"], starts)
            sync()
            last = page["last_seq"]
            got = self.put(room, since, page)
        missing = got["missing"]
        for _ in range(PAGES):
            if not missing:
                break
            member, ranges = next(iter(missing.items()))
            since = ranges[0][0] - 1
            after = self.put(room, since, self.read_page(room, since),
                             member)["missing"]
            if after == missing:
                raise Trouble("補拉之後還是缺")
            missing = after
        return got["written_seq"]

    def read_page(self, room, since):
        got = self.ask("room_read", {"room": room, "since": since,
                                     "limit": PAGE, "by_node": True,
                                     "tips": 1})
        if not isinstance(got.get("views"), list):
            raise Trouble("後台還不能照節點讀")
        for seat in got.get("skipped") or []:
            files.note(f"對話 {room} 的 {seat.get('id')} 這次沒讀到："
                       f"{seat.get('error')}")
        seats = [{k: v for k, v in view.items() if k != "messages"}
                 for view in got["views"]]
        return {"last_seq": got["last_seq"], "full": got.get("full") is True,
                "all": got.get("messages") or [], "seats": seats,
                "views": whole_views(got)}

    def put(self, room, since, page, fill=None):
        seen_from = min([since] + [s.get("visible_from_seq") or 0
                                   for s in page["seats"]])
        views = page["views"]
        batch = {"since": since, "seen_from": seen_from, "views": views,
                 "last_seq": page["last_seq"], "full": page["full"]}
        if fill:
            batch.update(fill=fill, views={fill: views.get(fill) or []})
        got = self.local(files.ledger_accept, room, batch)
        self.stored += [(room, member, seq)
                        for member, seqs in got["woken"].items()
                        for seq in seqs]
        return got

    def report(self, room):
        kind = self.rooms[room]
        for _ in range(PAGES):
            got = files.ledger_report(self.ledger, room)
            if "error" in got:
                files.note(f"對話 {room} 算不出要回報什麼：{got['error']}")
                return
            sent = {}
            for member, owe in got["members"].items():
                label = owe["label"]
                agent = label if kind == "pair" else window_of(label)
                if member.startswith("p:") and not agent:
                    files.note(f"對話 {room} 還不知道 {member} 的視窗名，先不回報")
                    continue
                seat = {"room": room, **({"as_agent": agent} if agent else {})}
                try:
                    self.tell(kind, seat, owe)
                    sent[member] = owe
                except Offline as offline:
                    files.note(f"對話 {room} 回報失敗：{offline}")
            if sent:
                files.ledger_reported(self.ledger, room, sent)
            if not any(owe["more"] for owe in sent.values()):
                return

    def tell(self, kind, seat, owe):
        delivered, upto, read = owe["delivered"], owe["upto"], owe["read"]
        if (kind == "pair" and delivered is not None
                and (upto is None or upto < delivered)):
            self.ask("room_delivered", {**seat, "upto": delivered})
        if read is not None:
            self.ask("room_read", {**seat, "since": read - 1, "limit": 1,
                                   "mark": True})
        if kind == "pair" and (upto is not None or owe["seqs"]):
            self.ask("room_ack", {**seat, "seqs": owe["seqs"],
                                  **({} if upto is None else {"upto": upto})})

    def import_done(self, done_ids):
        for mail, letter in letters_of(self.ledger, now=self.now()):
            if mail["id"] in done_ids:
                mark_letter(self.ledger, letter, "done", self.now(),
                            by="import")

    def new_mails(self):
        fresh = set(self.stored)
        return [mail for mail, letter in letters_of(self.ledger,
                                                    now=self.now())
                if (letter["room"], letter["member"], letter["seq"]) in fresh]

    def times(self):
        try:
            return json.loads(files.read_text(self.times_path) or "{}")
        except (OSError, ValueError):
            return {}

    def save_times(self, times):
        files.replace_file(self.times_path, json.dumps(times))

    def turned_off(self):
        times = self.times()
        if times.get("on"):
            self.save_times({**times, "on": False})

    def upkeep(self, times):
        now = self.now()
        due = {"on": True, "sweep": times.get("sweep", 0),
               "trim": times.get("trim", 0)}
        if now >= due["sweep"]:
            due["sweep"] = now + SWEEP_MS
            over = files.ledger_sweep(self.ledger, now)
            for room, members in over.get("rooms", {}).items():
                for member, seqs in members.items():
                    tell_gave_up(self.ledger, self.post, room, member, seqs)
        if now >= due["trim"]:
            due["trim"] = now + DAY_MS
            for room in self.ledger.rooms():
                got = files.ledger_trim(self.ledger, room, now)
                if got.get("error") or got.get("lagging"):
                    files.note(f"對話 {room} 切檔：{got}")
            files.ledger_purge(self.ledger, now)
        if due != times:
            self.save_times(due)

    def refused(self):
        if not self.ledger.rooms():
            return
        times, now = self.times(), self.now()
        count = times.get("refused") or {"since": now, "times": 0}
        if count.get("unknown") or now - count.get("at", 0) < REMOVED_GAP_MS:
            return
        status, got = self.post("whoami", None)
        paused = status == 401 and got.get("code") == "tenant_inactive"
        if status == 200 or paused:
            self.save_times({k: v for k, v in times.items()
                             if k != "refused"})
            return
        if status != 401:
            return
        reason = got.get("reason")
        count = {**count, "at": now, "times": count["times"] + 1,
                 **({"unknown": True} if reason == "unknown" else {})}
        self.save_times({**times, "refused": count})
        if reason == "unknown":
            files.note("後台不認得這把金鑰，沒有說這台被撤銷，本機的信留著")
            return
        if (reason != "revoked" and (count["times"] < REMOVED_TIMES
                                     or now - count["since"] < REMOVED_MS)):
            return
        if self.ledger.open_writer():
            got = files.ledger_wipe(self.ledger)
            files.note("這台已被移除，本機帳本裡的信已清掉" if got.get("ok")
                       else f"這台已被移除，但信沒有清乾淨：{got}")


def tell_gave_up(ledger, post, room, member, seqs):
    files.note(f"對話 {room} 第 {seqs} 號{GAVE_UP}")
    for mail, letter in letters_of(ledger, True):
        if (letter["kind"] != "pair" or letter["room"] != room
                or letter["member"] != member or letter["seq"] not in seqs
                or (letter["own"].get("letter") or {}).get("kind")):
            continue
        body = f"[收發室] 轉交給 {mail['to_agent'] or ''} 失敗：{GAVE_UP}"
        status, _ = post("send", {
            "to_node": mail["from_node"], "body": body,
            "reply_to": mail["id"], "expects_reply": False,
            **({"to_agent": mail["from_agent"]} if mail["from_agent"] else {}),
            **({"from_agent": mail["to_agent"]} if mail["to_agent"] else {})})
        if status != 200:
            print(f"[ledger] 失敗通知沒有寄出：HTTP {status}", file=sys.stderr)
