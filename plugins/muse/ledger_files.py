import copy
import errno
import json
import os
import re
import sys
import time
from datetime import datetime, timezone

try:
    import fcntl
except ImportError:
    fcntl = None
try:
    import msvcrt
except ImportError:
    msvcrt = None

import ledger_rules as rules

WINDOWS = os.name == "nt"
AS_IS = getattr(os, "O_BINARY", 0)
LOCK_RETRY_S = 0.05
told = set()

ROWS = ".jsonl"
ROOM_ID = re.compile(r"[A-Za-z0-9_-]{1,32}")
LEFTOVER = re.compile(r"\.\d+\.tmp$")
STATE = re.compile(r"(.+?)\.(?:state\.json|jsonl)")
MARKS = ("injected", "done", "failed", "replied")


class Refused(Exception):
    def __init__(self, code, **more):
        super().__init__(code)
        self.answer = {"error": code, **more}


def note(text):
    print(f"[ledger] {text}", file=sys.stderr)


def note_once(text):
    if text not in told:
        told.add(text)
        note(text)


def answering(act):
    def run(*args, **more):
        try:
            return act(*args, **more)
        except Refused as refused:
            return refused.answer
        except OSError as exc:
            note(f"{type(exc).__name__} {errno.errorcode.get(exc.errno)}")
            return {"error": "io"}
    return run


def passed(got):
    if "error" in got:
        raise Refused(got["error"],
                      **{k: v for k, v in got.items() if k != "error"})
    return got


def number(value):
    return rules.whole(value) if rules.is_count(value) else 0


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def lines_of(rows):
    return "".join(dump(row) + "\n" for row in rows)


def read_text(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except FileNotFoundError:
        return None


def names_in(folder):
    try:
        return sorted(os.listdir(folder))
    except FileNotFoundError:
        return []


def make_dir(folder):
    os.makedirs(folder, mode=0o700, exist_ok=True)
    os.chmod(folder, 0o700)


def sync_dir(folder):
    try:
        fd = os.open(folder, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except PermissionError:
        if not WINDOWS:
            raise
        note_once("Windows 不能把資料夾寫進磁碟，略過這一步，帳本照常用")


def remove(path):
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass


def write_all(fd, text):
    data = memoryview(text.encode("utf-8", "replace"))
    while data:
        data = data[os.write(fd, data):]
    os.fsync(fd)


def replace_file(path, text):
    draft = f"{path}.{os.getpid()}.tmp"
    fd = os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | AS_IS, 0o600)
    try:
        try:
            write_all(fd, text)
        finally:
            os.close(fd)
    except OSError:
        remove(draft)
        raise
    os.replace(draft, path)
    sync_dir(os.path.dirname(path))


def append_rows(path, rows):
    new = not os.path.exists(path)
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_APPEND | AS_IS, 0o600)
    try:
        torn = ""
        size = os.fstat(fd).st_size
        if size:
            os.lseek(fd, -1, os.SEEK_END)
            torn = "" if os.read(fd, 1) == b"\n" else "\n"
        try:
            write_all(fd, torn + lines_of(rows))
        except OSError:
            os.ftruncate(fd, size)
            raise
    finally:
        os.close(fd)
    if new:
        sync_dir(os.path.dirname(path))


def lock_first_byte(fd, wait):
    while True:
        try:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            return True
        except OSError as exc:
            if exc.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                raise
        if not wait:
            return False
        time.sleep(LOCK_RETRY_S)


def lock_on_windows(path, wait):
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        held = lock_first_byte(fd, wait)
    except BaseException:
        os.close(fd)
        raise
    if held:
        return fd
    os.close(fd)
    return None


def lock_file(path, shared=False, wait=True):
    if fcntl is None and msvcrt is not None:
        return lock_on_windows(path, wait)
    if fcntl is None:
        raise Refused("lock_unsupported")
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    kind = fcntl.LOCK_SH if shared else fcntl.LOCK_EX
    try:
        fcntl.flock(fd, kind if wait else kind | fcntl.LOCK_NB)
    except OSError as exc:
        os.close(fd)
        if not wait and exc.errno in (errno.EACCES, errno.EAGAIN):
            return None
        if exc.errno in (errno.ENOSYS, errno.ENOLCK, errno.EOPNOTSUPP):
            raise Refused("lock_unsupported") from exc
        raise
    return fd


def started_at(pid):
    text = read_text(f"/proc/{pid}/stat")
    return text.rsplit(") ", 1)[-1].split(" ")[19] if text else None


def runs_on_windows(pid):
    import ctypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = ctypes.c_void_p
    kernel.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    handle = kernel.OpenProcess(0x1000, False, int(pid))
    if not handle:
        return ctypes.get_last_error() == 5
    try:
        code = ctypes.c_ulong()
        known = kernel.GetExitCodeProcess(handle, ctypes.byref(code))
        return not known or code.value == 259
    finally:
        kernel.CloseHandle(handle)


def node_writer_lives(root):
    try:
        with open(os.path.join(root, "node.writer.pid"), encoding="utf-8") as f:
            at = json.load(f)
        if WINDOWS:
            return runs_on_windows(at["pid"])
        os.kill(at["pid"], 0)
    except PermissionError:
        return True
    except (OSError, ValueError, KeyError, TypeError):
        return False
    return at.get("start") in (None, started_at(at["pid"]))


class Ledger:
    def __init__(self, home, step=None):
        self.root = os.path.join(home, "ledger")
        self.step = step or (lambda point: None)
        self.writer = None

    def file(self, room, kind):
        return os.path.join(self.root, "rooms", f"{room}.{kind}")

    def archive_dir(self, room):
        return os.path.join(self.root, "archive", room)

    def archive_file(self, room, day):
        return os.path.join(self.archive_dir(room), day + ROWS)

    def archive_days(self, room):
        names = [n[:-len(ROWS)] for n in names_in(self.archive_dir(room))
                 if n.endswith(ROWS)]
        return [day for day in names if rules.is_day(day)]

    def used(self):
        return os.path.isdir(os.path.join(self.root, "rooms"))

    def rooms(self):
        found = (STATE.fullmatch(n)
                 for n in names_in(os.path.join(self.root, "rooms")))
        return sorted({m.group(1) for m in found
                       if m and ROOM_ID.fullmatch(m.group(1))})

    def open_writer(self):
        if self.writer is None:
            make_dir(self.root)
            if node_writer_lives(self.root):
                return False
            self.writer = lock_file(
                os.path.join(self.root, "node.writer.lock"), wait=False)
        return self.writer is not None

    def close_writer(self):
        if self.writer is not None:
            os.close(self.writer)
            self.writer = None

    def need_writer(self):
        if self.writer is None:
            raise Refused("not_writer")

    def open(self, room, make=False, look=False):
        if not isinstance(room, str) or not ROOM_ID.fullmatch(room):
            raise Refused("bad_request")
        if make:
            self.need_writer()
            make_dir(os.path.join(self.root, "rooms"))
        elif not os.path.exists(self.file(room, "state.json")):
            raise Refused("broken_state" if os.path.exists(
                self.file(room, "jsonl")) else "not_member")
        return Room(self, room, make, look)


def read_rows(path):
    scan = rules.ledger_scan((read_text(path) or "").split("\n"))
    if scan["bad"]:
        note(f"{os.path.basename(path)} 有讀不懂的行：{scan['bad'][:20]}")
    return scan["rows"], bool(scan["bad"] or scan["repeated"])


def read_events(path):
    events = []
    broken = 0
    for line in (read_text(path) or "").split("\n"):
        if not line.strip():
            continue
        try:
            events.append(json.loads(line))
        except ValueError:
            broken += 1
    if broken:
        note(f"{os.path.basename(path)} 有 {broken} 筆讀不懂的事件")
    return events


def cover(rows, start, end):
    out = []
    following = start
    for row in rows:
        low = max(row["seq"], following)
        high = min(rules.row_end(row), end)
        if low > high:
            continue
        if low > following:
            out.append(rules.gap_row(following, low - 1, True))
        out.append(row if rules.is_msg(row) else rules.gap_row(
            low, high, row.get("unseen") is True))
        following = high + 1
    if following <= end:
        out.append(rules.gap_row(following, end, True))
    return out


def good_cursor(cursor):
    return rules.read_cursor(cursor) is not None


def good_state_seat(seat):
    return (isinstance(seat, dict) and rules.is_count(seat.get("read_seq"))
            and rules.is_count(seat.get("visible_from_seq"))
            and good_cursor(seat.get("cursor"))
            and good_cursor(seat.get("reported"))
            and rules.is_count(seat["reported"].get("read_seq")))


def good_span(span):
    return (isinstance(span, dict) and isinstance(span.get("day"), str)
            and rules.is_count(span.get("from"))
            and rules.is_count(span.get("to")))


def read_state(raw, room):
    try:
        state = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(state, dict):
        return None
    if (rules.is_count(state.get("v"))
            and state["v"] != rules.LEDGER_VERSION):
        raise Refused("unknown_version")
    if isinstance(state.get("room"), str) and state["room"] != room:
        raise Refused("bad_request")
    archives = state.get("archives")
    seats = state.get("seats")
    if (not rules.is_count(state.get("written_seq"))
            or not isinstance(archives, list)
            or not all(good_span(a) for a in archives)
            or not isinstance(seats, dict)
            or not all(good_state_seat(s) for s in seats.values())):
        return None
    return {"kind": state.get("kind"), "written": state["written_seq"],
            "cleared_to": number(state.get("cleared_to")),
            "archives": archives, "seats": seats}


class Room:
    def __init__(self, ledger, room, make, look):
        self.ledger = ledger
        self.id = room
        self.lock = lock_file(ledger.file(room, "lock"), shared=look)
        try:
            self.load(make)
        except BaseException:
            os.close(self.lock)
            raise

    def __enter__(self):
        return self

    def __exit__(self, *args):
        os.close(self.lock)

    def load(self, make):
        self.raw = read_text(self.ledger.file(self.id, "state.json"))
        rows, dirty = read_rows(self.ledger.file(self.id, "jsonl"))
        saved = None if self.raw is None else read_state(self.raw, self.id)
        if saved is None and not make:
            raise Refused("broken_state" if self.raw is not None or rows
                          else "not_member")
        self.seats_lost = saved is None and bool(self.raw is not None or rows)
        if self.seats_lost and self.raw is not None:
            note(f"{self.id} 的狀態檔讀不懂，照熱檔與歸檔重建")
        saved = saved or self.rebuild(rows)
        self.kind = saved["kind"]
        self.cleared_to = saved["cleared_to"]
        self.archives = saved["archives"]
        self.seats = saved["seats"]
        floor = self.archives[-1]["to"] if self.archives else self.cleared_to
        self.end = max(rules.row_end(rows[-1]) if rows else floor, floor)
        if saved["written"] > self.end:
            note(f"{self.id} 少了第 {self.end + 1} 到第 {saved['written']} 號，"
                 "重新拉")
        self.hot = cover(rows, floor + 1, self.end)
        self.dirty = dirty or self.hot != rows
        self.events = read_events(self.ledger.file(self.id, "ledger.jsonl"))

    def rebuild(self, hot):
        top = hot[0]["seq"] - 1 if hot else rules.MAX_SAFE
        archives = []
        for day in self.ledger.archive_days(self.id):
            rows, _ = read_rows(self.ledger.archive_file(self.id, day))
            if not rows:
                continue
            start = archives[-1]["to"] + 1 if archives else rows[0]["seq"]
            end = min(rules.row_end(rows[-1]), top)
            if start <= end:
                archives.append({"day": day, "from": start, "to": end})
        return {"kind": None, "written": 0, "archives": archives, "seats": {},
                "cleared_to": archives[0]["from"] - 1 if archives else 0}

    def save(self):
        if self.seats_lost and not self.seats:
            return
        text = dump({"v": rules.LEDGER_VERSION, "room": self.id,
                     "kind": self.kind, "written_seq": self.end,
                     "cleared_to": self.cleared_to, "archives": self.archives,
                     "seats": self.seats})
        if text != self.raw:
            replace_file(self.ledger.file(self.id, "state.json"), text)
            self.raw = text
        self.ledger.step("state")

    def add_rows(self, rows):
        self.hot += rows
        if self.hot:
            self.end = max(self.end, rules.row_end(self.hot[-1]))
        if self.dirty:
            self.rewrite_hot()
            return
        if rows:
            append_rows(self.ledger.file(self.id, "jsonl"), rows)
        self.ledger.step("hot")

    def rewrite_hot(self):
        replace_file(self.ledger.file(self.id, "jsonl"), lines_of(self.hot))
        self.dirty = False
        self.ledger.step("hot")

    def add_events(self, events):
        if events:
            append_rows(self.ledger.file(self.id, "ledger.jsonl"), events)
            self.events += events
        self.ledger.step("ledger")

    def drop_events(self, over):
        keep = [event for event in self.events if not over(event)]
        if len(keep) < len(self.events):
            replace_file(self.ledger.file(self.id, "ledger.jsonl"),
                         lines_of(keep))
            self.events = keep
        self.ledger.step("ledger")

    def archive_rows(self, span):
        rows, _ = read_rows(self.ledger.archive_file(self.id, span["day"]))
        return cover(rows, span["from"], span["to"])

    def rewrite_archive(self, day, rows):
        replace_file(self.ledger.archive_file(self.id, day), lines_of(rows))

    def add_archive(self, span, rows):
        known = None
        if self.archives and self.archives[-1]["day"] == span["day"]:
            known = self.archives[-1]
        path = self.ledger.archive_file(self.id, span["day"])
        make_dir(self.ledger.archive_dir(self.id))
        disk, dirty = read_rows(path)
        top = rules.row_end(disk[-1]) if disk else 0
        if not dirty and top == (known["to"] if known else 0):
            append_rows(path, rows)
        else:
            old = self.archive_rows(known) if known else []
            self.rewrite_archive(span["day"], old + rows)
        if known:
            known["to"] = span["to"]
        else:
            self.archives.append(span)
        self.ledger.step("archive")

    def rows_after(self, seq):
        rows = []
        if self.cleared_to > max(seq, 0):
            rows.append(rules.gap_row(1, self.cleared_to))
        for span in self.archives:
            if span["to"] > seq:
                rows += self.archive_rows(span)
        return rows + self.hot

    def letters(self, member):
        return rules.ledger_letters(self.events, member)["letters"]

    def live(self):
        return sorted(m for m, s in self.seats.items()
                      if s.get("left_at_seq") is None)

    def seat(self, member):
        if member not in self.live():
            raise Refused("not_member")
        return self.seats[member]

    def advance(self, member):
        seat = self.seat(member)
        low = max(seat["cursor"]["acked_seq"], seat["visible_from_seq"])
        rows = [r for r in self.rows_after(low) if rules.row_end(r) > low]
        return rules.ledger_advance(rows, self.letters(member), member, seat,
                                    self.end)

    def settle(self, member):
        got = self.advance(member)
        if got.get("error") == "need_views":
            return got["ranges"]
        if got.get("error") == "need_pull":
            return None
        self.seats[member]["cursor"] = passed(got)["cursor"]
        return None

    def missing(self):
        found = {member: self.settle(member) for member in self.live()}
        return {member: ranges for member, ranges in found.items() if ranges}


def is_person(member):
    return member.startswith("u:")


def is_settled(cursor, seq):
    return (seq <= cursor["acked_seq"]
            or rules.in_ranges(cursor["acked_ahead"], seq))


def event_of(kind, seq, member, now, **more):
    return {"v": rules.LEDGER_VERSION, "e": kind, "seq": seq, "m": member,
            "at": now, **more}


def ends(letters, seq):
    return rules.letter_of(letters, seq)["end"] is not None


def is_todo(row, member, letters):
    return (rules.is_for_me(row, member)
            or rules.letter_of(letters, row["seq"])["tries"] > 0)


def join_cursor(cursor, other):
    cursor["delivered_seq"] = max(cursor["delivered_seq"],
                                  number(other.get("delivered_seq")))
    acked = max(cursor["acked_seq"], number(other.get("acked_seq")))
    spans = rules.merge_ranges([[0, acked]] + cursor["acked_ahead"]
                               + (other.get("acked_ahead") or []))
    cursor["acked_seq"] = spans[0][1]
    cursor["acked_ahead"] = spans[1:]


def new_seat(visible, cloud, letters):
    cloud = cloud or {}
    read = max(number(cloud.get("read_seq")), visible)
    waiting = [int(seq) - 1 for seq, letter in letters.items()
               if letter["end"] is None]
    acked = cloud.get("acked_seq")
    if not rules.is_count(acked):
        acked = min([read, *waiting])
    cursor = {"delivered_seq": 0, "acked_seq": max(acked, visible),
              "acked_ahead": []}
    return {"read_seq": read, "visible_from_seq": visible,
            "left_at_seq": None, "cursor": cursor,
            "reported": {"read_seq": read, **copy.deepcopy(cursor)}}


def seat_members(room, members, cursors, starts):
    unplaced = []
    for member in members:
        who = member["id"]
        seat = room.seats.get(who)
        if not rules.is_count(member.get("visible_from_seq")):
            if seat is None or seat.get("left_at_seq") is not None:
                note(f"{room.id} 新成員沒有帶看得到的起點，先不入座")
                unplaced.append(who)
            continue
        visible = member["visible_from_seq"]
        if seat is None:
            seat = room.seats[who] = new_seat(
                visible, cursors.get(who) or starts.get(who),
                room.letters(who))
        seat["visible_from_seq"] = visible
        seat["left_at_seq"] = None
        if member.get("label") is not None:
            seat["label"] = member["label"]
    here = {member["id"] for member in members}
    for who in room.live():
        if who not in here:
            room.seats[who]["left_at_seq"] = room.end
    room.seats_lost = room.seats_lost and bool(unplaced)
    return unplaced


def done_in_cloud(room, member, cloud, now):
    seat = room.seat(member)
    low = max(seat["cursor"]["acked_seq"], seat["visible_from_seq"])
    letters = room.letters(member)
    theirs = {"acked_seq": number(cloud.get("acked_seq")),
              "acked_ahead": cloud.get("acked_ahead") or []}
    return [event_of("done", row["seq"], member, now, by="cloud")
            for row in room.rows_after(low)
            if rules.is_msg(row) and row["seq"] > low
            and is_settled(theirs, row["seq"])
            and not ends(letters, row["seq"])
            and is_todo(row, member, letters)]


@answering
def ledger_seats(ledger, room_id):
    with ledger.open(room_id, look=True) as room:
        return {"ok": True, "seats": [
            {"id": who, "label": room.seats[who].get("label"),
             "acked_seq": room.seats[who]["cursor"]["acked_seq"]}
            for who in room.live()]}


def pull_from(room):
    if room.end > 0:
        return room.end
    return min([max(room.seats[m]["cursor"]["acked_seq"]
                    - rules.LEDGER_LIMITS["context"],
                    room.seats[m]["visible_from_seq"]) for m in room.live()],
               default=0)


@answering
def ledger_sync(ledger, room_id, now, members=None, kind=None, cursors=None,
                starts=None):
    cursors = cursors or {}
    with ledger.open(room_id, make=True) as room:
        room.kind = kind or room.kind
        unplaced = [] if members is None else seat_members(
            room, members, cursors, starts or {})
        events = []
        backfilled = {}
        for member in room.live():
            theirs = cursors.get(member)
            if not isinstance(theirs, dict):
                continue
            done = done_in_cloud(room, member, theirs, now)
            if done:
                backfilled[member] = [event["seq"] for event in done]
                events += done
            seat = room.seats[member]
            for mine in (seat, seat["reported"]):
                mine["read_seq"] = max(mine["read_seq"],
                                       number(theirs.get("read_seq")))
            join_cursor(seat["cursor"], theirs)
            join_cursor(seat["reported"], theirs)
        if room.dirty:
            room.rewrite_hot()
        room.add_events(events)
        missing = room.missing()
        room.save()
        return {"ok": True, "written_seq": pull_from(room),
                "backfilled": backfilled, "missing": missing,
                "unplaced": unplaced}


def page_of(room, batch):
    views = batch.get("views")
    if not isinstance(views, dict) or not rules.is_count(batch.get("last_seq")):
        raise Refused("bad_request")
    seen = {}
    for member, letters in views.items():
        for view in letters if isinstance(letters, list) else [None]:
            seq = view.get("seq") if isinstance(view, dict) else None
            if not rules.is_row_seq(seq) or member in seen.get(seq, {}):
                raise Refused("bad_request")
            seen.setdefault(seq, {})[member] = view
    rows = []
    top_lost = None
    for seq in sorted(seen):
        made = rules.ledger_hot_row(seen[seq])
        top_lost = None if "row" in made else seq
        if "row" in made:
            rows.append(made["row"])
        else:
            note(f"{room.id} 第 {seq} 號缺必要欄位，先佔位")
    full = batch.get("full") is True
    if full and top_lost is not None:
        return {"rows": rows, "last_seq": top_lost, "full": False}
    return {"rows": rows, "last_seq": batch["last_seq"], "full": full}


def take_rows(room, page, batch):
    got = passed(rules.ledger_intake(
        written_seq=room.end, since=batch.get("since"),
        seen_from=batch.get("seen_from"), push=batch.get("push") is True,
        **page))
    room.add_rows(got["rows"])
    return got["rows"]


def fill_rows(room, member, page, batch):
    since = batch.get("since")
    if (not rules.is_count(since)
            or since < room.seat(member)["visible_from_seq"]):
        raise Refused("bad_request")
    fresh = []

    def patch(rows):
        got = passed(rules.ledger_fill(
            rows=rows, member=member, since=since, got=page["rows"],
            last_seq=page["last_seq"], full=page["full"]))["rows"]
        had = {r["seq"] for r in rows
               if rules.is_msg(r) and member in r["per"]}
        fresh.extend(r for r in got if rules.is_msg(r)
                     and rules.is_for_me(r, member) and r["seq"] not in had)
        return None if got == rows else got

    hot = patch(room.hot)
    for span in room.archives:
        rows = patch(room.archive_rows(span)) if span["to"] > since else None
        if rows is not None:
            room.rewrite_archive(span["day"], rows)
            room.ledger.step("archive")
    if hot is not None:
        room.hot = hot
        room.rewrite_hot()
    return sorted(fresh, key=lambda row: row["seq"])


def to_wake(room, rows, only):
    woken = {}
    for member in room.live():
        if only and member != only:
            continue
        seat = room.seats[member]
        letters = room.letters(member)
        fresh = [r["seq"] for r in rows
                 if rules.is_msg(r) and rules.is_for_me(r, member)
                 and r["seq"] > seat["visible_from_seq"]
                 and not is_settled(seat["cursor"], r["seq"])
                 and not ends(letters, r["seq"])]
        if fresh:
            woken[member] = fresh
    return woken


@answering
def ledger_accept(ledger, room_id, batch):
    ledger.need_writer()
    with ledger.open(room_id) as room:
        if not room.live():
            raise Refused("not_member")
        page = page_of(room, batch)
        only = batch.get("fill")
        fresh = (fill_rows(room, only, page, batch) if only
                 else take_rows(room, page, batch))
        missing = room.missing()
        room.save()
        return {"ok": True, "written_seq": room.end, "missing": missing,
                "pull": only in missing if only
                else batch["last_seq"] > room.end,
                "woken": to_wake(room, fresh, only)}


@answering
def ledger_report(ledger, room_id):
    with ledger.open(room_id, look=True) as room:
        owed = {}
        for member in room.live():
            seat = room.seats[member]
            cursor, told = seat["cursor"], seat["reported"]
            above = {key: cursor[key] if cursor[key] > told[key] else None
                     for key in ("delivered_seq", "acked_seq")}
            read = None
            if seat["read_seq"] > told["read_seq"]:
                read = max([r["seq"] for r in room.rows_after(told["read_seq"])
                            if rules.is_msg(r)
                            and told["read_seq"] < r["seq"] <= seat["read_seq"]],
                           default=None)
            seqs = [seq for low, high in cursor["acked_ahead"]
                    for seq in range(low, high + 1)
                    if not is_settled(told, seq)]
            if seqs or read is not None or any(
                    value is not None for value in above.values()):
                owed[member] = {
                    "delivered": above["delivered_seq"], "read": read,
                    "upto": above["acked_seq"],
                    "seqs": seqs[:rules.ROOM_ACK_MAX],
                    "more": len(seqs) > rules.ROOM_ACK_MAX,
                    "label": seat.get("label")}
        return {"ok": True, "members": owed}


@answering
def ledger_reported(ledger, room_id, sent):
    ledger.need_writer()
    with ledger.open(room_id) as room:
        for member, told in sent.items():
            seat = room.seats.get(member)
            if seat is None:
                continue
            cursor, reported = seat["cursor"], seat["reported"]
            reported["read_seq"] = max(
                reported["read_seq"],
                min(number(told.get("read")), seat["read_seq"]))
            join_cursor(reported, {
                "delivered_seq": min(number(told.get("delivered")),
                                     cursor["delivered_seq"]),
                "acked_seq": min(number(told.get("upto")),
                                 cursor["acked_seq"]),
                "acked_ahead": [[seq, seq] for seq in told.get("seqs") or []]})
        room.save()
        return {"ok": True}


def mailbox_of(room, now, include_done):
    letters = []
    for member in room.live():
        if is_person(member):
            continue
        seat = room.seats[member]
        mine = room.letters(member)
        visible = seat["visible_from_seq"]
        low = visible if include_done else max(
            seat["cursor"]["acked_seq"], visible)
        for row in room.rows_after(low):
            seq = row["seq"]
            if (not rules.is_msg(row) or seq <= low
                    or not is_todo(row, member, mine)):
                continue
            letter = rules.letter_of(mine, seq)
            over = letter["end"] or (
                "done" if is_settled(seat["cursor"], seq) else None)
            if over and not include_done:
                continue
            letters.append({
                "room": room.id, "kind": room.kind, "member": member,
                "seq": seq, "label": seat.get("label"),
                "phase": over or rules.phase_of(letter, now),
                "by": letter["by"], "at_ms": row["at_ms"], "msg": row["msg"],
                "own": row["per"].get(member) or {}})
    return letters


@answering
def ledger_mailbox(ledger, now, include_done=False):
    letters = []
    broken = {}
    for room_id in ledger.rooms():
        try:
            with ledger.open(room_id, look=True) as room:
                letters += mailbox_of(room, now, include_done)
        except Refused as refused:
            if refused.answer["error"] != "not_member":
                broken[room_id] = refused.answer["error"]
    letters.sort(key=lambda letter: (letter["at_ms"], letter["seq"]))
    return {"ok": True, "letters": letters, "broken": broken}


@answering
def ledger_take(ledger, room_id, member, seq, by, now):
    if not rules.is_text(by) or is_person(member):
        raise Refused("bad_request")
    with ledger.open(room_id) as room:
        seat = room.seat(member)
        passed(room.advance(member))
        letters = room.letters(member)
        low = max(seat["cursor"]["acked_seq"], seat["visible_from_seq"])
        owed = [r["seq"] for r in room.rows_after(low)
                if rules.is_msg(r) and r["seq"] > low
                and not is_settled(seat["cursor"], r["seq"])
                and not ends(letters, r["seq"])
                and is_todo(r, member, letters)]
        if seq not in owed:
            raise Refused("no_message")
        event = event_of("claimed", seq, member, now, by=by,
                         until=now + rules.LEDGER_LIMITS["claim_ms"])
        step = rules.ledger_letter_step(rules.letter_of(letters, seq), event)
        if step.get("ok") is not True:
            raise Refused(step.get("refused") or "bad_request")
        room.add_events([event])
        left = [s for s in owed if s != seq
                and rules.letter_of(letters, s)["by"] is None]
        seat["read_seq"] = max(seat["read_seq"],
                               left[0] - 1 if left else room.end)
        room.save()
        return {"ok": True, "read_seq": seat["read_seq"]}


def extra_of(kind, mark):
    more = {"by": mark["by"]} if rules.is_text(mark.get("by")) else {}
    if kind == "replied" and rules.is_count(mark.get("reply_seq")):
        more["reply_seq"] = mark["reply_seq"]
    if kind == "failed":
        if rules.is_text(mark.get("why")):
            more["why"] = mark["why"][:80]
        more.update({flag: True for flag in ("final", "soon")
                     if mark.get(flag) is True})
    return more


@answering
def ledger_mark(ledger, room_id, member, mark, now):
    kind, seqs = mark.get("step"), mark.get("seqs")
    if (kind not in MARKS or not isinstance(seqs, list) or not seqs
            or not all(rules.is_count(seq) for seq in seqs)):
        raise Refused("bad_request")
    replied = mark.get("replied") is True or rules.is_count(
        mark.get("reply_seq"))
    kinds = ["done", "replied"] if kind == "done" and replied else [kind]
    with ledger.open(room_id) as room:
        seat = room.seat(member)
        letters = room.letters(member)
        known = {r["seq"] for r in room.rows_after(min(seqs) - 1)
                 if rules.is_msg(r) and r["seq"] > seat["visible_from_seq"]}
        events, refused, gave_up = [], [], []
        for seq in seqs:
            if seq not in known:
                refused.append([seq, "no_message"])
                continue
            for one in kinds:
                letter = rules.letter_of(letters, seq)
                if one == "replied" and letter["replied"]:
                    continue
                event = event_of(one, seq, member, now, **extra_of(one, mark))
                got = rules.ledger_letter_step(letter, event)
                if got.get("ok") is not True:
                    refused.append([seq, got.get("refused") or "bad_request"])
                    continue
                letters[str(seq)] = got["letter"]
                events.append(event)
                if one == "failed" and got["letter"]["end"] == "failed":
                    gave_up.append(seq)
        room.add_events(events)
        room.settle(member)
        room.save()
        return {"ok": True, "acked_seq": seat["cursor"]["acked_seq"],
                "marked": [[e["seq"], e["e"]] for e in events],
                "refused": refused, "gave_up": gave_up}


def each_room(ledger, act):
    rooms, broken = {}, {}
    for room_id in ledger.rooms():
        got = answering(act)(room_id)
        if isinstance(got, dict) and "error" in got:
            broken[room_id] = got["error"]
        elif got:
            rooms[room_id] = got
    return {"ok": True, "rooms": rooms, "broken": broken}


def files_in(ledger, wanted):
    folders = [os.path.join(ledger.root, "rooms")]
    folders += [ledger.archive_dir(room)
                for room in names_in(os.path.join(ledger.root, "archive"))
                if ROOM_ID.fullmatch(room)]
    return [os.path.join(folder, name) for folder in folders
            for name in names_in(folder) if wanted(name)]


@answering
def ledger_boot(ledger):
    ledger.need_writer()

    def check(room_id):
        with ledger.open(room_id, make=True) as room:
            if room.dirty:
                room.rewrite_hot()
            room.missing()
            room.save()

    for path in files_in(ledger, LEFTOVER.search):
        remove(path)
    return each_room(ledger, check)


@answering
def ledger_trim(ledger, room_id, now):
    ledger.need_writer()
    with ledger.open(room_id) as room:
        last_day = room.archives[-1]["day"] if room.archives else None
        cut = passed(rules.ledger_cut(room.hot, room.seats, last_day, now))
        for span in cut["files"]:
            room.add_archive(dict(span), [
                r for r in room.hot if r["seq"] >= span["from"]
                and rules.row_end(r) <= span["to"]])
        room.save()
        if cut["keep_from"] is not None:
            room.hot = [r for r in room.hot if r["seq"] >= cut["keep_from"]]
            room.rewrite_hot()
        cut_to = (room.archives[-1]["to"] if room.archives
                  else room.cleared_to)
        limits = {m: min(s["cursor"]["acked_seq"], cut_to)
                  for m, s in room.seats.items()}
        room.drop_events(lambda event: rules.good_event(event)
                         and event["seq"] <= limits.get(event["m"], -1))
        return {"ok": True, "files": cut["files"], "lagging": cut["lagging"]}


@answering
def ledger_purge(ledger, now):
    ledger.need_writer()

    def purge(room_id):
        with ledger.open(room_id) as room:
            days = {*ledger.archive_days(room_id),
                    *(a["day"] for a in room.archives)}
            old = passed(rules.ledger_old_days(sorted(days), now))["days"]
            if not old:
                return None
            room.cleared_to = max([room.cleared_to] + [
                a["to"] for a in room.archives if a["day"] in old])
            room.archives = [a for a in room.archives if a["day"] not in old]
            room.save()
            for day in old:
                remove(ledger.archive_file(room_id, day))
                ledger.step("deleted")
            return old

    return each_room(ledger, purge)


@answering
def ledger_sweep(ledger, now):
    ledger.need_writer()

    def sweep(room_id):
        with ledger.open(room_id) as room:
            events = []
            gave_up = {}
            for member in room.live():
                for seq, letter in room.letters(member).items():
                    if rules.phase_of(letter, now) != "spent":
                        continue
                    events.append(event_of("failed", int(seq), member, now,
                                           by="sweep", why="spent",
                                           final=True))
                    gave_up.setdefault(member, []).append(int(seq))
            if events:
                room.add_events(events)
                room.missing()
                room.save()
            return gave_up

    return each_room(ledger, sweep)


@answering
def ledger_wipe(ledger):
    ledger.need_writer()
    files = files_in(ledger, lambda name: not name.endswith(".lock"))
    rooms = os.path.join(ledger.root, "rooms")
    for path in sorted(files, key=lambda p: not p.endswith(".state.json")):
        folder, name = os.path.split(path)
        room = name.split(".")[0] if folder == rooms else folder
        lock = lock_file(ledger.file(os.path.basename(room), "lock"))
        try:
            remove(path)
        finally:
            os.close(lock)
    remove(os.path.join(ledger.root, "accounts.json"))
    archive = os.path.join(ledger.root, "archive")
    for room in names_in(archive):
        os.rmdir(os.path.join(archive, room))
    return {"ok": True}


def now_ms():
    return int(datetime.now(timezone.utc).timestamp() * 1000)
