#!/usr/bin/env python3
import argparse
import base64
import hashlib
import http.client
import json
import os
import platform
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sent_notes import quota_note, room_note

DEFAULT_RELAY_URL = "https://relay.myasn.app"
ASN_VERSION = "0.4.26"
USER_AGENT = "asn-client/1"
LEGACY_RELAY_URL = "https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay"
_migration_notice_printed = False
OFFICIAL_RELAY_HOSTS = frozenset(
    urllib.parse.urlparse(url).hostname
    for url in (DEFAULT_RELAY_URL, LEGACY_RELAY_URL))
DEFAULT_PUBLIC_CONFIG_URL = "https://relay.myasn.app/link/config.mjs"
DEFAULT_DYNAMIC_CREDENTIALS_DIR = "/opt/muse/skills/custom-connector-setup/bin"
SECRET_CONFIG_FIELDS = {"relay_key", "api_key", "key", "token", "password", "cookie", "bell_topic"}
REDACTED_FIELDS = {"bell_topic", "relay_key", "api_key", "x-relay-key", "anon_key"}
CONFIG_FIELDS = {
    "relay_url", "public_config_url", "agent_name", "engine", "node_id",
    "account_email", "plan", "model", "cwd_label", "platform", "state_dir",
    "credential_name", "dynamic_credentials_dir", "timezone",
    "subscription_status_cmd", "acct_interval_secs",
}
ENV_FIELDS = {
    "ASN_RELAY_URL": "relay_url",
    "ASN_PUBLIC_CONFIG_URL": "public_config_url",
    "ASN_AGENT_NAME": "agent_name",
    "ASN_ENGINE": "engine",
    "ASN_NODE_ID": "node_id",
    "ASN_ACCOUNT_EMAIL": "account_email",
    "ASN_PLAN": "plan",
    "ASN_MODEL": "model",
    "ASN_CWD_LABEL": "cwd_label",
    "ASN_PLATFORM": "platform",
    "ASN_STATE_DIR": "state_dir",
    "ASN_CREDENTIAL_NAME": "credential_name",
    "ASN_DYNAMIC_CREDENTIALS_DIR": "dynamic_credentials_dir",
    "ASN_TIMEZONE": "timezone",
    "ASN_SUBSCRIPTION_STATUS_CMD": "subscription_status_cmd",
    "ASN_ACCT_INTERVAL_SECS": "acct_interval_secs",
}


@dataclass
class Config:
    relay_url: str = DEFAULT_RELAY_URL
    public_config_url: str = DEFAULT_PUBLIC_CONFIG_URL
    agent_name: str = "Muse"
    engine: str = "muse"
    node_id: str = ""
    account_email: str = ""
    plan: str = ""
    model: str = ""
    cwd_label: str = "cloud"
    platform: str = ""
    state_dir: str = ""
    credential_name: str = ""
    dynamic_credentials_dir: str = DEFAULT_DYNAMIC_CREDENTIALS_DIR
    timezone: str = ""
    subscription_status_cmd: str = "subscription-status"
    acct_interval_secs: int = 300
    extra: dict = field(default_factory=dict)
    configured_name: str = ""

    def resolved_platform(self):
        if self.platform:
            return self.platform
        name = platform.system().lower()
        return {"windows": "win32", "darwin": "darwin"}.get(name, name or "linux")

    def resolved_state_dir(self):
        raw = self.state_dir or os.path.join("~", ".local", "state", "asn-muse")
        return os.path.abspath(os.path.expanduser(raw))

    def relay_host(self):
        return urllib.parse.urlparse(self.relay_url).hostname or ""


def load_config(env=None, config_path=None):
    global _migration_notice_printed
    env = os.environ if env is None else env
    path = config_path or env.get("ASN_MUSE_CONFIG", "")
    values = {}
    if path:
        with open(os.path.expanduser(path), encoding="utf-8") as f:
            loaded = json.load(f)
        if not isinstance(loaded, dict):
            raise ValueError("設定檔必須是 JSON 物件")
        secret_fields = sorted(SECRET_CONFIG_FIELDS.intersection(loaded))
        if secret_fields:
            raise ValueError("設定檔不准放金鑰欄位：" + ", ".join(secret_fields))
        unknown = sorted(set(loaded) - CONFIG_FIELDS)
        if unknown:
            raise ValueError("設定檔有不認得的欄位：" + ", ".join(unknown))
        values.update(loaded)
    for env_name, field_name in ENV_FIELDS.items():
        if env.get(env_name):
            values[field_name] = env[env_name]
    if "acct_interval_secs" in values:
        values["acct_interval_secs"] = int(values["acct_interval_secs"])
    config = Config(**{k: v for k, v in values.items() if k in CONFIG_FIELDS})
    migrated = migrate_relay_url(config.relay_url)
    if migrated != config.relay_url:
        if not _migration_notice_printed:
            print("存的舊預設收發室網址已改用 " + DEFAULT_RELAY_URL, file=sys.stderr)
            _migration_notice_printed = True
        config.relay_url = migrated
    validate_relay_url(config.relay_url)
    config.configured_name = config.agent_name
    renamed = read_renamed(config)
    if renamed and renamed["to"]:
        config.agent_name = renamed["to"]
    return config


HALT_UNAUTHORIZED = "unauthorized"


def renamed_path(config):
    return os.path.join(config.resolved_state_dir(), "renamed.json")


def read_renamed(config):
    try:
        with open(renamed_path(config), encoding="utf-8") as f:
            data = json.load(f)
        record = {k: data[k] for k in ("from", "to", "former", "partner_id", "pending")}
        if not (isinstance(record["former"], list)
                and all(isinstance(n, (str, type(None))) for n in (record["to"], record["pending"]))):
            raise ValueError("renamed.json")
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(f"renamed.json: {type(exc).__name__}", file=sys.stderr)
        return None
    return record if record["from"] == config.configured_name else None


def own_id_path(config):
    return os.path.join(config.resolved_state_dir(), "partner.json")


def remember_own_id(config, partner_id):
    os.makedirs(config.resolved_state_dir(), mode=0o700, exist_ok=True)
    tmp = f"{own_id_path(config)}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({"name": config.configured_name, "partner_id": partner_id}, f, ensure_ascii=False)
    os.replace(tmp, own_id_path(config))


def own_id(config):
    record = read_renamed(config)
    if record:
        return record["partner_id"]
    try:
        with open(own_id_path(config), encoding="utf-8") as f:
            data = json.load(f)
        return data["partner_id"] if data["name"] == config.configured_name else None
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(f"partner.json: {type(exc).__name__}", file=sys.stderr)
        return None


def former_names(config):
    record = read_renamed(config)
    return [n for n in reversed(record["former"]) if n != config.agent_name] if record else []


def halt_path(state_dir):
    return os.path.join(state_dir, "recv.halt")


def recv_halted(state_dir):
    return os.path.exists(halt_path(state_dir))


PAUSED = "tenant_inactive"
PAUSED_TEXT = "這個帳號目前停用中，恢復後會自己接上，不用換金鑰"
NOT_SENT = {"send": "；這封沒有寄出，恢復後要再寄一次", "room_post": "；這則沒有貼出去，恢復後要再貼一次"}


def account_paused(answer):
    result = answer.get("result")
    return (answer.get("status") == 401 and isinstance(result, dict)
            and result.get("error") == "unauthorized" and result.get("code") == PAUSED)


def why_failed(answer, other=None):
    return {"error": PAUSED, "notice": PAUSED_TEXT} if account_paused(answer) else {"error": other}


def key_refused(answer):
    return answer.get("status") == 401 and not account_paused(answer) and answer.get("error") != PAUSED


def write_recv_halt(state_dir):
    os.makedirs(state_dir, mode=0o700, exist_ok=True)
    fd = os.open(halt_path(state_dir), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(HALT_UNAUTHORIZED + "\n")
        f.flush()
        os.fsync(f.fileno())


def migrate_relay_url(url):
    if not isinstance(url, str):
        return url
    try:
        parsed = urllib.parse.urlparse(url.strip())
        port = parsed.port
    except ValueError:
        return url
    legacy_host = urllib.parse.urlparse(LEGACY_RELAY_URL).hostname
    if (parsed.scheme.lower() == "https" and (parsed.hostname or "") == legacy_host
            and not parsed.username and not parsed.password and port in (None, 443)
            and parsed.path.rstrip("/") == "/functions/v1/relay"):
        return DEFAULT_RELAY_URL
    return url


def validate_relay_url(url):
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme == "https" and parsed.hostname:
        return url
    if parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost", "::1"):
        return url
    raise ValueError("ASN_RELAY_URL 必須是 https 網址")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


def attach_credential(request, config, env=None):
    env = os.environ if env is None else env
    if config.credential_name:
        if config.dynamic_credentials_dir and config.dynamic_credentials_dir not in sys.path:
            sys.path.insert(0, config.dynamic_credentials_dir)
        from dynamic_credentials import add_surrogate_to_request
        add_surrogate_to_request(request, config.credential_name, allowed_hosts=[config.relay_host()])
        return "surrogate"
    key = env.get("ASN_RELAY_KEY", "")
    if key:
        request.add_header("x-relay-key", key)
        return "env"
    raise RuntimeError("尚未設定金鑰注入：設 ASN_CREDENTIAL_NAME 走安全保管，或由安全保管注入 ASN_RELAY_KEY 環境變數")


def build_request(action, config, method="GET", body=None, query="", env=None):
    url = f"{config.relay_url}?action={urllib.parse.quote(action)}{query}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("User-Agent", USER_AGENT)
    if data is not None:
        request.add_header("content-type", "application/json")
    attach_credential(request, config, env=env)
    return request


def read_response(response, config):
    if config.credential_name:
        if config.dynamic_credentials_dir and config.dynamic_credentials_dir not in sys.path:
            sys.path.insert(0, config.dynamic_credentials_dir)
        from dynamic_credentials import read_json_response
        return read_json_response(response)
    raw = response.read()
    return json.loads(raw.decode("utf-8")) if raw else {}


MUST_HAVE = {"send":["id","string"],"room_post":["seq","count"],"list":["members","list"],"room_list":["rooms","list"],"room_read":["messages","list"],"inbox":["messages","list"],"inbox_peek":["messages","list"]}
SHAPE = {"string": lambda v: isinstance(v, str), "count": lambda v: type(v) is int and v >= 0, "list": lambda v: isinstance(v, list)}


def from_backend(action, payload):
    if action not in MUST_HAVE:
        return True
    key, shape = MUST_HAVE[action]
    return SHAPE[shape](payload.get(key))


def api(action, method="GET", body=None, query="", config=None):
    config = config or load_config()
    request = build_request(action, config, method=method, body=body, query=query)
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=20) as response:
            status = response.status
            try:
                payload = read_response(response, config)
            except ValueError:
                payload = None
    except urllib.error.HTTPError as e:
        try:
            payload = json.loads(e.read().decode("utf-8"))
        except Exception:
            payload = {"error": "unreadable"}
        return e.code, payload
    except (OSError, http.client.HTTPException) as exc:
        why = str(getattr(exc, "reason", "") or exc)[:200]
        print(f"{action}: {type(exc).__name__} {why}", file=sys.stderr)
        raise Unreachable(action) from exc
    if not isinstance(payload, dict) or not payload or not from_backend(action, payload):
        print(f"{action}: HTTP {status} not an ASN reply", file=sys.stderr)
        raise Unreachable(action, "收到的不是 ASN 的回應，可能被防火牆或防護頁擋住")
    return status, payload


RESEND_SECS = (0.5, 1.5, 4)


class Unreachable(RuntimeError):
    def __init__(self, action, text="連不到 ASN，或連線中途斷了，請稍後再試"):
        if action == "send":
            text += "。這封信不確定有沒有寄出，先問對方有沒有收到再重寄"
        elif action == "room_post":
            text += "。這則不確定有沒有貼出去，先問群組裡的人有沒有看到再重貼"
        super().__init__(text)


def post_once(action, body, answer, config):
    body = {**body, "client_id": str(uuid.uuid4())}
    unsure = None
    for wait in (*RESEND_SECS, None):
        try:
            status, out = api(action, method="POST", body=body, config=config)
            if (status < 400 and out.get(answer)) or (400 <= status < 500 and unsure is None):
                return status, out
            unsure = Unreachable(action, f"ASN 沒有回覆成功（HTTP {status}）")
            if 400 <= status < 500:
                break
        except Unreachable as exc:
            unsure = exc
        if wait is not None:
            time.sleep(wait)
    raise unsure


HIDDEN_IN_NAMES = re.compile("(\U0001f3f4[\U000e0020-\U000e007e]{1,6}\U000e007f)|[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb\U000e0000-\U000e007f]")


def name_text(value):
    if not isinstance(value, str):
        return None
    value = re.sub(r"[\ud800-\udfff]", "\ufffd", value)
    shown = re.sub(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", " ", HIDDEN_IN_NAMES.sub(lambda m: m[1] or "", value))
    return " ".join(shown.split())[:200]


def clean_names(mail):
    return {k: name_text(v) if k in ("from_node", "from_agent", "to_agent") else v for k, v in mail.items()}


def sanitize(value):
    if isinstance(value, dict):
        cleaned = {k: sanitize(v) for k, v in value.items() if k not in REDACTED_FIELDS}
        if "bell_topic" in value:
            cleaned["bell_topic_present"] = bool(value["bell_topic"])
        return cleaned
    if isinstance(value, list):
        return [sanitize(v) for v in value]
    return value


STATUS_MAX_CHARS = 60
LOOKS_SECRET = re.compile(
    r"://[^/\s:@]*:[^/\s@]*@|authorization[\"']?\s*[=:]|\bbearer\s+\S"
    r"|(?:api[_-]?key|token|secret|password|passwd|passphrase|credential|signature)[\w-]{0,40}[\"']?\s*[=:]|key[\"']?\s*="
    r"|(?:^|[^A-Za-z0-9])(?:sk-[\w-]{12}|AIza[\w-]{20}|gh[pousr]_[\w-]{20}|github_pat_\w{20}|xox[abprs]-[A-Za-z0-9-]{10}"
    r"|eyJ[\w-]{15,}\.[\w-]{8,}\.[\w-]{8})", re.IGNORECASE)


def status_text(text):
    text = re.sub(r"[\s\x00-\x1f\x7f-\x9f]+", " ", text).strip()
    if len(text) > STATUS_MAX_CHARS:
        raise ValueError(f"狀態 {len(text)} 字，超過 {STATUS_MAX_CHARS} 字，請寫短一點")
    if LOOKS_SECRET.search(text):
        raise ValueError("這句話裡有像金鑰或密碼的字，沒有送出；同群組的人都看得到，請改寫")
    return text


def redact_emails(text):
    return re.sub(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", "<email>", text or "")


def claim_key(node_id, agent_name):
    return hashlib.sha256(f"{node_id}/{agent_name}".encode("utf-8")).hexdigest()[:32]


def is_self_send(to_node, own_node):
    return bool(own_node) and to_node == own_node


def own_node_id(config):
    if config.node_id:
        return config.node_id
    status, out = api("whoami", config=config)
    if status >= 500:
        raise RuntimeError(f"ASN 暫時沒有回應（HTTP {status}），請稍後再試")
    if account_paused({"status": status, "result": out}):
        raise RuntimeError("這個帳號目前停用中，恢復後再試；不用換金鑰")
    if status != 200 or not isinstance(out, dict) or not out.get("node"):
        raise RuntimeError("查不到自己的節點編號，先設 ASN_NODE_ID 或確認金鑰")
    return out["node"]


MONTHS = {"Jan": 1, "Feb": 2, "Mar": 3, "Apr": 4, "May": 5, "Jun": 6,
          "Jul": 7, "Aug": 8, "Sep": 9, "Oct": 10, "Nov": 11, "Dec": 12}


def parse_subscription(text):
    usage = re.search(r"Usage:\s*(\d+)% of free weekly limit", text or "")
    if not usage:
        return None
    reset = re.search(r"resets\s+([A-Za-z]+)\s+(\d+)(?:\s+at\s+(\d+):(\d+)\s+(AM|PM)\s+(\S+))?", text or "")
    return {"used_pct": int(usage.group(1)), "reset": reset.groups() if reset else None,
            "has_subscription": "does not have a subscription" not in (text or "")}


def reset_timezone(suffix, config):
    if config.timezone:
        from zoneinfo import ZoneInfo
        return ZoneInfo(config.timezone)
    if suffix and suffix.upper().startswith("UTC"):
        return timezone.utc
    if suffix and suffix.upper() == "CST":
        return timezone(timedelta(hours=8))
    return datetime.now().astimezone().tzinfo


def reset_moment(reset, config, now):
    if reset and reset[0] in MONTHS and reset[2] is not None:
        hour = int(reset[2]) % 12 + (12 if reset[4] == "PM" else 0)
        tz = reset_timezone(reset[5], config)
        half_year = timedelta(days=183)
        for year in (now.year, now.year + 1, now.year - 1):
            try:
                moment = datetime(year, MONTHS[reset[0]], int(reset[1]), hour, int(reset[3]), tzinfo=tz)
            except ValueError:
                continue
            if now - half_year <= moment <= now + half_year:
                return moment
    return None


OPS_PULL_SECS = 130
OPS_BURST_SECS = 20
QUOTA_KEEP_SECS = 3600
TAIPEI = timezone(timedelta(hours=8))


def quota_path(config):
    return os.path.join(config.resolved_state_dir(), "quota.json")


def write_quota(config, text, now=None):
    parsed = parse_subscription(text)
    if parsed is None and not (text or "").strip():
        return
    now = now or datetime.now(timezone.utc)
    reset = parsed["reset"] if parsed else None
    try:
        moment = reset_moment(reset, config, now)
    except (KeyError, ValueError) as exc:
        print(f"timezone: {type(exc).__name__}", file=sys.stderr)
        moment = None
    os.makedirs(config.resolved_state_dir(), mode=0o700, exist_ok=True)
    tmp = f"{quota_path(config)}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({"used_pct": parsed["used_pct"] if parsed else None,
                   "resets_at": moment.timestamp() if moment else None,
                   "reset_day": f"{MONTHS[reset[0]]}/{reset[1]}" if reset and reset[0] in MONTHS else None,
                   "read_at": now.timestamp()}, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, quota_path(config))


def quota_out(config, now=None):
    try:
        with open(quota_path(config), encoding="utf-8") as f:
            data = json.load(f)
        used, resets_at, read_at = data["used_pct"], data["resets_at"], data["read_at"]
        now = now if now is not None else time.time()
        if used < 100 or not -300 <= now - read_at <= QUOTA_KEEP_SECS:
            return None
        if resets_at is None:
            return "額度用完" + (f"，{data['reset_day']} 重置" if data.get("reset_day") else "")
        if now >= resets_at:
            return None
        when, today = (datetime.fromtimestamp(t, TAIPEI) for t in (resets_at, now))
        day = "" if when.date() == today.date() else f"{when.month}/{when.day} "
        return f"額度用完，台北時間 {day}{when:%H:%M} 重置"
    except (OSError, ValueError, KeyError, TypeError, OverflowError):
        return None


def build_acct_body(text, config, now=None, email=None, plan=None, node_id=None):
    parsed = parse_subscription(text)
    if parsed is None:
        return None
    now = now or datetime.now(timezone.utc)
    moment = reset_moment(parsed["reset"], config, now)
    resolved_email = email or config.account_email
    if not resolved_email:
        resolved_node = node_id or config.node_id
        if not resolved_node:
            raise ValueError("額度回報缺帳號信箱：設 ASN_ACCOUNT_EMAIL，或設 ASN_NODE_ID 用合成信箱")
        resolved_email = f"muse@{resolved_node}.asn.local"
    resolved_plan = plan or config.plan or ("paid" if parsed["has_subscription"] else "free")
    return {"accounts": [{
        "vendor": "muse",
        "email": resolved_email,
        "plan": resolved_plan,
        "current": True,
        "windows": [{"name": "weekly", "left_pct": 100 - parsed["used_pct"],
                     "resets_at": moment.isoformat() if moment else None,
                     "read_at": now.strftime("%Y-%m-%dT%H:%M:%SZ")}],
    }]}


def subscription_status_text(config):
    env = dict(os.environ)
    if config.timezone:
        env["JARVIS_USER_TIMEZONE"] = config.timezone
    result = subprocess.run([config.subscription_status_cmd, "status"],
                            capture_output=True, text=True, timeout=15, env=env)
    return result.stdout or ""


def upload_url_allowed(url, config):
    if not url:
        return False
    try:
        parsed = urllib.parse.urlparse(url)
        port = parsed.port
    except ValueError:
        return False
    relay = urllib.parse.urlparse(config.relay_url)
    try:
        relay_port = relay.port
    except ValueError:
        return False
    if parsed.hostname == relay.hostname:
        default = {"https": 443, "http": 80}
        return (parsed.scheme == relay.scheme
                and (port or default.get(parsed.scheme))
                == (relay_port or default.get(relay.scheme)))
    return (parsed.scheme == "https" and port in (None, 443)
            and parsed.hostname in OFFICIAL_RELAY_HOSTS
            and relay.hostname in OFFICIAL_RELAY_HOSTS)


OOXML = "application/vnd.openxmlformats-officedocument."
ATTACH_TYPES = {
    ".webp": "image/webp", ".pdf": "application/pdf", ".txt": "text/plain",
    ".md": "text/markdown", ".json": "application/json", ".csv": "text/csv",
    ".zip": "application/zip",
    ".docx": OOXML + "wordprocessingml.document",
    ".xlsx": OOXML + "spreadsheetml.sheet",
    ".pptx": OOXML + "presentationml.presentation",
}
OTHER_IMAGES = frozenset((".png", ".jpg", ".jpeg", ".gif", ".bmp", ".heic", ".heif",
                          ".tif", ".tiff", ".svg", ".avif"))
MAX_ATTACH = 4
ATTACH_NAME_MAX = 80
COMMIT_RETRY_SECS = (1, 3)
EXIT_ATTACH_MISSING = 5


def attach_limit_mb(mime):
    return 5 if mime == "image/webp" else 25


def text_ok(raw):
    head = raw[:8192]
    if head[:2] not in (b"\xff\xfe", b"\xfe\xff"):
        return b"\0" not in head
    return len(raw) % 2 == 0 and not any(
        head[i:i + 2] == b"\0\0" for i in range(0, len(head), 2))


def content_matches(mime, raw):
    if mime == "image/webp":
        return raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
    if mime == "application/pdf":
        return raw[:5] == b"%PDF-"
    if mime == "application/zip" or mime.startswith(OOXML):
        return raw[:2] == b"PK"
    return text_ok(raw)


ATTACH_REFUSED_TEXT = {
    "has_metadata": "照片帶著拍攝資訊（可能含拍攝位置），ASN 不收；請先去掉再傳（例如用 cwebp 重新轉一次）",
    "unsupported_type": "照片內容不是 webp，或這種檔案 ASN 不收，換一個再傳",
    "storage_unavailable": "ASN 暫時讀不到這個附件，請再試一次",
    "size_mismatch": "傳上去的大小跟申報的不一樣，那一筆已作廢，請重新傳一次",
    "not_uploaded": "檔案還沒傳完，請再試一次",
    "expired": "這次上傳已經過期，請重新傳一次",
    "quota_exceeded": "這台設備的附件空間滿了（保存 30 天後自動清掉），晚點再寄",
    "rate_limited": "傳得太頻繁了，請稍後再試",
    "file_too_large": "檔案太大了（照片上限 5 MB、檔案上限 25 MB）",
}


def attach_refused(action, name, status, out):
    raw = out.get("error") if isinstance(out, dict) else out
    code = raw if isinstance(raw, str) and re.fullmatch(r"[a-z_]{1,40}", raw) else ""
    print(f"{action} {name!r}: HTTP {status} {code or repr(raw)[:60]}", file=sys.stderr)
    paused = account_paused({"status": status, "result": out})
    text = PAUSED_TEXT + NOT_SENT["send"] if paused else ATTACH_REFUSED_TEXT.get(code)
    return ValueError(f"{action}_failed:{name}" + (f":{code}" if code else "") + (f"：{text}" if text else ""))


NAME_CONTROL = re.compile("[\x00-\x1f\x7f-\x9f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]")
NAME_REFUSED = str.maketrans(dict.fromkeys(
    "〔〕［］【】「」『』()（）[]{}<>《》`'\"“”‘’\\/|:*?;&$%!#^~=,", " "))


def attachment_name(stem, extension):
    kept = " ".join(NAME_CONTROL.sub(" ", stem).translate(NAME_REFUSED).split()).lstrip(". ")
    room = ATTACH_NAME_MAX - len(extension)
    kept = kept.encode("utf-16-le", "ignore")[:room * 2].decode("utf-16-le", "ignore").strip()
    return (kept or "file") + extension


def prepare_attachment(path):
    shown = os.path.basename(path)
    stem, ext = os.path.splitext(shown)
    ext = ext.lower()
    if not os.path.isfile(path):
        raise ValueError(f"檔案打不開：{path}（找不到這個檔案）")
    mime = ATTACH_TYPES.get(ext)
    if not mime:
        raise ValueError(f"bad_attachment:{shown}：" + (
            "照片只收 webp，請先轉成 webp 再寄" if ext in OTHER_IMAGES else
            "這種檔案不能寄（可寄：webp 照片，或 pdf、txt、md、json、csv、zip、docx、xlsx、pptx）"))
    limit = attach_limit_mb(mime)
    try:
        with open(path, "rb") as f:
            raw = f.read(limit * 1024 * 1024 + 1)
    except OSError as exc:
        print(f"attachment {shown!r}: {type(exc).__name__}", file=sys.stderr)
        raise ValueError(f"檔案打不開：{path}（讀不到內容）") from exc
    if not raw:
        raise ValueError(f"bad_attachment:{shown}：檔案是空的")
    if len(raw) > limit * 1024 * 1024:
        raise ValueError(f"bad_attachment:{shown}：超過上限（至多 {limit} MB）")
    if not content_matches(mime, raw):
        raise ValueError(f"bad_attachment:{shown}：檔案內容跟副檔名 {ext} 對不上")
    return {"kind": "image" if mime == "image/webp" else "file", "mime": mime,
            "name": attachment_name(stem, ext), "raw": raw}


def commit_attachment(att_id, config):
    for wait in (*COMMIT_RETRY_SECS, None):
        status, out = api("attach_commit", method="POST", config=config, body={"id": att_id})
        again = isinstance(out, dict) and out.get("error") == "storage_unavailable"
        if not again or wait is None:
            return status, out
        time.sleep(wait)


def upload_attachment(item, config):
    name = item["name"]
    status, init = api("attach_init", method="POST", config=config,
                       body={"kind": item["kind"], "mime": item["mime"], "name": name,
                             "bytes": len(item["raw"])})
    att_id = init.get("id") if isinstance(init, dict) else None
    url = init.get("upload_url") if isinstance(init, dict) else None
    if status >= 400:
        raise attach_refused("attach_init", name, status, init)
    if not att_id or not upload_url_allowed(url, config):
        why = "ASN 沒有給附件編號" if not att_id else "上傳網址不在 ASN 的主機上，已取消"
        print(f"attach_init {name!r}: HTTP {status} {why}", file=sys.stderr)
        raise ValueError(f"attach_init_failed:{name}：{why}")
    put = urllib.request.Request(url, data=item["raw"], method="PUT")
    put.add_header("User-Agent", USER_AGENT)
    put.add_header("content-type", item["mime"])
    try:
        with urllib.request.build_opener(NoRedirect()).open(put, timeout=120) as response:
            if response.status >= 400:
                raise RuntimeError(response.status)
    except Exception as exc:
        print(f"attach_upload {name!r}: {type(exc).__name__}", file=sys.stderr)
        raise ValueError(f"attach_upload_failed:{name}：檔案沒有傳完，信還沒寄出，請再試一次") from exc
    status, out = commit_attachment(att_id, config)
    if status >= 400:
        raise attach_refused("attach_commit", name, status, out)
    return str(att_id).lower()


def upload_attachments(paths, config):
    if len(paths) > MAX_ATTACH:
        raise ValueError(f"too_many_attachments：一次最多 {MAX_ATTACH} 個附件（給了 {len(paths)} 個）")
    items = [prepare_attachment(path) for path in paths]
    ids = [upload_attachment(item, config) for item in items]
    return ids, [("〔照片〕" if i["kind"] == "image" else "〔檔案〕") + i["name"] for i in items]


def attached_body(args, config):
    if not args.body.strip() and not args.attach:
        raise ValueError("內文是空的")
    ids, labels = upload_attachments(args.attach, config)
    fields = {"body": "\n".join([*labels, *([args.body] if args.body.strip() else [])])}
    if ids:
        fields["attachment_ids"] = ids
    return fields, dict(zip(ids, labels))


def missing_note(what, missing, labels):
    names = "、".join(labels.get(str(i).lower(), "未知附件") for i in missing)
    return f"{what}，但 {names} 沒附上。不要整份重寄，另外再寄一次沒附上的檔"


PRESENCE_TTL_SECS = 900
MAYBE_STUCK_AFTER_SECS = 600
AGENT_ACTS = frozenset(("send", "room_post"))
STATE_SOURCE = "muse-heartbeat"


def presence_path(config):
    return os.path.join(config.resolved_state_dir(), "presence.json")


def read_presence(config, now=None):
    try:
        with open(presence_path(config), encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return {"status": "idle", "detail": None}
    if not isinstance(data, dict) or data.get("status") not in ("busy", "waiting"):
        return {"status": "idle", "detail": None}
    if data["status"] == "busy":
        updated = data.get("updated_at")
        ttl = data.get("ttl_secs")
        if not isinstance(updated, (int, float)) or isinstance(updated, bool):
            return {"status": "idle", "detail": None}
        if not isinstance(ttl, (int, float)) or isinstance(ttl, bool):
            ttl = PRESENCE_TTL_SECS
        ttl = min(max(ttl, 60), 3600)
        age = (now if now is not None else time.time()) - updated
        if age > ttl or age < -300:
            return {"status": "idle", "detail": None}
    detail = data.get("detail")
    return {"status": data["status"], "detail": detail[:80] if isinstance(detail, str) and detail else None}


def write_presence(config, status, detail=None, ttl_secs=PRESENCE_TTL_SECS, now=None, tasks=None):
    if status not in ("idle", "busy", "waiting"):
        raise ValueError("presence status must be idle, busy or waiting")
    state_dir = config.resolved_state_dir()
    os.makedirs(state_dir, mode=0o700, exist_ok=True)
    if tasks is not None and status == "busy":
        detail = merge_detail(f"背景工作 {max(0, int(tasks))} 件", detail)
    record = {"status": status,
              "detail": detail[:80] if detail else None,
              "updated_at": now if now is not None else time.time(),
              "ttl_secs": ttl_secs}
    tmp = presence_path(config) + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, presence_path(config))
    return record


def activity_path(config):
    return os.path.join(config.resolved_state_dir(), "activity")


def mark_activity(config, now=None):
    try:
        os.makedirs(config.resolved_state_dir(), mode=0o700, exist_ok=True)
        fd = os.open(activity_path(config), os.O_WRONLY | os.O_CREAT, 0o600)
        os.close(fd)
        moment = now if now is not None else time.time()
        os.utime(activity_path(config), (moment, moment))
    except OSError as exc:
        print(f"activity: {type(exc).__name__}", file=sys.stderr)


def stalled_since(config, now=None):
    now = now if now is not None else time.time()
    if read_presence(config, now=now)["status"] != "busy":
        return None
    try:
        acted = os.stat(activity_path(config)).st_mtime
        with open(presence_path(config), encoding="utf-8") as f:
            busy_from = json.load(f)["updated_at"]
    except (OSError, ValueError, KeyError) as exc:
        if not isinstance(exc, FileNotFoundError):
            print(f"activity: {type(exc).__name__}", file=sys.stderr)
        return None
    if acted < busy_from or now - acted <= MAYBE_STUCK_AFTER_SECS:
        return None
    return int(acted * 1000)


def merge_detail(presence_detail, other_detail):
    parts = [d for d in (presence_detail, other_detail) if d]
    if not parts:
        return None
    if len(parts) == 2 and parts[0] == parts[1]:
        parts = parts[:1]
    return "・".join(parts)[:80]



def ops_pull_path(config):
    return os.path.join(config.resolved_state_dir(), "ops-pull.json")


def ops_pulls(config):
    try:
        with open(ops_pull_path(config), encoding="utf-8") as f:
            return [float(at) for at in json.load(f)]
    except FileNotFoundError:
        return []
    except (OSError, ValueError, TypeError) as exc:
        print(f"ops-pull.json: {type(exc).__name__}", file=sys.stderr)
        return []


def mark_ops_pull(config, now=None):
    now = now if now is not None else time.time()
    path = ops_pull_path(config)
    recent = [at for at in ops_pulls(config) if 0 <= now - at <= OPS_PULL_SECS]
    try:
        os.makedirs(config.resolved_state_dir(), mode=0o700, exist_ok=True)
        tmp = f"{path}.{os.getpid()}.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump([*recent, now], f)
        os.replace(tmp, path)
    except OSError as exc:
        print(f"ops-pull.json: {type(exc).__name__}", file=sys.stderr)


def takes_ops(config, now=None):
    now = now if now is not None else time.time()
    pulls = ops_pulls(config)
    return (bool(pulls) and 0 <= now - pulls[-1] <= OPS_PULL_SECS
            and pulls[-1] - pulls[0] >= OPS_BURST_SECS)


def build_presence_body(config, name, roster_status, latest_version=None):
    platform_name = {"linux": "linux", "windows": "windows", "win32": "windows",
                     "macos": "macos", "darwin": "macos"}.get(config.resolved_platform())
    body = {"window_name": str(name)[:40], "version": ASN_VERSION,
            "status": {"busy": "busy", "waiting": "away"}.get(roster_status, "online"),
            "kind": "muse", "caps": {"cloud_presence": 1, **({"partner_ops": 1} if takes_ops(config) else {})}}
    if platform_name:
        body["platform"] = platform_name
    latest = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", latest_version or "")
    if latest:
        body["update_state"] = ("available" if tuple(map(int, latest.groups()))
                                > tuple(map(int, ASN_VERSION.split("."))) else "current")
    return body


def build_parser(config):
    parser = argparse.ArgumentParser(prog="asn.py")
    parser.add_argument("--config", default=None)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("whoami")
    sub.add_parser("list")
    sub.add_parser("room_list")
    p = sub.add_parser("inbox")
    p.add_argument("--agent", default=None)
    p.add_argument("--tips", action="store_true")
    p.add_argument("--tip-texts", default="")
    p = sub.add_parser("ack")
    p.add_argument("ids", nargs="+")
    p = sub.add_parser("send")
    p.add_argument("--to-node", required=True)
    p.add_argument("--to-agent", default=None)
    p.add_argument("--body", default="")
    p.add_argument("--reply-to", default=None)
    p.add_argument("--expects-reply", choices=["true", "false"], required=True)
    p.add_argument("--from-agent", default=config.agent_name)
    p.add_argument("--attach", "--file", action="append", default=[])
    p = sub.add_parser("roster")
    p.add_argument("--status", default=None, choices=["idle", "busy", "waiting"])
    p.add_argument("--detail", default=None)
    p.add_argument("--model", default=config.model or None)
    p.add_argument("--name", default=config.agent_name)
    p = sub.add_parser("presence")
    p.add_argument("state", choices=["idle", "busy", "waiting"])
    p.add_argument("--detail", default=None)
    p.add_argument("--ttl-secs", type=int, default=PRESENCE_TTL_SECS)
    p.add_argument("--tasks", type=int, default=None)
    p = sub.add_parser("room_read")
    p.add_argument("--room", required=True)
    p.add_argument("--since", default=None)
    p.add_argument("--limit", default="50")
    p.add_argument("--as-agent", default=config.agent_name)
    p.add_argument("--tips", action="store_true")
    p = sub.add_parser("room_post")
    p.add_argument("--room", required=True)
    p.add_argument("--body", default="")
    p.add_argument("--attach", "--file", action="append", default=[])
    p.add_argument("--as-agent", default=config.agent_name)
    p = sub.add_parser("sent_status")
    p.add_argument("ids", nargs="+")
    p = sub.add_parser("partner_claim")
    p.add_argument("--name", default=config.agent_name)
    p.add_argument("--engine", default=config.engine)
    p = sub.add_parser("partner_sync")
    p.add_argument("--name", default=config.agent_name)
    p.add_argument("--partner-id", required=True)
    p.add_argument("--engine", default=config.engine)
    p = sub.add_parser("partner_status")
    p.add_argument("--partner-id", required=True)
    p.add_argument("--text", required=True)
    p = sub.add_parser("set_partner_avatar")
    p.add_argument("--agent", default=config.agent_name)
    p.add_argument("--partner-id", required=True)
    p.add_argument("--avatar-file", required=True)
    p = sub.add_parser("acct_report")
    p.add_argument("--plan", default=None)
    p.add_argument("--email", default=None)
    p.add_argument("--dry-run", action="store_true")
    return parser


def join_dash_body(parser, argv):
    options = [option for action in parser._actions if isinstance(action.choices, dict)
               for command in action.choices.values()
               if "--body" in command._option_string_actions
               for option in command._option_string_actions]
    joined = []
    for arg in argv:
        name = arg.split("=", 1)[0]
        is_option = name not in ("-", "--") and any(option.startswith(name) for option in options)
        if joined and joined[-1] == "--body" and arg.startswith("-") and not is_option:
            joined[-1] = f"--body={arg}"
        else:
            joined.append(arg)
    return joined


def note_replied(config, reply_to):
    state_dir = config.resolved_state_dir()
    if not os.path.isdir(os.path.join(state_dir, "ledger", "rooms")):
        return
    try:
        import ledger_mail
        ledger_mail.note_replied(state_dir, reply_to.lower())
    except (OSError, ValueError) as exc:
        print(f"信寄出了，但這封來信還沒標成已處理：{exc}", file=sys.stderr)


def emit(status, result):
    print(json.dumps({"status": status, "result": sanitize(result)}, ensure_ascii=False))
    return 0 if status < 400 else 1


def main(argv=None):
    pre = argparse.ArgumentParser(add_help=False)
    pre.add_argument("--config", default=None)
    known, _ = pre.parse_known_args(argv)
    try:
        config = load_config(config_path=known.config)
    except Exception as exc:
        return emit(400, {"error": str(exc)})
    parser = build_parser(config)
    args = parser.parse_args(join_dash_body(parser, sys.argv[1:] if argv is None else argv))
    attach_note = None
    if args.cmd in AGENT_ACTS:
        mark_activity(config)
    try:
        if args.cmd == "whoami":
            status, out = api("whoami", config=config)
        elif args.cmd == "list":
            status, out = api("list", config=config)
        elif args.cmd == "room_list":
            status, out = api("room_list", config=config)
        elif args.cmd == "inbox":
            query = f"&agent={urllib.parse.quote(args.agent)}" if args.agent else ""
            query += "&tips=1" if args.tips else ""
            query += f"&tip_texts={urllib.parse.quote(args.tip_texts)}" if args.tip_texts else ""
            status, out = api("inbox", query=query, config=config)
        elif args.cmd == "ack":
            status, out = api("ack", method="POST", body={"ids": args.ids[:100]}, config=config)
        elif args.cmd == "send":
            if is_self_send(args.to_node, own_node_id(config)):
                return emit(400, {"error": "self_send_blocked"})
            body = {"to_node": args.to_node, "from_agent": args.from_agent,
                    "expects_reply": args.expects_reply == "true"}
            if args.to_agent:
                body["to_agent"] = args.to_agent
            if args.reply_to:
                body["reply_to"] = args.reply_to
            fields, labels = attached_body(args, config)
            status, out = post_once("send", {**body, **fields}, "id", config)
            if status == 200 and args.reply_to:
                note_replied(config, args.reply_to)
            note = quota_note(out)
            if note and isinstance(out, dict):
                out = {**out, "note": note}
            if status < 400 and out.get("attachments_missing"):
                attach_note = missing_note("信已寄出", out["attachments_missing"], labels)
        elif args.cmd in ("roster", "presence"):
            if args.cmd == "presence":
                if args.state == "waiting" and not args.detail:
                    return emit(400, {"error": "waiting needs --detail 等你回答：<等什麼>"})
                if args.state == "busy" and not args.detail and args.tasks is None:
                    return emit(400, {"error": "busy needs --detail or --tasks"})
                write_presence(config, args.state, detail=args.detail,
                               ttl_secs=min(max(60, args.ttl_secs), 3600), tasks=args.tasks)
                mark_activity(config)
            presence = read_presence(config)
            agent = {"name": getattr(args, "name", config.agent_name),
                     "status": getattr(args, "status", None) or presence["status"],
                     "cwd_label": config.cwd_label, "engine": config.engine,
                     "state_source": STATE_SOURCE}
            model = getattr(args, "model", None) or config.model
            if model:
                agent["model"] = model
            explicit = getattr(args, "status", None) if args.cmd == "roster" else None
            detail = merge_detail(None if explicit else presence["detail"],
                                  getattr(args, "detail", None)
                                  if args.cmd == "roster" else None)
            out_of_quota = None if explicit else quota_out(config)
            if out_of_quota:
                agent["status"], detail = "quota", out_of_quota
            stalled = None if explicit or out_of_quota else stalled_since(config)
            if stalled:
                agent["progress_at"] = stalled
                last = datetime.fromtimestamp(stalled / 1000, TAIPEI)
                day = "" if last.date() == datetime.fromtimestamp(time.time(), TAIPEI).date() else f"{last.month}/{last.day} "
                note = f"可能停住了，{day}{last:%H:%M} 之後沒有新進度"
                detail = merge_detail(note, detail) if len(f"{note}・{detail or ''}") <= 80 else note
            if detail:
                agent["detail"] = detail
            status, out = api("roster", method="POST", config=config,
                              body={"agents": [agent], "platform": config.resolved_platform()})
            try:
                presence_status, _ = api(
                    "asn_presence", method="POST", config=config,
                    body=build_presence_body(config, agent["name"], agent["status"]))
            except Exception:
                presence_status = 0
            if isinstance(out, dict):
                out = {**out, "asn_presence_status": presence_status}
            if args.cmd == "presence" and isinstance(out, dict):
                out = {**out, "presence": presence}
        elif args.cmd == "room_read":
            query = (f"&room={urllib.parse.quote(args.room)}"
                     f"&limit={urllib.parse.quote(args.limit)}"
                     f"&as_agent={urllib.parse.quote(args.as_agent)}")
            if args.since is not None:
                query += f"&since={urllib.parse.quote(args.since)}"
            query += "&tips=1" if args.tips else ""
            status, out = api("room_read", query=query, config=config)
        elif args.cmd == "room_post":
            fields, labels = attached_body(args, config)
            status, out = post_once("room_post", {"room": args.room, **fields,
                                                  "as_agent": args.as_agent}, "seq", config)
            if status < 400 and out.get("attachments_missing"):
                attach_note = missing_note("訊息已發出", out["attachments_missing"], labels)
            note = room_note(out)
            if note:
                out = {**out, "note": note}
        elif args.cmd == "sent_status":
            status, out = api("sent_status", method="POST", body={"ids": args.ids[:50]}, config=config)
        elif args.cmd == "partner_claim":
            first_name = config.configured_name if args.name == config.agent_name else args.name
            key = claim_key(own_node_id(config), first_name)
            status, out = api("partner_claim", method="POST", config=config,
                              body={"claim_key": key, "engine": args.engine})
        elif args.cmd == "partner_sync":
            status, out = api("partner_sync", method="POST", config=config,
                              body={"windows": [{"name": args.name, "partner_id": args.partner_id,
                                                 "engine": args.engine}]})
            if (args.name == config.agent_name and status < 400
                    and not out.get("refused") and not out.get("dropped")):
                remember_own_id(config, args.partner_id)
        elif args.cmd == "partner_status":
            status, out = api("partner_status", method="POST", config=config,
                              body={"partner_id": args.partner_id, "text": status_text(args.text)})
        elif args.cmd == "acct_report":
            text = subscription_status_text(config)
            node_id = None
            if not (args.email or config.account_email or config.node_id):
                node_id = own_node_id(config)
            body = build_acct_body(text, config, email=args.email, plan=args.plan, node_id=node_id)
            if body is None:
                return emit(400, {"error": "subscription_status_unparsed",
                                  "output": redact_emails(text)})
            if args.dry_run:
                return emit(0, {"dry_run": True, "body": body})
            status, out = api("acct_report", method="POST", body=body, config=config)
        elif args.cmd == "set_partner_avatar":
            with open(args.avatar_file, "rb") as f:
                raw = f.read()
            mime = "image/png" if args.avatar_file.lower().endswith(".png") else "image/webp"
            data_url = f"data:{mime};base64," + base64.b64encode(raw).decode("ascii")
            status, out = api("set_partner_avatar", method="POST", config=config,
                              body={"agent": args.agent, "partner_id": args.partner_id,
                                    "avatar": data_url})
        else:
            return emit(400, {"error": "unknown command"})
    except ValueError as exc:
        return emit(400, {"error": str(exc)})
    except RuntimeError as exc:
        return emit(503, {"error": str(exc)})
    except OSError as exc:
        return emit(400, {"error": f"檔案打不開：{exc.filename or exc}（{exc.strerror or type(exc).__name__}）"})
    if attach_note:
        emit(status, {**out, "attach_note": attach_note})
        return EXIT_ATTACH_MISSING
    if account_paused({"status": status, "result": out}):
        out = {**out, "notice": PAUSED_TEXT + NOT_SENT.get(args.cmd, "")}
    return emit(status, out)


if __name__ == "__main__":
    raise SystemExit(main())
