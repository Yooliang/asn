import json
import os
import re
import sys
import unicodedata
from datetime import datetime, timedelta, timezone

VENDOR = "muse"
BUNDLED = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mail-tips.json")
TAIPEI = timezone(timedelta(hours=8))
NUDGE_LINE = re.compile(r"（(?=.{1,80} 傳送了一個震動）$)(?:[^（）\r\n]|（[^（）\r\n]*）)+ 傳送了一個震動）")
NAME_MAX = 60
HIDDEN = re.compile("[「」『』\\[\\]【】\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]")
ENGINES = {"claude": "Claude", "codex": "Codex", "gemini": "Gemini", "grok": "Grok",
           "muse": "Muse", "muse-code": "Muse", "agy": "Antigravity"}
ESCAPE_MARK = "（內文）"
ESCAPE_HEADS = (
    "[RELAY 來信]", "[RELAY 寄信]", "[RELAY 回信]", "寄件人：", "【要回信】",
    "你與收發室的往來記錄在：", "（語音通話：", "你是 ASN 的聊天對象：", "[群組 ", "順位：",
    "（受邀者卡片：", "（你的主人寫的身分備註", "這封因額度用完延遲，原本",
    "這封因收發室登入失效延遲，原本", "這封因對方視窗還沒接回延遲，原本",
    "[ASN 轉交未帶入內文]", "（收發室提醒）", "（收發室更正）", "（收發室）",
    "內文沒辦法原樣轉交，原文在：", "[ASN 提示",
)


def bundled():
    with open(BUNDLED, encoding="utf-8") as f:
        return json.load(f)


def stored_path(state_dir, version):
    return os.path.join(state_dir, "tips", f"{version}.json")


def is_version(value):
    return isinstance(value, int) and not isinstance(value, bool) and 0 < value < 10 ** 9


def catalog_of(state_dir, version):
    own = bundled()
    if version == own["v"]:
        return own
    if not is_version(version):
        return None
    try:
        with open(stored_path(state_dir, version), encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        print(f"tips/{version}.json: {type(exc).__name__}", file=sys.stderr)
        return None


def missing_versions(state_dir, records):
    wanted = {record["tips"].get("v") for record in records if isinstance(record.get("tips"), dict)}
    return sorted(v for v in wanted if is_version(v) and catalog_of(state_dir, v) is None)


def save_texts(state_dir, texts, wanted):
    for catalog in texts if isinstance(texts, list) else []:
        version = catalog.get("v") if isinstance(catalog, dict) else None
        if version not in wanted:
            continue
        try:
            compose({"v": version, "at": "2026-01-01T00:00:00Z"}, catalog)
            os.makedirs(os.path.join(state_dir, "tips"), mode=0o700, exist_ok=True)
            tmp = f"{stored_path(state_dir, version)}.{os.getpid()}.tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(catalog, f, ensure_ascii=False)
            os.replace(tmp, stored_path(state_dir, version))
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
            print(f"tips/{version}.json: {type(exc).__name__}", file=sys.stderr)


def moment(value):
    try:
        at = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, ValueError):
        return None
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


def taipei(value):
    at = moment(value).astimezone(TAIPEI)
    return f"{at.month}/{at.day} {at:%H:%M}"


def fill(text, **values):
    return re.sub(r"\{(\w+)\}", lambda m: str(values[m.group(1)]), text)


def clean_name(value):
    spaced = "".join(" " if ch.isspace() or unicodedata.category(ch).startswith("C") else ch
                     for ch in str(value or ""))
    return re.sub("[「」『』\\[\\]【】]", "", re.sub(" +", " ", spaced)).strip()[:NAME_MAX]


def status_line(row, words):
    who = fill(words["from"], name=clean_name(row.get("name"))) if row.get("who") == "from" else words["self"]
    quota = row.get("quota") or {}
    resets = moment(quota.get("resets_at"))
    key = "exhausted_no_reset" if quota.get("state") == "exhausted" and not resets else quota.get("state")
    text = fill(words["quota"].get(key) or words["quota"]["unknown"],
                resets=taipei(quota["resets_at"]) if resets else "")
    state = words["state"].get(row.get("state"))
    return fill(words["line_with_state"] if state else words["line"], who=who, quota=text, state=state)


def compose(tips, catalog, vendor=None):
    if tips["v"] != catalog["v"]:
        return ""
    vendor = vendor or tips.get("vendor")
    key = vendor if vendor in catalog["vendors"] else "auto"
    now = tips.get("now")
    lines = [
        f"{catalog['head']} {fill(catalog['about'], v=tips['v'], at=taipei(tips['at']))}",
        *(row["text"] for row in catalog["common"] if key not in row.get("skip", ())),
        *catalog["vendors"][key],
        *(catalog["acts"][act] for act in tips.get("acts") or [] if act in catalog["acts"]),
        *(status_line(row, catalog["status"]) for row in tips.get("status") or []),
    ]
    if now:
        lines.append(fill(catalog["status"]["late"], at=taipei(now["at"])))
        lines += [status_line(row, catalog["status"]) for row in now["status"]]
    return "\n".join([*lines, catalog["foot"]])


def acts_seen(mail, catalog):
    first, _, rest = str(mail.get("body") or "").partition("\n")
    nudged = NUDGE_LINE.fullmatch(first.strip()) and rest.split("\n")[0].strip() == catalog["acts"]["nudge"]
    return [act for act, seen in (
        ("nudge", nudged), ("voice", mail.get("voice") is True),
        ("call", first.strip() == f"（{catalog['acts']['call']}）"), ("group", mail.get("room"))) if seen]


def own_tips(mail, catalog):
    at = mail.get("created_at")
    return {"v": catalog["v"], "at": at if moment(at) else datetime.now(timezone.utc).isoformat(),
            "vendor": VENDOR, "acts": acts_seen(mail, catalog), "status": []}


def drop_acted_lines(body, acts, catalog):
    lines = body.split("\n")
    if "nudge" in acts and len(lines) > 1 and lines[1].strip() == catalog["acts"]["nudge"]:
        del lines[1]
    if "call" in acts and lines[0].strip() == f"（{catalog['acts']['call']}）":
        del lines[0]
    return "\n".join(lines)


def escape_body(body):
    return "".join(ESCAPE_MARK + line if line.lstrip().startswith(ESCAPE_HEADS) else line
                   for line in re.split(r"(?<=[\r\n])", body))


def show(state_dir, mail, body):
    given = mail.get("tips")
    if isinstance(given, dict):
        catalog = catalog_of(state_dir, given.get("v"))
        if catalog is None:
            print("tips: text_missing", file=sys.stderr)
            return "", escape_body(body)
        try:
            return (compose(given, catalog, VENDOR),
                    escape_body(drop_acted_lines(body, given.get("acts") or [], catalog)))
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            print(f"tips: {type(exc).__name__}", file=sys.stderr)
    catalog = bundled()
    tips = own_tips(mail, catalog)
    return compose(tips, catalog), escape_body(drop_acted_lines(body, tips["acts"], catalog))


def label(value):
    if not isinstance(value, str):
        return ""
    spaced = "".join(" " if unicodedata.category(ch) in ("Cc", "Zl", "Zp") else ch for ch in value)
    return " ".join(HIDDEN.sub("", spaced).split())[:NAME_MAX]


def is_notice(mail):
    if str(mail.get("kind") or "").startswith("notice:"):
        return True
    name = "".join(unicodedata.normalize("NFKC", str(mail.get("from_agent") or "")).split()).lower()
    return mail.get("from_owner") is not False and (name == "asn通知" or name.endswith("收發室"))


def sender_line(mail):
    status = "擁有者身分" if mail.get("trust") == "owner" else "成員身分"
    if mail.get("room"):
        return f"寄件人：{label(mail.get('sender_label')) or label(mail.get('from_agent')) or '成員'}（{status}）"
    device = label(mail.get("sender_device"))
    if device == label(mail.get("from_node")):
        device = ""
    display = label(mail.get("sender_display"))
    if mail.get("trust") == "owner" and display:
        return f"寄件人：{display}（本人，帳號簽章已驗證{f'，從「{device}」寄出' if device else ''}）"
    if is_notice(mail):
        return f"寄件人：收發室通知（{status}）"
    name = label(mail.get("from_agent")) or "未具名視窗"
    engine = mail.get("sender_engine") or ""
    if engine == "cloud":
        return f"寄件人：{name}（雲端代理，{status}）"
    engine = ENGINES.get(engine) or label(engine)
    place = f"「{device}」上的" if device else ""
    if engine:
        place += f"{' ' if device else ''}{engine} "
    return f"寄件人：{name}（{f'{place}視窗，' if place else ''}{status}）"
