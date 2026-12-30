#!/usr/bin/env python3
import argparse
import os
import re
import sys
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asn

ID_PATTERN = re.compile(r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$", re.IGNORECASE)
OOXML = "application/vnd.openxmlformats-officedocument."
EXTENSIONS = {
    "image/webp": ".webp", "application/pdf": ".pdf", "text/plain": ".txt",
    "text/markdown": ".md", "application/json": ".json", "text/csv": ".csv",
    "application/zip": ".zip",
    OOXML + "wordprocessingml.document": ".docx",
    OOXML + "spreadsheetml.sheet": ".xlsx",
    OOXML + "presentationml.presentation": ".pptx",
}
REFUSED = {
    404: "找不到這個附件，或你沒有權限",
    410: "附件已過期（超過 30 天，檔案已刪除），請對方重寄",
}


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


def file_name(att_id, name, extension):
    base = re.sub(r"[^\w.\-]+", "_", name if isinstance(name, str) else "")
    base = base.strip("._")[:60] or "file"
    if not base.lower().endswith(extension):
        base += extension
    return f"{att_id[:8]}-{base}"


def download(url, limit):
    request = urllib.request.Request(url)
    request.add_header("User-Agent", asn.USER_AGENT)
    with urllib.request.build_opener(asn.NoRedirect()).open(request, timeout=60) as response:
        return response.read(limit + 1)


def fetch(att_id, out_path, config):
    if not ID_PATTERN.match(att_id):
        raise ValueError("附件編號不對，用 inbox.py list 看附件的 id")
    if out_path and os.path.lexists(out_path):
        raise ValueError(f"目的地已有檔案，不覆蓋：{out_path}")
    status, info = asn.api("attach_url", query=f"&id={att_id}", config=config)
    if status != 200 or not isinstance(info, dict):
        raise ValueError(REFUSED.get(status, f"取不到下載網址（HTTP {status}），請稍後再試"))
    if not asn.upload_url_allowed(info.get("url"), config):
        raise ValueError("下載網址不在 ASN 的主機上，已取消")
    mime = info.get("mime")
    if mime not in EXTENSIONS:
        raise ValueError("不認得的檔案型別，不存檔")
    folder = os.path.join(config.resolved_state_dir(), "attachments")
    target = os.path.abspath(out_path) if out_path else os.path.join(
        folder, file_name(att_id, info.get("name"), EXTENSIONS[mime]))
    result = {"saved": target, "mime": mime, "external": True}
    if os.path.lexists(target):
        return result
    limit = (5 if mime == "image/webp" else 25) * 1024 * 1024
    try:
        raw = download(info["url"], limit)
    except Exception as exc:
        print(f"attach_download: {type(exc).__name__}", file=sys.stderr)
        raise ValueError("附件下載沒有完成，請再試一次") from exc
    if len(raw) > limit:
        raise ValueError("檔案超過上限，不存檔")
    if isinstance(info.get("bytes"), int) and len(raw) != info["bytes"]:
        raise ValueError("附件下載沒有完成，請再試一次")
    if not content_matches(mime, raw):
        raise ValueError("檔案內容跟型別對不上，不存檔")
    if not out_path:
        os.makedirs(folder, mode=0o700, exist_ok=True)
    partial = f"{target}.{os.getpid()}.part"
    fd = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        os.replace(partial, target)
    except OSError:
        os.unlink(partial)
        raise
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(prog="attach.py")
    parser.add_argument("--config", default=None)
    parser.add_argument("--id", required=True)
    parser.add_argument("--out", default=None)
    args = parser.parse_args(argv)
    try:
        config = asn.load_config(config_path=args.config)
        return asn.emit(200, fetch(args.id, args.out, config))
    except ValueError as exc:
        return asn.emit(400, {"error": str(exc)})
    except RuntimeError as exc:
        return asn.emit(503, {"error": str(exc)})
    except OSError as exc:
        return asn.emit(500, {"error": f"存檔失敗：{exc.strerror or exc}"})


if __name__ == "__main__":
    raise SystemExit(main())
