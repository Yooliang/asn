from datetime import datetime, timedelta, timezone


def quota_note(out):
    q = out.get("recipient_quota") if isinstance(out, dict) else None
    if not isinstance(q, dict) or q.get("state") != "exhausted":
        return None
    base = "這封信已寄出，但對方額度可能不夠、已經停止回應。"
    at = q.get("resets_at")
    if isinstance(at, str):
        try:
            when = datetime.fromisoformat(at.replace("Z", "+00:00")).astimezone(timezone(timedelta(hours=8)))
            return base + "預計台北時間 " + f"{when.year}/{when.month}/{when.day} {when:%H:%M:%S}" + " 重置。"
        except ValueError:
            pass
    return base


def names_in(out, key):
    names = out.get(key)
    return [n.strip() for n in names if isinstance(n, str) and n.strip()] if isinstance(names, list) else []


def room_note(out):
    if not isinstance(out, dict):
        return None
    missed, over = names_in(out, "unmatched"), names_in(out, "over_limit")
    note = ""
    if missed:
        note += "提醒：這則已貼出，但沒有點到 " + "、".join(f"@{n}" for n in missed) + "，群組裡沒有這個名字。"
    if over:
        note += "提醒：一則最多點名 8 位，" + "、".join(over) + " 沒有點到。請再傳一則點他們。"
    return note or None
