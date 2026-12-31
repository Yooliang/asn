import json
import math
import re
from datetime import datetime, timedelta

ROOM_ACK_MAX = 100
ROOM_PENDING_MAX = 50
LEDGER_VERSION = 1
LEDGER_LIMITS = {
    "claim_ms": 600000, "skew_ms": 60000, "retry_ms": 60000, "tries": 4,
    "context": 10, "fresh": 20,
    "hot_days": 7, "hold_days": 30, "hot_rows": 5000, "archive_days": 90,
}

MAX_SAFE = 9007199254740991
DAY_MS = 86400000
EPOCH = datetime(1970, 1, 1)
LAST_DAY_MS = (datetime(9999, 12, 31) - EPOCH).days * DAY_MS
SHARED_KEYS = (
    "at", "from", "from_node", "from_name", "from_kind", "relation",
    "from_label", "from_display_label", "from_owner_name", "trust", "body",
    "mentions", "is_seed", "expects_reply", "reply_to_seq", "legacy_id",
    "voice", "forwarded_from", "about_partner_id", "sys_topic",
)
ATTACHMENT_KEYS = ("id", "kind", "name", "mime", "bytes", "width", "height",
                   "expired")
CHANGING_KEYS = ("seq", "attachments", "pending", "read_count", "read_total",
                 "read_by", "unread_by", "wake_info")
EVENTS = ("claimed", "injected", "done", "failed", "replied")
AT_RE = re.compile(
    r"([0-9]{4}-[0-9]{2}-[0-9]{2})T([01][0-9]|2[0-3]):([0-5][0-9]):([0-5][0-9])"
    r"(?:\.([0-9]+))?(?:Z|([+-])([01][0-9]|2[0-3]):([0-5][0-9]))")
DAY_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def bad():
    return {"error": "bad_request"}


def whole(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            return None
        value = int(value)
    if not isinstance(value, int) or abs(value) > MAX_SAFE:
        return None
    return value


def is_count(value):
    number = whole(value)
    return number is not None and number >= 0


def is_row_seq(value):
    return is_count(value) and value > 0


def is_text(value):
    return isinstance(value, str) and value != ""


def is_same(value, expected):
    return whole(value) == expected


def pick(source, keys):
    return {k: source[k] for k in keys if source.get(k) is not None}


def merge_ranges(ranges):
    out = []
    for low, high in sorted((r[0], r[1]) for r in ranges if r[0] <= r[1]):
        if out and low <= out[-1][1] + 1:
            out[-1][1] = max(out[-1][1], high)
        else:
            out.append([low, high])
    return out


def clip_ranges(ranges, low, high):
    return merge_ranges([max(a, low), min(b, high)] for a, b in ranges)


def in_ranges(ranges, seq):
    return any(low <= seq <= high for low, high in ranges)


def minus_ranges(ranges, cut):
    out = []
    for low, high in ranges:
        start = low
        for a, b in cut:
            if b < start or a > high:
                continue
            if a > start:
                out.append([start, a - 1])
            start = max(start, b + 1)
            if start > high:
                break
        if start <= high:
            out.append([start, high])
    return out


def read_ranges(value):
    if value is None:
        return []
    if not isinstance(value, list):
        return None
    for pair in value:
        if (not isinstance(pair, list) or len(pair) != 2
                or not all(is_count(n) for n in pair) or pair[0] > pair[1]):
            return None
    return [[whole(low), whole(high)] for low, high in value]


def read_cursor(cursor):
    if (not isinstance(cursor, dict) or not is_count(cursor.get("delivered_seq"))
            or not is_count(cursor.get("acked_seq"))
            or not isinstance(cursor.get("acked_ahead"), list)):
        return None
    ahead = read_ranges(cursor["acked_ahead"])
    if ahead is None:
        return None
    return {"delivered_seq": whole(cursor["delivered_seq"]),
            "acked_seq": whole(cursor["acked_seq"]),
            "acked_ahead": merge_ranges(ahead)}


def read_room(room):
    if not isinstance(room, dict) or not is_count(room.get("last_seq")):
        return None
    todo = read_ranges(room.get("todo"))
    other = read_ranges(room.get("other"))
    if todo is None or other is None:
        return None
    return {"last_seq": whole(room["last_seq"]), "todo": merge_ranges(todo),
            "all": merge_ranges(todo + other)}


def read_both(cursor, room):
    c = read_cursor(cursor)
    r = read_room(room)
    if c is None or r is None or c["acked_seq"] > r["last_seq"]:
        return None
    if c["acked_ahead"] and c["acked_ahead"][-1][1] > r["last_seq"]:
        return None
    return c, r


def advance_cursor(c, r, newly_handled, delivered):
    last = r["last_seq"]
    handled = merge_ranges(
        clip_ranges(c["acked_ahead"] + newly_handled, 0, last)
        + [[0, c["acked_seq"]]])
    still_open = minus_ranges(
        clip_ranges(r["todo"], c["acked_seq"] + 1, last), handled)
    acked = max(c["acked_seq"], still_open[0][0] - 1 if still_open else last)
    ahead = clip_ranges(handled, acked + 1, MAX_SAFE)
    reached = max(c["delivered_seq"], acked,
                  min(delivered, last) if delivered is not None else -1,
                  ahead[-1][1] if ahead else -1)
    return {
        "ok": True,
        "cursor": {"delivered_seq": reached, "acked_seq": acked,
                   "acked_ahead": ahead},
        "moved": {"acked": acked != c["acked_seq"] or ahead != c["acked_ahead"],
                  "delivered": reached > c["delivered_seq"]},
    }


def room_cursor_step(cursor, room, event):
    both = read_both(cursor, room)
    if both is None or not isinstance(event, dict):
        return bad()
    c, r = both
    upto = event.get("upto")
    if event.get("t") == "delivered":
        return advance_cursor(c, r, [], whole(upto)) if is_count(upto) else bad()
    seqs = event.get("seqs")
    if event.get("t") != "ack" or (seqs is None and upto is None):
        return bad()
    if seqs is not None and (not isinstance(seqs, list)
                             or len(seqs) > ROOM_ACK_MAX
                             or any(whole(s) is None for s in seqs)):
        return bad()
    if upto is not None and not is_count(upto):
        return bad()
    handled = [[whole(s), whole(s)] for s in seqs or []
               if in_ranges(r["all"], s)]
    if upto:
        handled.append([1, whole(upto)])
    return advance_cursor(c, r, handled, None)


def room_cursor_pending(cursor, room, limit=None):
    both = read_both(cursor, room)
    if both is None:
        return bad()
    c, r = both
    size = whole(limit)
    size = ROOM_PENDING_MAX if size is None else size
    size = min(max(size, 1), ROOM_PENDING_MAX)
    seqs = []
    waiting = clip_ranges(r["todo"], c["acked_seq"] + 1, MAX_SAFE)
    for low, high in minus_ranges(waiting, c["acked_ahead"]):
        seqs.extend(range(low, min(high, low + size - len(seqs) - 1) + 1))
        if len(seqs) >= size:
            break
    return {"ok": True, "seqs": seqs}


def message_ms(text):
    found = AT_RE.fullmatch(text) if isinstance(text, str) else None
    if found is None:
        return None
    day, hour, minute, second, fraction, sign, off_hour, off_minute = found.groups()
    try:
        moment = datetime.strptime(day, "%Y-%m-%d") - EPOCH
    except ValueError:
        return None
    ms = (moment.days * DAY_MS + int(hour) * 3600000 + int(minute) * 60000
          + int(second) * 1000 + int(((fraction or "") + "000")[:3]))
    if sign is None:
        return ms
    offset = int(off_hour) * 3600000 + int(off_minute) * 60000
    return ms - offset if sign == "+" else ms + offset


def day_of(ms):
    return (EPOCH + timedelta(days=min(ms, LAST_DAY_MS) // DAY_MS)).strftime(
        "%Y-%m-%d")


def is_day(value):
    return (isinstance(value, str) and DAY_RE.fullmatch(value) is not None
            and message_ms(value + "T00:00:00Z") is not None)


def gap_row(seq, to, unseen=False):
    row = {"v": LEDGER_VERSION, "k": "gap", "seq": seq, "to": to}
    if unseen:
        row["unseen"] = True
    return row


def gap_rows(parts):
    return [gap_row(low, high, unseen) for low, high, unseen in parts
            if low <= high]


def row_end(row):
    return row["to"] if row["k"] == "gap" else row["seq"]


def is_msg(row):
    return row["k"] == "msg"


def is_for_me(row, member):
    return row["per"].get(member, {}).get("for_me") is True


def good_row(row):
    if (not isinstance(row, dict) or not is_same(row.get("v"), LEDGER_VERSION)
            or not is_row_seq(row.get("seq"))):
        return False
    if row.get("k") == "gap":
        return is_count(row.get("to")) and row["to"] >= row["seq"]
    msg = row.get("msg")
    per = row.get("per")
    return (row.get("k") == "msg" and is_count(row.get("at_ms"))
            and isinstance(msg, dict) and is_text(msg.get("from"))
            and isinstance(msg.get("body"), str) and isinstance(per, dict)
            and all(isinstance(view, dict) for view in per.values()))


def good_rows(rows):
    return (isinstance(rows, list) and all(good_row(r) for r in rows)
            and all(b["seq"] > row_end(a) for a, b in zip(rows, rows[1:])))


def good_messages(rows):
    return (isinstance(rows, list)
            and all(good_row(r) and is_msg(r) for r in rows))


def ledger_hot_row(views=None):
    if not isinstance(views, dict) or not views:
        return bad()
    members = sorted(views)
    first = views[members[0]]
    if (not all(m != "" and isinstance(views[m], dict) for m in members)
            or not is_row_seq(first.get("seq"))
            or any(whole(views[m].get("seq")) != whole(first["seq"])
                   for m in members)
            or not is_text(first.get("from"))
            or not isinstance(first.get("body"), str)):
        return bad()
    at_ms = message_ms(first.get("at"))
    if at_ms is None or at_ms < 0:
        return bad()
    msg = pick(first, SHARED_KEYS)
    files = first.get("attachments")
    if isinstance(files, list) and files:
        msg["attachments"] = [pick(f, ATTACHMENT_KEYS) for f in files
                              if isinstance(f, dict)]
    shared = {*SHARED_KEYS, *CHANGING_KEYS}
    per = {m: pick(views[m], [k for k in views[m] if k not in shared])
           for m in members}
    return {"ok": True, "row": {"v": LEDGER_VERSION, "k": "msg",
                                "seq": whole(first["seq"]), "at_ms": at_ms,
                                "msg": msg, "per": per}}


def refuse_constant(name):
    raise ValueError(name)


def ledger_scan(lines=None):
    if (not isinstance(lines, list)
            or not all(isinstance(line, str) for line in lines)):
        return bad()
    broken = []
    found = []
    for number, line in enumerate(lines, 1):
        if line.strip() == "":
            continue
        try:
            row = json.loads(line, parse_constant=refuse_constant)
        except (ValueError, RecursionError):
            row = None
        if good_row(row):
            found.append((row["seq"], number, row))
        else:
            broken.append(number)
    found.sort(key=lambda item: item[:2])
    rows = []
    repeated = []
    holes = []
    for seq, number, row in found:
        last = row_end(rows[-1]) if rows else seq - 1
        if seq <= last:
            repeated.append(number)
            continue
        if seq > last + 1:
            holes.append([last + 1, seq - 1])
        rows.append(row)
    return {"ok": True, "rows": rows, "bad": broken,
            "repeated": sorted(repeated), "holes": holes,
            "written_seq": row_end(rows[-1]) if rows else 0}


def split_unseen(low, high, unseen_to):
    return gap_rows([(low, min(high, unseen_to), True),
                     (max(low, unseen_to + 1), high, False)])


def take_pushed(rows, written_seq, last_seq):
    out = []
    at = written_seq
    for row in rows:
        if row["seq"] <= at:
            continue
        if row["seq"] > at + 1:
            return {"ok": True, "rows": out, "written_seq": at, "pull": True}
        out.append(row)
        at = row["seq"]
    return {"ok": True, "rows": out, "written_seq": at, "pull": at < last_seq}


def ledger_intake(written_seq=None, since=None, seen_from=None, rows=None,
                  last_seq=None, full=None, push=None):
    if (not is_count(written_seq) or not is_count(last_seq)
            or not good_messages(rows)):
        return bad()
    rows = sorted(rows, key=lambda r: r["seq"])
    if any(a["seq"] == b["seq"] for a, b in zip(rows, rows[1:])):
        return bad()
    if push is True:
        return take_pushed(rows, written_seq, last_seq)
    if (not is_count(since) or not is_count(seen_from) or seen_from > since
            or (since > written_seq and written_seq > 0)
            or (full is True and not rows)
            or any(r["seq"] <= since for r in rows)):
        return bad()
    if last_seq < since:
        return {"error": "cloud_behind"}
    unseen_to = since if written_seq == 0 else seen_from
    out = []
    at = written_seq
    for row in rows:
        if row["seq"] <= at:
            continue
        out += split_unseen(at + 1, row["seq"] - 1, unseen_to)
        out.append(row)
        at = row["seq"]
    if full is not True and last_seq > at:
        out += split_unseen(at + 1, last_seq, unseen_to)
        at = last_seq
    return {"ok": True, "rows": out, "written_seq": at, "pull": at < last_seq}


def fill_gap(row, low, high, since, upto):
    if row.get("unseen") is not True:
        return gap_rows([(low, high, False)])
    return gap_rows([
        (low, min(high, since), True),
        (max(low, since + 1), min(high, upto), False),
        (max(low, since + 1, upto + 1), high, True),
    ])


def fill_message(row, member, fresh, since, upto):
    mine = row["per"].get(member)
    if mine is None and row["seq"] in fresh:
        mine = fresh[row["seq"]]["per"][member]
    if mine is None and since < row["seq"] <= upto:
        mine = {}
    if mine is None:
        return row
    return {**row, "per": {**row["per"], member: mine}}


def ledger_fill(rows=None, member=None, since=None, got=None, last_seq=None,
                full=None):
    if (not good_rows(rows) or not is_text(member) or not is_count(since)
            or not is_count(last_seq) or not good_messages(got)
            or any(r["seq"] <= since or not isinstance(r["per"].get(member), dict)
                   for r in got)
            or (full is True and not got)):
        return bad()
    if last_seq < since:
        return {"error": "cloud_behind"}
    fresh = {r["seq"]: r for r in got}
    end = row_end(rows[-1]) if rows else 0
    upto = min(end, max(fresh) if full is True else last_seq)
    out = []
    for row in rows:
        if is_msg(row):
            out.append(fill_message(row, member, fresh, since, upto))
            continue
        start = row["seq"]
        for seq in sorted(s for s in fresh if row["seq"] <= s <= row["to"]):
            out += fill_gap(row, start, seq - 1, since, upto)
            out.append(fresh[seq])
            start = seq + 1
        out += fill_gap(row, start, row["to"], since, upto)
    return {"ok": True, "rows": out, "upto": upto}


def new_letter():
    return {"tries": 0, "by": None, "claimed_at": 0, "until": 0, "retry_at": 0,
            "injected": False, "replied": False, "end": None, "why": None}


def is_held(letter, now):
    return (letter["by"] is not None and now <= letter["until"]
            and now >= letter["claimed_at"] - LEDGER_LIMITS["skew_ms"])


def retry_wait(letter):
    return LEDGER_LIMITS["retry_ms"] * 2 ** max(letter["tries"] - 1, 0)


def is_waiting(letter, now):
    earliest = letter["retry_at"] - retry_wait(letter) - LEDGER_LIMITS["skew_ms"]
    return earliest <= now < letter["retry_at"]


def is_spent(letter):
    return letter["tries"] >= LEDGER_LIMITS["tries"]


def good_event(event):
    if (not isinstance(event, dict)
            or not is_same(event.get("v"), LEDGER_VERSION)
            or event.get("e") not in EVENTS
            or not is_row_seq(event.get("seq"))
            or not is_text(event.get("m")) or not is_count(event.get("at"))):
        return False
    if event["e"] == "claimed":
        return (is_text(event.get("by")) and is_count(event.get("until"))
                and event["until"] > event["at"])
    return event["e"] != "injected" or is_text(event.get("by"))


def claim_letter(letter, event):
    now = event["at"]
    if is_held(letter, now):
        if letter["by"] != event["by"]:
            return letter, "taken"
        return {**letter, "claimed_at": now, "until": event["until"]}, None
    if is_spent(letter):
        return letter, "spent"
    if is_waiting(letter, now):
        return letter, "wait"
    return {**letter, "tries": letter["tries"] + 1, "by": event["by"],
            "claimed_at": now, "until": event["until"],
            "injected": False}, None


def fail_letter(letter, event):
    now = event["at"]
    final = event.get("final") is True
    holder = letter["by"] is not None and letter["by"] == event.get("by")
    if not holder and not (final and is_spent(letter)
                           and not is_held(letter, now)):
        return letter, "not_holder"
    why = event["why"] if is_text(event.get("why")) else None
    if final or is_spent(letter):
        return {**letter, "by": None, "end": "failed", "why": why}, None
    retry_at = now if event.get("soon") is True else now + retry_wait(letter)
    return {**letter, "by": None, "injected": False, "why": why,
            "retry_at": retry_at}, None


def step_letter(letter, event):
    kind = event["e"]
    if kind == "replied":
        return {**letter, "replied": True}, None
    if letter["end"] is not None:
        return letter, "settled"
    if kind == "done":
        return {**letter, "by": None, "end": "done"}, None
    if kind == "claimed":
        return claim_letter(letter, event)
    if kind == "failed":
        return fail_letter(letter, event)
    if letter["by"] != event["by"]:
        return letter, "not_holder"
    return {**letter, "injected": True}, None


def ledger_letter_step(letter=None, event=None):
    if not good_event(event):
        return bad()
    after, refused = step_letter(letter or new_letter(), event)
    if refused is not None:
        return {"ok": False, "letter": after, "refused": refused}
    return {"ok": True, "letter": after}


def ledger_letters(events=None, member=None):
    if not isinstance(events, list) or not is_text(member):
        return bad()
    letters = {}
    broken = []
    for number, event in enumerate(events, 1):
        if not good_event(event):
            broken.append(number)
            continue
        if event["m"] != member:
            continue
        key = str(whole(event["seq"]))
        after, refused = step_letter(letters.get(key) or new_letter(), event)
        if refused is None:
            letters[key] = after
    return {"ok": True, "letters": letters, "bad": broken}


def phase_of(letter, now):
    if letter["end"] is not None:
        return letter["end"]
    if is_held(letter, now):
        return "held"
    if is_spent(letter):
        return "spent"
    return "wait" if is_waiting(letter, now) else "open"


def ledger_letter_phase(letter=None, now=None):
    if not is_count(now):
        return bad()
    return {"ok": True, "phase": phase_of(letter or new_letter(), now)}


def letter_of(letters, seq):
    return letters.get(str(whole(seq))) or new_letter()


def is_owed(row, member, letters):
    letter = letter_of(letters, row["seq"])
    return (is_for_me(row, member) or letter["tries"] > 0
            or letter["end"] is not None)


def first_missing(rows, start, last):
    following = start + 1
    for row in rows:
        if row_end(row) < following:
            continue
        if row["seq"] > following:
            return [following, min(row["seq"] - 1, last)]
        following = row_end(row) + 1
    return [following, last] if following <= last else None


def unknown_ranges(rows, member, seat, last):
    cursor = seat["cursor"]
    start = max(cursor["acked_seq"], seat["visible_from_seq"]) + 1
    out = []
    for row in rows:
        low = max(row["seq"], start)
        high = min(row_end(row), last)
        if row["k"] == "gap":
            unknown = row.get("unseen") is True
        else:
            unknown = (member not in row["per"]
                       and not in_ranges(cursor["acked_ahead"], row["seq"]))
        if low > high or not unknown:
            continue
        if out and out[-1][1] == low - 1:
            out[-1][1] = high
        else:
            out.append([low, high])
    return out


def good_seat(seat):
    if (not isinstance(seat, dict) or not is_count(seat.get("read_seq"))
            or not is_count(seat.get("visible_from_seq"))
            or not isinstance(seat.get("cursor"), dict)
            or not is_count(seat["cursor"].get("acked_seq"))):
        return False
    ahead = seat["cursor"].get("acked_ahead")
    return (isinstance(ahead, list)
            and all(isinstance(r, list) and len(r) == 2
                    and all(is_count(n) for n in r) for r in ahead))


def blocked_by(rows, member, seat, start, last_seq):
    missing = first_missing(rows, max(start, seat["visible_from_seq"]), last_seq)
    if missing:
        return {"error": "need_archive", "range": missing}
    unknown = unknown_ranges(rows, member, seat, last_seq)
    return {"error": "need_views", "ranges": unknown} if unknown else None


def good_book(rows, letters, member, seat, last_seq):
    return (good_seat(seat) and good_rows(rows) and isinstance(letters, dict)
            and is_text(member) and is_count(last_seq))


def ledger_advance(rows=None, letters=None, member=None, seat=None,
                   last_seq=None):
    if not good_book(rows, letters, member, seat, last_seq):
        return bad()
    cursor = seat["cursor"]
    acked = cursor["acked_seq"]
    ahead = cursor["acked_ahead"]
    if acked > last_seq or any(high > last_seq for _, high in ahead):
        return {"error": "need_pull"}
    blocked = blocked_by(rows, member, seat, acked, last_seq)
    if blocked:
        return blocked
    start = max(acked, seat["visible_from_seq"])
    mine = [r for r in rows if is_msg(r) and start < r["seq"] <= last_seq]
    room = {"last_seq": last_seq, "todo": [], "other": []}
    for row in mine:
        kind = "todo" if is_owed(row, member, letters) else "other"
        room[kind].append([row["seq"], row["seq"]])
    handled = [r["seq"] for r in mine
               if letter_of(letters, r["seq"])["end"] is not None
               and not in_ranges(ahead, r["seq"])]
    step = room_cursor_step(cursor, room, {"t": "delivered", "upto": last_seq})
    for i in range(0, len(handled), ROOM_ACK_MAX):
        if "error" in step:
            break
        step = room_cursor_step(step["cursor"], room, {
            "t": "ack", "seqs": handled[i:i + ROOM_ACK_MAX]})
    if "error" in step:
        return bad()
    after = step["cursor"]
    return {"ok": True, "cursor": after, "room": room, "report": {
        "delivered": after["delivered_seq"]
        if after["delivered_seq"] > cursor["delivered_seq"] else None,
        "upto": after["acked_seq"] if after["acked_seq"] > acked else None,
        "seqs": [seq for seq in handled if seq > after["acked_seq"]],
    }}


def ledger_window(rows=None, letters=None, member=None, seat=None,
                  last_seq=None, now=None):
    if not isinstance(seat, dict) or seat.get("left_at_seq") is not None:
        return {"error": "not_member"}
    if (not good_book(rows, letters, member, seat, last_seq)
            or not is_count(now)):
        return bad()
    read_seq = seat["read_seq"]
    acked = seat["cursor"]["acked_seq"]
    ahead = seat["cursor"]["acked_ahead"]
    blocked = blocked_by(rows, member, seat, min(acked, read_seq), last_seq)
    if blocked:
        return blocked
    limit = LEDGER_LIMITS["fresh"]
    seen = [r for r in rows
            if is_msg(r) and seat["visible_from_seq"] < r["seq"] <= last_seq]

    def is_settled(seq):
        return seq <= acked or in_ranges(ahead, seq)

    def can_claim(seq):
        return (not is_settled(seq)
                and phase_of(letter_of(letters, seq), now) == "open")

    waiting = [r["seq"] for r in seen if r["seq"] <= read_seq
               and is_owed(r, member, letters) and can_claim(r["seq"])]
    again = waiting[:limit]
    fresh = []
    claim = list(again)
    read_to = last_seq
    for row in seen:
        seq = row["seq"]
        if seq <= read_seq:
            continue
        if len(again) + len(fresh) >= limit:
            read_to = fresh[-1] if fresh else read_seq
            break
        owed = is_owed(row, member, letters)
        if owed and not can_claim(seq):
            continue
        fresh.append(seq)
        if owed:
            claim.append(seq)
    context = [r["seq"] for r in seen
               if r["seq"] <= read_seq and r["seq"] not in again]
    context = context[-LEDGER_LIMITS["context"]:]
    first_kept = rows[0]["seq"] if rows else last_seq + 1
    return {
        "ok": True, "context": context, "again": again, "fresh": fresh,
        "claim": claim, "read_to": max(read_to, read_seq),
        "more": len(waiting) > len(again) or read_to < last_seq,
        "context_short": len(context) < LEDGER_LIMITS["context"]
        and first_kept > seat["visible_from_seq"] + 1,
    }


def ledger_cut(rows=None, seats=None, last_day=None, now=None):
    if (not good_rows(rows) or not isinstance(seats, dict)
            or not all(good_seat(s) for s in seats.values())
            or not is_count(now) or not (last_day is None or is_day(last_day))):
        return bad()
    live = {m: s for m, s in seats.items() if s.get("left_at_seq") is None}
    floor = min([min(s["read_seq"], s["cursor"]["acked_seq"])
                 for s in live.values()], default=MAX_SAFE)

    def is_older(row, days):
        return now - row["at_ms"] >= days * DAY_MS

    left = sum(1 for r in rows if is_msg(r))
    cut = 0
    for index, row in enumerate(rows, 1):
        if not is_msg(row):
            continue
        if not (left > LEDGER_LIMITS["hot_rows"]
                or is_older(row, LEDGER_LIMITS["hold_days"])
                or (is_older(row, LEDGER_LIMITS["hot_days"])
                    and row["seq"] <= floor)):
            break
        left -= 1
        cut = index
    files = []
    day = last_day or ""
    start = None
    for row in rows[:cut]:
        start = row["seq"] if start is None else start
        if not is_msg(row):
            continue
        day = max(day, day_of(row["at_ms"]))
        if files and files[-1]["day"] == day:
            files[-1]["to"] = row["seq"]
        else:
            files.append({"day": day, "from": start, "to": row["seq"]})
        start = None
    lagging = sorted(m for m, s in live.items() if any(
        is_msg(r) and is_older(r, LEDGER_LIMITS["hot_days"])
        and r["seq"] > s["cursor"]["acked_seq"] for r in rows))
    return {"ok": True, "files": files,
            "keep_from": files[-1]["to"] + 1 if files else None,
            "lagging": lagging}


def ledger_old_days(days=None, now=None):
    if (not isinstance(days, list) or not all(is_day(d) for d in days)
            or not is_count(now)):
        return bad()
    keep_ms = LEDGER_LIMITS["archive_days"] * DAY_MS
    return {"ok": True, "days": [
        d for d in days
        if now - (message_ms(d + "T00:00:00Z") + DAY_MS) >= keep_ms]}
