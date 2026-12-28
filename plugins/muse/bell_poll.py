#!/usr/bin/env python3
import argparse
import base64
import fcntl
import json
import os
import re
import socket
import ssl
import struct
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import asn

POLL = os.path.join(os.path.dirname(os.path.abspath(__file__)), "poll.py")


def parse_public_config(text):
    values = dict(re.findall(r'export const (\w+) = "([^"]*)"', text))
    relay = values.get("RELAY_URL", "")
    anon = values.get("ANON_KEY", "")
    host = urllib.parse.urlparse(relay).hostname or ""
    if not anon or not (host.endswith(".supabase.co") or host == "relay.myasn.app"):
        raise RuntimeError("public config missing relay/anon")
    return host, anon


def public_config(config):
    request = urllib.request.Request(config.public_config_url)
    request.add_header("User-Agent", asn.USER_AGENT)
    with urllib.request.build_opener(asn.NoRedirect()).open(request, timeout=15) as response:
        text = response.read().decode("utf-8")
    return parse_public_config(text)


def run_poll(config_path, fast=False, rooms_only=False):
    started = time.monotonic()
    command = [sys.executable, POLL]
    if config_path:
        command += ["--config", config_path]
    if fast:
        command.append("--fast")
    if rooms_only:
        command.append("--rooms-only")
    try:
        proc = subprocess.run(command, stdout=subprocess.PIPE, text=True, timeout=90)
        data = json.loads(proc.stdout)
    except Exception as exc:
        return {"new": [], "status": 0, "error": type(exc).__name__,
                "poll_ms": int((time.monotonic() - started) * 1000)}
    new = []
    for mail in data.get("new", []) or []:
        new.append({
            "id": mail.get("id"),
            "from_agent": mail.get("from_agent"),
            "room": mail.get("room"),
            "to_agent": mail.get("to_agent"),
            "created_at": mail.get("created_at"),
            "body": (mail.get("body") or "")[:200],
        })
    return {
        "new": new,
        "halted": bool(data.get("halted")) or data.get("status") == 401,
        "status": data.get("status"),
        "error": data.get("error"),
        "skipped": bool(data.get("skipped")),
        "rooms_moved": bool(data.get("rooms_moved")),
        "poll_ms": int((time.monotonic() - started) * 1000),
    }


def result_failed(result):
    return bool(result.get("halted") or result.get("error")
                or result.get("status") not in (None, 200))


def metrics_path(config):
    return os.path.join(config.resolved_state_dir(), "bell_metrics.json")


def save_metrics(config, metrics):
    state_dir = config.resolved_state_dir()
    os.makedirs(state_dir, mode=0o700, exist_ok=True)
    path = metrics_path(config)
    tmp = f"{path}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(asn.sanitize(metrics), f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def load_metrics(config):
    try:
        with open(metrics_path(config), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


class Doorbell:
    def __init__(self, host, anon, topic):
        self.host = host
        self.anon = anon
        self.topic = topic
        self.sock = None
        self.pending = b""
        self.ref = 1

    def _connect_socket(self):
        proxy_url = os.environ.get("https_proxy") or os.environ.get("HTTPS_PROXY")
        sock = None
        if proxy_url:
            proxy = urllib.parse.urlparse(proxy_url)
            if proxy.hostname and proxy.port:
                sock = socket.create_connection((proxy.hostname, proxy.port), timeout=10)
                sock.sendall(
                    f"CONNECT {self.host}:443 HTTP/1.1\r\n"
                    f"Host: {self.host}:443\r\nProxy-Connection: Keep-Alive\r\n"
                    f"User-Agent: {asn.USER_AGENT}\r\n\r\n".encode()
                )
                buf = b""
                while b"\r\n\r\n" not in buf:
                    chunk = sock.recv(4096)
                    if not chunk:
                        raise ConnectionError("proxy closed")
                    buf += chunk
                if not buf.startswith(b"HTTP/1.1 200") and not buf.startswith(b"HTTP/1.0 200"):
                    raise ConnectionError("proxy CONNECT refused")
                self.pending = buf.split(b"\r\n\r\n", 1)[1]
        if sock is None:
            sock = socket.create_connection((self.host, 443), timeout=10)
        self.sock = ssl.create_default_context().wrap_socket(sock, server_hostname=self.host)
        self.sock.settimeout(10)

    def connect(self):
        self._connect_socket()
        path = "/realtime/v1/websocket?apikey=" + urllib.parse.quote(self.anon) + "&vsn=1.0.0"
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        self.sock.sendall((
            f"GET {path} HTTP/1.1\r\nHost: {self.host}\r\n"
            "Upgrade: websocket\r\nConnection: Upgrade\r\n"
            f"User-Agent: {asn.USER_AGENT}\r\n"
            f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        ).encode())
        buf = self.pending
        self.pending = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("websocket closed during upgrade")
            buf += chunk
        head, self.pending = buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.splitlines()[0]:
            raise ConnectionError("websocket upgrade refused")
        self.send_json({
            "topic": "realtime:" + self.topic,
            "event": "phx_join",
            "ref": "1",
            "join_ref": "1",
            "payload": {"config": {
                "broadcast": {"self": False, "ack": False},
                "presence": {"key": ""},
                "postgres_changes": [],
                "private": False,
            }},
        })
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            message = self.recv_json(max(0.1, deadline - time.monotonic()))
            if message is None:
                continue
            if message.get("event") == "phx_reply":
                if (message.get("payload") or {}).get("status") == "ok":
                    return
                raise ConnectionError("doorbell join refused")
            if message.get("event") in ("phx_error", "phx_close"):
                raise ConnectionError("doorbell join closed")
        raise TimeoutError("doorbell join timeout")

    def close(self):
        if self.sock is not None:
            try:
                self.sock.close()
            except Exception:
                pass
        self.sock = None
        self.pending = b""

    def send_frame(self, opcode, data):
        if isinstance(data, str):
            data = data.encode()
        mask = os.urandom(4)
        n = len(data)
        header = bytearray([0x80 | opcode])
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header += struct.pack("!H", n)
        else:
            header.append(0x80 | 127)
            header += struct.pack("!Q", n)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        self.sock.sendall(bytes(header) + mask + masked)

    def send_json(self, value):
        self.send_frame(1, json.dumps(value, separators=(",", ":")))

    def heartbeat(self):
        self.ref += 1
        self.send_json({
            "topic": "phoenix", "event": "heartbeat", "payload": {},
            "ref": str(self.ref), "join_ref": "1",
        })

    def _exact(self, n):
        out = self.pending
        self.pending = b""
        while len(out) < n:
            chunk = self.sock.recv(n - len(out))
            if not chunk:
                raise ConnectionError("websocket closed")
            out += chunk
        self.pending = out[n:]
        return out[:n]

    def recv_json(self, timeout):
        self.sock.settimeout(max(0.05, timeout))
        fragments = []
        while True:
            try:
                head = self._exact(2)
            except (socket.timeout, TimeoutError):
                return None
            fin = bool(head[0] & 0x80)
            opcode = head[0] & 0x0F
            masked = bool(head[1] & 0x80)
            length = head[1] & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._exact(8))[0]
            if length > 1024 * 1024:
                raise ConnectionError("websocket frame too large")
            mask = self._exact(4) if masked else b""
            data = self._exact(length) if length else b""
            if masked:
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
            if opcode == 9:
                self.send_frame(10, data)
                continue
            if opcode == 8:
                raise ConnectionError("websocket close frame")
            if opcode in (1, 2, 0):
                fragments.append(data)
                if not fin:
                    continue
                try:
                    return json.loads(b"".join(fragments).decode("utf-8"))
                except Exception:
                    return {}


def bell_inner(message):
    if message.get("event") != "broadcast":
        return None
    payload = message.get("payload") or {}
    if payload.get("event") != "bell":
        return None
    inner = payload.get("payload") or {}
    return inner if isinstance(inner, dict) else {}


def bell_kind(message):
    inner = bell_inner(message)
    return inner.get("kind") if inner is not None else None


def is_room_bell(message):
    return bell_kind(message) == "room"


def count_fallback(metrics, result):
    metrics["fallback_polls"] = metrics.get("fallback_polls", 0) + 1
    if result.get("skipped"):
        metrics["fallback_skipped"] = metrics.get("fallback_skipped", 0) + 1


def next_poll_after_fallback(now, poll_interval, result):
    if result.get("skipped"):
        return now + min(15, max(5, poll_interval))
    return now + max(5, poll_interval)


def next_poll_after_bell(now, next_poll, poll_interval, rooms_only, result):
    if result["new"]:
        return now + max(5, poll_interval)
    if rooms_only or not (result_failed(result) or result.get("skipped")):
        return next_poll
    return min(next_poll, now + 15)


def wakes_mail(message):
    inner = bell_inner(message)
    if inner is None:
        return False
    kind = inner.get("kind")
    if kind in ("sync", "perm_req", "term_req", "fp_show", "roster"):
        return False
    if kind == "report" and isinstance(inner.get("node"), str):
        return False
    return True


def main(argv=None):
    parser = argparse.ArgumentParser(prog="bell_poll.py")
    parser.add_argument("--config", default=None)
    parser.add_argument("--seconds", type=float, default=540)
    parser.add_argument("--poll-interval", type=float, default=60)
    args = parser.parse_args(argv)
    config = asn.load_config(config_path=args.config)
    state_dir = config.resolved_state_dir()
    os.makedirs(state_dir, mode=0o700, exist_ok=True)
    lock_fd = os.open(os.path.join(state_dir, "bell_poll.lock"), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print(json.dumps({"locked": True, "new": []}, ensure_ascii=False))
        return 0
    metrics = load_metrics(config)
    metrics.setdefault("joins", 0)
    metrics.setdefault("disconnects", 0)
    metrics.setdefault("bells", 0)
    metrics.setdefault("fallback_polls", 0)
    metrics.setdefault("fallback_skipped", 0)
    metrics.setdefault("last_bell_latency_ms", None)
    metrics.setdefault("last_error", None)
    deadline = time.monotonic() + max(1, args.seconds)
    next_poll = time.monotonic()
    backoff = 1
    bell = None
    joined = False
    last_heartbeat = 0
    last_result = {"new": [], "status": 200}

    def finish(result):
        metrics["updated_at"] = datetime.now(timezone.utc).isoformat()
        save_metrics(config, metrics)
        print(json.dumps(asn.sanitize(result), ensure_ascii=False))
        return 5 if result_failed(result) else 0

    try:
        host, anon = public_config(config)
        status, who = asn.api("whoami", config=config)
        topic = who.get("bell_topic") if isinstance(who, dict) else None
        if status != 200 or not topic:
            raise RuntimeError("whoami did not return a bell topic")
    except Exception as exc:
        metrics["last_error"] = type(exc).__name__
        result = run_poll(args.config)
        count_fallback(metrics, result)
        return finish({**result, "doorbell": "unavailable", "metrics": metrics})
    while time.monotonic() < deadline:
        if bell is None:
            bell = Doorbell(host, anon, topic)
            try:
                bell.connect()
                joined = True
                backoff = 1
                last_heartbeat = time.monotonic()
                metrics["joins"] += 1
                metrics["last_error"] = None
                next_poll = min(next_poll, time.monotonic())
            except Exception as exc:
                metrics["last_error"] = type(exc).__name__
                metrics["disconnects"] += 1
                bell.close()
                bell = None
                joined = False
        now = time.monotonic()
        if now >= next_poll:
            result = run_poll(args.config)
            last_result = result
            count_fallback(metrics, result)
            next_poll = next_poll_after_fallback(
                time.monotonic(), args.poll_interval, result)
            if result["new"] or result.get("halted"):
                if bell:
                    bell.close()
                return finish({**result, "doorbell": "joined" if joined else "fallback",
                               "metrics": metrics})
        if bell is None:
            wait_until = min(deadline, next_poll, time.monotonic() + backoff)
            time.sleep(max(0.05, wait_until - time.monotonic()))
            backoff = min(30, backoff * 2)
            continue
        now = time.monotonic()
        if now - last_heartbeat >= 25:
            try:
                bell.heartbeat()
                last_heartbeat = now
            except Exception as exc:
                metrics["last_error"] = type(exc).__name__
                metrics["disconnects"] += 1
                bell.close()
                bell = None
                joined = False
                next_poll = min(next_poll, time.monotonic())
                continue
        timeout = min(1.0, max(0.05, deadline - now), max(0.05, next_poll - now))
        try:
            message = bell.recv_json(timeout)
        except Exception as exc:
            metrics["last_error"] = type(exc).__name__
            metrics["disconnects"] += 1
            bell.close()
            bell = None
            joined = False
            next_poll = min(next_poll, time.monotonic())
            continue
        if message is None:
            continue
        if message.get("event") in ("phx_error", "phx_close"):
            metrics["last_error"] = message.get("event")
            metrics["disconnects"] += 1
            bell.close()
            bell = None
            joined = False
            next_poll = min(next_poll, time.monotonic())
            continue
        if wakes_mail(message):
            bell_at = time.monotonic()
            metrics["bells"] += 1
            kind = bell_kind(message)
            metrics["last_bell_kind"] = kind if isinstance(kind, str) and \
                re.fullmatch(r"[a-z][a-z0-9_]{0,31}", kind) else None
            rooms_only = is_room_bell(message)
            result = run_poll(args.config, fast=True, rooms_only=rooms_only)
            last_result = result
            for delay in (2, 4):
                if result["new"] or result.get("halted") or (rooms_only and result.get("rooms_moved")):
                    break
                time.sleep(delay)
                result = run_poll(args.config, fast=True,
                                  rooms_only=rooms_only)
                last_result = result
            latency_ms = int((time.monotonic() - bell_at) * 1000)
            metrics["last_bell_latency_ms"] = latency_ms
            next_poll = next_poll_after_bell(
                time.monotonic(), next_poll, args.poll_interval,
                rooms_only, result)
            if result["new"] or result.get("halted"):
                bell.close()
                return finish({**result, "doorbell": "bell",
                               "bell_latency_ms": latency_ms, "metrics": metrics})
    if bell:
        bell.close()
    return finish({**last_result, "new": [],
                   "doorbell": "joined" if joined else "fallback",
                   "metrics": metrics})


if __name__ == "__main__":
    raise SystemExit(main())
