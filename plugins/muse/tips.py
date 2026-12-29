import json
import os
import re
import sys
import unicodedata
from datetime import datetime, timedelta, timezone

VENDOR = "muse"
BUNDLED = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mail-tips.json")
TAIPEI = timezone(timedelta(hours=8))
OLD_NUDGE = "想回應的話，就回一個震動：寄一封內文只有「（你的名字 傳送了一個震動）」的信，不用另外回信。"
OLD_CALL = "（語音通話中，請簡短口語回答）"
SAMPLE_AT = "2026-01-01T00:00:00Z"
ASK_AGAIN_SECS = 600
ASK_MAX = 10
UNREADABLE = (KeyError, TypeError, ValueError, AttributeError)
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
    return isinstance(value, int) and not isinstance(value, bool) and 0 < value < 10 ** 6


def usable(catalog):
    now = {"at": SAMPLE_AT, "status": [{"who": "from", "quota": {"state": "unknown"}, "state": "idle"}]}
    try:
        marks = (catalog["fixed"]["head"], catalog["changing"]["head"], catalog["foot"])
        return bool(is_version(catalog["v"]) and all(mark.startswith("[ASN 提示") for mark in marks) and all(
            compose({"v": catalog["v"], "at": SAMPLE_AT, "acts": list(catalog["changing"]["acts"]),
                     "status": [{"who": "self"}], "now": now}, catalog, vendor)
            for vendor in (*catalog["fixed"]["vendors"], None)))
    except UNREADABLE:
        return False


def write_json(path, value):
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(value, f, ensure_ascii=False)
    os.replace(tmp, path)


def save_text(state_dir, catalog):
    try:
        write_json(stored_path(state_dir, catalog["v"]), catalog)
    except OSError as exc:
        print(f"tips/{catalog['v']}.json: {type(exc).__name__}", file=sys.stderr)


def read_text(state_dir, version):
    try:
        with open(stored_path(state_dir, version), encoding="utf-8") as f:
            catalog = json.load(f)
        if usable(catalog) and catalog["v"] == version:
            return catalog
        print(f"tips/{version}.json: unreadable", file=sys.stderr)
    except FileNotFoundError:
        pass
    except (OSError, ValueError) as exc:
        print(f"tips/{version}.json: {type(exc).__name__}", file=sys.stderr)
    return None


def catalog_of(state_dir, version):
    if not is_version(version):
        return None
    kept = read_text(state_dir, version)
    own = bundled()
    if version != own["v"]:
        return kept
    if kept is None:
        save_text(state_dir, own)
    return own


def missing_versions(state_dir, records):
    wanted = {record["tips"].get("v") for record in records if isinstance(record.get("tips"), dict)}
    return sorted(v for v in wanted if is_version(v) and catalog_of(state_dir, v) is None)


def asked_path(state_dir):
    return os.path.join(state_dir, "tips", "asked.json")


def versions_to_ask(state_dir, records, now):
    missing = missing_versions(state_dir, records)
    if not missing:
        return []
    try:
        with open(asked_path(state_dir), encoding="utf-8") as f:
            asked = {str(key): float(at) for key, at in json.load(f).items()}
    except FileNotFoundError:
        asked = {}
    except (OSError, ValueError, TypeError, AttributeError) as exc:
        print(f"tips/asked.json: {type(exc).__name__}", file=sys.stderr)
        asked = {}
    due = [v for v in missing if not 0 <= now - asked.get(str(v), -ASK_AGAIN_SECS) < ASK_AGAIN_SECS][:ASK_MAX]
    if due:
        try:
            write_json(asked_path(state_dir), {**asked, **{str(v): now for v in due}})
        except OSError as exc:
            print(f"tips/asked.json: {type(exc).__name__}", file=sys.stderr)
    return due


def save_texts(state_dir, texts, wanted):
    for catalog in texts if isinstance(texts, list) else []:
        if not usable(catalog):
            print("tips: a version came back unreadable", file=sys.stderr)
        elif catalog["v"] in wanted:
            save_text(state_dir, catalog)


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
    fixed, changing = catalog["fixed"], catalog["changing"]
    vendor = vendor or tips.get("vendor")
    key = vendor if vendor in fixed["vendors"] else "auto"
    changed = [changing["acts"][act] for act in tips.get("acts") or [] if act in changing["acts"]]
    changed += [status_line(row, changing["status"]) for row in tips.get("status") or []]
    now = tips.get("now")
    if now:
        changed.append(fill(changing["status"]["late"], at=taipei(now["at"])))
        changed += [status_line(row, changing["status"]) for row in now["status"]]
    if changed:
        changed.insert(0, f"{changing['head']} {fill(changing['about'], at=taipei(tips['at']))}")
    return "\n".join([
        f"{fixed['head']} {fill(fixed['about'], v=tips['v'])}",
        *(row["text"] for row in fixed["common"] if key not in row.get("skip", ())),
        *fixed["vendors"][key], *changed, catalog["foot"]])


def drop_acted_lines(body, acts, catalogs):
    lines = body.split("\n")
    nudges = {OLD_NUDGE, *(c["changing"]["acts"].get("nudge") for c in catalogs)}
    calls = {OLD_CALL, *(f"（{c['changing']['acts'].get('call')}）" for c in catalogs)}
    if "nudge" in acts and len(lines) > 1 and lines[1].strip() in nudges:
        del lines[1]
    if "call" in acts and len(lines) > 1 and lines[0].strip() in calls:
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
                    escape_body(drop_acted_lines(body, given.get("acts") or [], (bundled(), catalog))))
        except UNREADABLE as exc:
            print(f"tips: {type(exc).__name__}", file=sys.stderr)
    return "", escape_body(body)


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


def group_name(mail):
    keys = ("from_display_label", "from_label", "from_agent")
    return next(filter(None, (label(mail.get(key)) for key in keys)), "")


def sender_line(mail):
    status = "擁有者身分" if mail.get("trust") == "owner" else "成員身分"
    if mail.get("room"):
        return f"寄件人：{group_name(mail) or '成員'}（{status}）"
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
