import ast
import contextlib
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import tokenize
import unittest
from datetime import datetime, timezone
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import asn
import bell_poll
import heartbeat
import inbox
import poll
import resident


def plugin_files():
    found = []
    for base, dirs, names in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d != "__pycache__"]
        for name in names:
            found.append(os.path.join(base, name))
    return sorted(found)


class SecretScanTest(unittest.TestCase):
    def test_no_secret_shapes_in_plugin_files(self):
        forbidden = [
            "custom" + ".asn",
            "asn" + "-relay",
            "/home" + "/hatch",
            "hsurr" + ":",
            "芋" + "圓",
        ]
        patterns = [
            re.compile(r"\bp_[0-9a-f]{16,}\b"),
            re.compile(r"\bn[a-z0-9]{7,}\b(?=.*bell)", re.IGNORECASE),
            re.compile(r"bell_topic\s*[:=]\s*[\"'][^\"']+[\"']"),
            re.compile(r"(?i)(relay_key|api_key|password)\s*[:=]\s*[\"'][^\"']{8,}[\"']"),
        ]
        email_pattern = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
        allowed_email_suffixes = ("@example.com", ".asn.local")
        for path in plugin_files():
            with open(path, encoding="utf-8") as f:
                text = f.read()
            for needle in forbidden:
                self.assertNotIn(needle, text, f"{path} contains {needle}")
            for pattern in patterns:
                self.assertIsNone(pattern.search(text), f"{path} matches {pattern.pattern}")
            for email in email_pattern.findall(text):
                self.assertTrue(email.endswith(allowed_email_suffixes),
                                f"{path} contains email {email}")

    def test_no_comments_in_python_files(self):
        for path in plugin_files():
            if not path.endswith(".py"):
                continue
            with open(path, "rb") as f:
                tokens = list(tokenize.tokenize(f.readline))
            comments = [t for t in tokens if t.type == tokenize.COMMENT
                        and not (t.start[0] == 1 and t.string.startswith("#!"))]
            self.assertEqual([], comments, f"{path} has comments")
            with open(path, encoding="utf-8") as f:
                tree = ast.parse(f.read())
            docstrings = [node for node in ast.walk(tree)
                          if isinstance(node, (ast.Module, ast.ClassDef,
                                               ast.FunctionDef, ast.AsyncFunctionDef))
                          and ast.get_docstring(node)]
            self.assertEqual([], docstrings, f"{path} has a docstring")


class ConfigTest(unittest.TestCase):
    def test_env_overrides_file_and_defaults(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "config.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"agent_name": "檔案名", "state_dir": "~/state-x"}, f)
            config = asn.load_config(env={"ASN_AGENT_NAME": "環境名"}, config_path=path)
            self.assertEqual("環境名", config.agent_name)
            self.assertTrue(config.resolved_state_dir().endswith("state-x"))
            self.assertEqual("muse", config.engine)
            self.assertEqual(300, config.acct_interval_secs)

    def test_config_file_with_key_field_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "config.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"relay" + "_key": "should-not-be-here"}, f)
            with self.assertRaises(ValueError):
                asn.load_config(env={}, config_path=path)

    def test_unknown_config_field_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "config.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"surprise": True}, f)
            with self.assertRaises(ValueError):
                asn.load_config(env={}, config_path=path)

    def test_4528_default_and_stored_legacy_relay_url_migrate(self):
        self.assertEqual("https://relay.myasn.app", asn.load_config(env={}).relay_url)
        self.assertEqual("https://relay.myasn.app/link/config.mjs",
                         asn.load_config(env={}).public_config_url)
        legacy = "https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay"
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            config = asn.load_config(env={"ASN_RELAY_URL": " " + legacy + "/ "})
        self.assertEqual("https://relay.myasn.app", config.relay_url)
        self.assertIn("relay.myasn.app", err.getvalue())
        asn._migration_notice_printed = False
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            for variant in ("HTTPS://ETCCGMKROSBZPLTUDLGT.SUPABASE.CO/functions/v1/relay",
                            legacy + "?x=1", legacy + "#top",
                            legacy.replace(".co/", ".co:443/")):
                self.assertEqual("https://relay.myasn.app", asn.load_config(
                    env={"ASN_RELAY_URL": variant}).relay_url, variant)
        self.assertEqual(1, err.getvalue().count("舊預設收發室網址已改用"),
                         "同一個程序遷移說明只印一次")
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "config.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"relay_url": legacy.upper().replace("FUNCTIONS/V1/RELAY", "functions/v1/relay")}, f)
            asn._migration_notice_printed = False
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                self.assertEqual("https://relay.myasn.app",
                                 asn.load_config(env={}, config_path=path).relay_url)
            self.assertIn("舊預設收發室網址已改用 https://relay.myasn.app", err.getvalue(),
                          "設定檔路徑遷移也要印說明")
        for custom in ("https://other.supabase.co/functions/v1/relay",
                       "https://relay.myasn.app/v1/relay",
                       legacy + "/extra",
                       legacy.replace("https://", "https://user@"),
                       legacy.replace(".co/", ".co:8443/")):
            self.assertEqual(custom, asn.load_config(
                env={"ASN_RELAY_URL": custom}).relay_url)

    def test_relay_url_must_be_https(self):
        with self.assertRaises(ValueError):
            asn.load_config(env={"ASN_RELAY_URL": "http://example.com/relay"})
        config = asn.load_config(env={"ASN_RELAY_URL": "http://127.0.0.1:9/relay"})
        self.assertEqual("127.0.0.1", config.relay_host())


class CredentialTest(unittest.TestCase):
    def test_env_key_is_attached_as_header_only(self):
        config = asn.load_config(env={})
        request = asn.build_request("whoami", config, env={"ASN_RELAY_KEY": "test-key-value"})
        self.assertEqual("test-key-value", request.get_header("X-relay-key"))
        self.assertNotIn("test-key-value", request.full_url)

    def test_4701_every_python_request_carries_custom_user_agent(self):
        config = asn.load_config(env={})
        request = asn.build_request("whoami", config, env={"ASN_RELAY_KEY": "test-key-value"})
        self.assertEqual("asn-client/1", request.get_header("User-agent"))
        seen = {}
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = (
            b'export const RELAY_URL = "https://relay.myasn.app"\n'
            b'export const ANON_KEY = "public-anon"\n')
        opener = mock.MagicMock()
        def capture(req, timeout=None):
            seen["ua"] = req.get_header("User-agent")
            return response
        opener.open.side_effect = capture
        with mock.patch.object(bell_poll.urllib.request, "build_opener", return_value=opener):
            host, anon = bell_poll.public_config(config)
        self.assertEqual(("relay.myasn.app", "public-anon"), (host, anon))
        self.assertEqual("asn-client/1", seen["ua"])

    def test_4701_doorbell_socket_requests_carry_custom_user_agent(self):
        sent = []
        raw = mock.MagicMock()
        raw.recv.return_value = b"HTTP/1.1 200 Connection Established\r\n\r\n"
        raw.sendall.side_effect = sent.append
        wrapped = mock.MagicMock()
        wrapped.recv.return_value = b"HTTP/1.1 101 Switching Protocols\r\n\r\n"
        wrapped.sendall.side_effect = sent.append
        context = mock.MagicMock()
        context.wrap_socket.return_value = wrapped
        door = bell_poll.Doorbell("relay.myasn.app", "anon", "topic")
        with mock.patch.dict(bell_poll.os.environ, {"https_proxy": "http://127.0.0.1:8080"}), \
                mock.patch.object(bell_poll.socket, "create_connection", return_value=raw), \
                mock.patch.object(bell_poll.ssl, "create_default_context", return_value=context), \
                mock.patch.object(door, "send_json"), \
                mock.patch.object(door, "recv_json",
                                  return_value={"event": "phx_reply", "payload": {"status": "ok"}}):
            door.connect()
        self.assertEqual(2, len(sent))
        self.assertTrue(sent[0].startswith(b"CONNECT relay.myasn.app:443"))
        self.assertIn(b"User-Agent: asn-client/1\r\n", sent[0])
        self.assertTrue(sent[1].startswith(b"GET /realtime/v1/websocket"))
        self.assertIn(b"User-Agent: asn-client/1\r\n", sent[1])

    def test_missing_credential_is_a_clear_error(self):
        config = asn.load_config(env={})
        with self.assertRaises(RuntimeError):
            asn.build_request("whoami", config, env={})

    def test_sanitize_drops_bell_topic_value(self):
        cleaned = asn.sanitize({"node": "n1", "bell_topic": "secret-topic",
                                "nested": [{"bell_topic": "secret-topic"}]})
        self.assertNotIn("secret-topic", json.dumps(cleaned))
        self.assertTrue(cleaned["bell_topic_present"])
        self.assertNotIn("bell_topic", cleaned["nested"][0])


class AcctReportTest(unittest.TestCase):
    TEXT = "Usage: 25% of free weekly limit\nresets Jan 5 at 9:00 AM CST\n"

    def test_builds_weekly_window_with_synthetic_email(self):
        config = asn.load_config(env={"ASN_NODE_ID": "node123", "ASN_TIMEZONE": "Asia/Taipei"})
        now = datetime(2026, 12, 13, tzinfo=timezone.utc)
        body = asn.build_acct_body(self.TEXT, config, now=now)
        account = body["accounts"][0]
        self.assertEqual("muse", account["vendor"])
        self.assertEqual("muse@node123.asn.local", account["email"])
        self.assertEqual(75, account["windows"][0]["left_pct"])
        self.assertTrue(account["windows"][0]["resets_at"].startswith("2027-01-05T09:00"))

    def test_reset_year_is_the_nearest_one(self):
        config = asn.load_config(env={"ASN_NODE_ID": "node123", "ASN_TIMEZONE": "Asia/Taipei"})
        cases = [
            ("Dec 24 at 8:00 PM", datetime(2026, 12, 24, 11, 59, tzinfo=timezone.utc), "2026-12-24T20:00"),
            ("Dec 24 at 8:00 PM", datetime(2026, 12, 24, 12, 1, tzinfo=timezone.utc), "2026-12-24T20:00"),
            ("Dec 31 at 11:00 PM", datetime(2027, 1, 1, 1, 0, tzinfo=timezone.utc), "2026-12-31T23:00"),
            ("Jan 2 at 9:00 AM", datetime(2026, 12, 31, 20, 0, tzinfo=timezone.utc), "2027-01-02T09:00"),
        ]
        for text, now, want in cases:
            body = asn.build_acct_body(f"Usage: 100% of free weekly limit\nresets {text} CST\n", config, now=now)
            self.assertEqual(want, body["accounts"][0]["windows"][0]["resets_at"][:16], text)

    def test_impossible_reset_date_keeps_the_usage(self):
        config = asn.load_config(env={"ASN_NODE_ID": "node123"})
        body = asn.build_acct_body("Usage: 40% of free weekly limit\nresets Feb 30 at 8:00 PM CST\n", config,
                                   now=datetime(2027, 2, 20, tzinfo=timezone.utc))
        window = body["accounts"][0]["windows"][0]
        self.assertEqual(60, window["left_pct"])
        self.assertIsNone(window["resets_at"])

    def test_configured_email_wins(self):
        config = asn.load_config(env={"ASN_ACCOUNT_EMAIL": "me@example.com"})
        body = asn.build_acct_body(self.TEXT, config,
                                   now=datetime(2026, 12, 13, tzinfo=timezone.utc))
        self.assertEqual("me@example.com", body["accounts"][0]["email"])

    def test_missing_email_and_node_is_an_error(self):
        config = asn.load_config(env={})
        with self.assertRaises(ValueError):
            asn.build_acct_body(self.TEXT, config)

    def test_unparsable_status_returns_none(self):
        config = asn.load_config(env={"ASN_NODE_ID": "node123"})
        self.assertIsNone(asn.build_acct_body("nothing here", config))

    def test_subscription_detail(self):
        self.assertEqual("免費週額度已用 25%，1/5重置",
                         poll.subscription_detail_from_text(self.TEXT))


class ParserTest(unittest.TestCase):
    def test_send_requires_expects_reply(self):
        config = asn.load_config(env={"ASN_AGENT_NAME": "夥伴甲"})
        parser = asn.build_parser(config)
        with self.assertRaises(SystemExit):
            parser.parse_args(["send", "--to-node", "n2", "--body", "hi"])
        args = parser.parse_args(["send", "--to-node", "n2", "--body", "hi",
                                  "--expects-reply", "false"])
        self.assertEqual("夥伴甲", args.from_agent)

    def test_roster_defaults_come_from_config(self):
        config = asn.load_config(env={"ASN_AGENT_NAME": "夥伴甲", "ASN_MODEL": "m1"})
        args = asn.build_parser(config).parse_args(["roster"])
        self.assertEqual("夥伴甲", args.name)
        self.assertEqual("m1", args.model)

    def test_claim_key_and_self_send(self):
        expected = hashlib.sha256("node123/夥伴甲".encode("utf-8")).hexdigest()[:32]
        self.assertEqual(expected, asn.claim_key("node123", "夥伴甲"))
        self.assertTrue(asn.is_self_send("node123", "node123"))
        self.assertFalse(asn.is_self_send("node999", "node123"))
        self.assertFalse(asn.is_self_send("node123", ""))


class PresenceTest(unittest.TestCase):
    def config(self, tmp):
        return asn.load_config(env={"ASN_AGENT_NAME": "夥伴甲", "ASN_STATE_DIR": tmp})

    def test_busy_round_trip_and_idle(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config(tmp)
            self.assertEqual({"status": "idle", "detail": None}, asn.read_presence(config))
            asn.write_presence(config, "busy", detail="審查 PR", now=1000)
            self.assertEqual({"status": "busy", "detail": "審查 PR"},
                             asn.read_presence(config, now=1100))
            asn.write_presence(config, "idle", now=1200)
            self.assertEqual({"status": "idle", "detail": None},
                             asn.read_presence(config, now=1201))

    def test_busy_expires_back_to_idle(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config(tmp)
            asn.write_presence(config, "busy", detail="處理 ASN 信件", ttl_secs=900, now=1000)
            self.assertEqual("busy", asn.read_presence(config, now=1900)["status"])
            self.assertEqual({"status": "idle", "detail": None},
                             asn.read_presence(config, now=1901))

    def test_busy_detail_counts_tasks(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config(tmp)
            asn.write_presence(config, "busy", detail="審查 PR", tasks=2, now=1000)
            self.assertEqual("背景工作 2 件・審查 PR",
                             asn.read_presence(config, now=1100)["detail"])

    def test_waiting_does_not_expire_and_bad_file_is_idle(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config(tmp)
            asn.write_presence(config, "waiting", detail="等你回答：選哪個", now=1000)
            self.assertEqual("waiting", asn.read_presence(config, now=999999)["status"])
            with open(asn.presence_path(config), "w", encoding="utf-8") as f:
                f.write("[]")
            self.assertEqual({"status": "idle", "detail": None}, asn.read_presence(config))

    def test_merge_detail_keeps_quota(self):
        self.assertEqual("審查 PR・免費週額度已用 36%",
                         asn.merge_detail("審查 PR", "免費週額度已用 36%"))
        self.assertEqual("審查 PR", asn.merge_detail("審查 PR", None))
        self.assertEqual("免費週額度已用 36%", asn.merge_detail(None, "免費週額度已用 36%"))
        self.assertIsNone(asn.merge_detail(None, None))

    def test_roster_reads_presence_not_idle(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config(tmp)
            asn.write_presence(config, "busy", detail="審查 PR")
            sent = {}
            def fake_api(action, method="GET", body=None, query="", config=None):
                sent[action] = body or {}
                return 200, {"ok": True, "count": 1}
            with mock.patch.object(asn, "load_config", return_value=config), \
                    mock.patch.object(asn, "api", side_effect=fake_api), \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(0, asn.main(["roster", "--detail", "免費週額度已用 36%"]))
            agent = sent["roster"]["agents"][0]
            self.assertEqual("busy", agent["status"])
            self.assertEqual("審查 PR・免費週額度已用 36%", agent["detail"])
            self.assertEqual("muse-heartbeat", agent["state_source"])
            self.assertNotIn("state_source", sent["asn_presence"])
            presence = sent["asn_presence"]
            self.assertEqual("muse", presence["kind"])
            self.assertEqual(asn.ASN_VERSION, presence["version"])
            self.assertEqual("busy", presence["status"])
            self.assertNotIn("update_state", presence)


class AsnPresenceBodyTest(unittest.TestCase):
    def test_residency_follows_setting(self):
        for value, want in ((None, 1), ("1", 1), ("0", 2), ("false", 2)):
            env = {"ASN_AGENT_NAME": "夥伴甲", **({"ASN_RESIDENT": value} if value else {})}
            body = asn.build_presence_body(asn.load_config(env=env), "夥伴甲", "idle")
            self.assertEqual(want, body["caps"]["residency"], value)
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "config.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"resident": False}, f)
            config = asn.load_config(env={}, config_path=path)
            self.assertEqual(2, asn.build_presence_body(config, "夥伴甲", "idle")["caps"]["residency"])

    def test_status_mapping_and_update_state_only_when_known(self):
        config = asn.load_config(env={"ASN_AGENT_NAME": "夥伴甲", "ASN_PLATFORM": "linux"})
        body = asn.build_presence_body(config, "夥伴甲", "waiting")
        self.assertEqual("away", body["status"])
        self.assertEqual("linux", body["platform"])
        self.assertEqual({"cloud_presence": 1, "residency": 1}, body["caps"])
        self.assertNotIn("update_state", body)
        newer = asn.build_presence_body(config, "夥伴甲", "idle",
                                        latest_version="99.0.0")
        self.assertEqual("available", newer["update_state"])
        self.assertEqual("online", newer["status"])
        same = asn.build_presence_body(config, "夥伴甲", "idle",
                                       latest_version=asn.ASN_VERSION)
        self.assertEqual("current", same["update_state"])
        bad = asn.build_presence_body(config, "夥伴甲", "idle",
                                      latest_version="not-a-version")
        self.assertNotIn("update_state", bad)


class AttachmentTest(unittest.TestCase):
    def upload(self, upload_url, relay_url="https://relay.myasn.app", commit=(200, {"ok": True}), init=None):
        config = asn.load_config(env={"ASN_RELAY_URL": relay_url})
        calls = []
        def fake_api(action, method="GET", body=None, query="", config=None):
            calls.append(action)
            if action == "attach_init":
                return init or (200, {"id": "att-1", "upload_url": upload_url})
            return commit
        response = mock.MagicMock(status=200)
        opener = mock.MagicMock()
        opener.open.return_value.__enter__.return_value = response
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "photo.webp")
            with open(path, "wb") as f:
                f.write(b"RIFF\x04\x00\x00\x00WEBP")
            with mock.patch.object(asn, "api", side_effect=fake_api), \
                    mock.patch.object(asn.urllib.request, "build_opener",
                                      return_value=opener):
                result = asn.upload_attachments([path], config)
        return result, calls, opener.open.call_args.args[0]

    def test_4654_official_signed_upload_url_is_allowed(self):
        for url in (
                "https://etccgmkrosbzpltudlgt.supabase.co/storage/v1/upload/sign/x?token=t",
                "https://etccgmkrosbzpltudlgt.supabase.co:443/storage/v1/upload/sign/x",
                "https://relay.myasn.app/upload/x"):
            with self.subTest(url=url):
                (ids, labels), calls, put = self.upload(url)
                self.assertEqual("asn-client/1", put.get_header("User-agent"))
                self.assertEqual(["att-1"], ids)
                self.assertEqual(["attach_init", "attach_commit"], calls)

    def test_4654_unofficial_or_insecure_upload_url_is_refused(self):
        for url in (
                "https://evil.example.com/upload/x",
                "https://other.supabase.co/storage/v1/upload/sign/x",
                "http://etccgmkrosbzpltudlgt.supabase.co/storage/v1/upload/sign/x",
                "https://etccgmkrosbzpltudlgt.supabase.co:8443/storage/v1/upload/sign/x",
                "https://relay.myasn.app:8443/upload/x"):
            with self.subTest(url=url):
                with self.assertRaisesRegex(ValueError, "attach_init_failed"):
                    self.upload(url)

    def test_5927_commit_refused_says_why_in_plain_words_and_logs_the_code(self):
        url = "https://relay.myasn.app/upload/x"
        cases = (("commit", 400, "has_metadata", "拍攝位置"), ("commit", 400, "unsupported_type", "不是 webp"), ("commit", 500, "storage_unavailable", "再試一次"),
                 ("commit", 400, "size_mismatch", "已作廢"), ("commit", 409, "not_uploaded", "還沒傳完"), ("commit", 410, "expired", "已經過期"),
                 ("init", 413, "quota_exceeded", "附件空間滿了"), ("init", 429, "rate_limited", "太頻繁"), ("init", 413, "file_too_large", "上限 5 MB"))
        for action, status, code, words in cases:
            with self.subTest(code=code):
                err = io.StringIO()
                with contextlib.redirect_stderr(err), self.assertRaisesRegex(
                        ValueError, rf"attach_{action}_failed:photo\.webp:{code}：.*{words}"):
                    self.upload(url, **{action: (status, {"error": code})})
                self.assertIn(f"attach_{action} 'photo.webp': HTTP {status} {code}", err.getvalue())
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaisesRegex(ValueError, r"^attach_init_failed:photo\.webp：ASN 沒有給附件編號$"):
            self.upload(url, init=(200, {"upload_url": url}))
        self.assertIn("沒有給附件編號", err.getvalue())
        err = io.StringIO()
        with contextlib.redirect_stderr(err), \
                self.assertRaisesRegex(ValueError, r"^attach_commit_failed:photo\.webp$"):
            self.upload(url, commit=(500, {"error": "bad code!<x>"}))
        self.assertIn("HTTP 500 'bad code!<x>'", err.getvalue())


class BellTest(unittest.TestCase):
    def bell(self, kind):
        return {"event": "broadcast",
                "payload": {"event": "bell", "payload": {"kind": kind}}}

    def test_wakes_mail_kinds(self):
        self.assertTrue(bell_poll.wakes_mail(self.bell("mail")))
        self.assertFalse(bell_poll.wakes_mail(self.bell("roster")))
        self.assertFalse(bell_poll.wakes_mail(self.bell("perm_req")))
        self.assertFalse(bell_poll.wakes_mail({"event": "phx_reply"}))

    def test_room_bell_wakes_rooms_only_poll(self):
        self.assertTrue(bell_poll.wakes_mail(self.bell("room")))
        self.assertTrue(bell_poll.is_room_bell(self.bell("room")))
        self.assertFalse(bell_poll.is_room_bell(self.bell("mail")))
        self.assertFalse(bell_poll.is_room_bell(self.bell("something_new")))
        self.assertTrue(bell_poll.wakes_mail(self.bell("something_new")))
        legacy = {"event": "broadcast",
                  "payload": {"event": "bell", "payload": {}}}
        self.assertTrue(bell_poll.wakes_mail(legacy))
        self.assertFalse(bell_poll.is_room_bell(legacy))

    def test_4927_room_bell_without_new_does_not_pull_fallback_forward(self):
        after = bell_poll.next_poll_after_bell
        ok = {"new": [], "status": 200, "error": None}
        failed = {"new": [], "status": 500, "error": "room_list failed"}
        fresh = {"new": [{"body": "一"}], "status": 200, "error": None}
        self.assertEqual(1060, after(1000, 1060, 60, rooms_only=True, result=ok))
        self.assertEqual(1060, after(1000, 1060, 60, rooms_only=True, result=failed))
        self.assertEqual(990, after(1000, 990, 60, rooms_only=True, result=ok))
        self.assertEqual(1060, after(1000, 1010, 60, rooms_only=True, result=fresh))
        self.assertEqual(1060, after(1000, 1010, 60, rooms_only=False, result=fresh))
        self.assertEqual(1005, after(1000, 1010, 1, rooms_only=False, result=fresh))

    def test_4927_mail_bell_fast_poll_success_without_new_keeps_fallback(self):
        after = bell_poll.next_poll_after_bell
        ok = {"new": [], "status": 200, "error": None}
        failed = {"new": [], "status": 0, "error": "TimeoutExpired"}
        self.assertEqual(1060, after(1000, 1060, 60, rooms_only=False, result=ok))
        self.assertEqual(990, after(1000, 990, 60, rooms_only=False, result=ok))
        self.assertEqual(1015, after(1000, 1060, 60, rooms_only=False, result=failed))
        self.assertEqual(1005, after(1000, 1005, 60, rooms_only=False, result=failed))
        skipped = {"new": [], "status": 200, "error": None, "skipped": True}
        self.assertEqual(1015, after(1000, 1060, 60, rooms_only=False, result=skipped))
        self.assertEqual(1060, after(1000, 1060, 60, rooms_only=True, result=skipped))

    def test_4927_fallback_skipped_retries_soon_not_full_interval(self):
        after = bell_poll.next_poll_after_fallback
        skipped = {"new": [], "status": 200, "error": None, "skipped": True}
        ok = {"new": [], "status": 200, "error": None}
        failed = {"new": [], "status": 0, "error": "TimeoutExpired"}
        self.assertEqual(1015, after(1000, 60, skipped))
        self.assertEqual(1060, after(1000, 60, ok))
        self.assertEqual(1060, after(1000, 60, failed))
        self.assertEqual(1005, after(1000, 1, ok))
        self.assertEqual(1005, after(1000, 5, skipped))

    def test_4927_fallback_metrics_count_skipped_separately(self):
        metrics = {"fallback_polls": 10}
        bell_poll.count_fallback(metrics, {"skipped": True})
        bell_poll.count_fallback(metrics, {"skipped": False})
        bell_poll.count_fallback(metrics, {"error": "TimeoutExpired"})
        self.assertEqual(13, metrics["fallback_polls"])
        self.assertEqual(1, metrics["fallback_skipped"])
        self.assertEqual(12, metrics["fallback_polls"]
                         - metrics["fallback_skipped"])

    def test_run_poll_passes_skipped_through(self):
        class Done:
            stdout = json.dumps({"status": 200,
                                 "skipped": "another poll is running",
                                 "new": []})

        with mock.patch.object(bell_poll.subprocess, "run",
                               return_value=Done()):
            result = bell_poll.run_poll(None, fast=True)
        self.assertTrue(result["skipped"])
        self.assertFalse(bell_poll.result_failed(result))

    def test_run_poll_rooms_only_passes_flag(self):
        commands = []

        class Done:
            stdout = json.dumps({"new": [], "status": 200})

        def runner(command, **kwargs):
            commands.append(command)
            return Done()

        with mock.patch.object(bell_poll.subprocess, "run", side_effect=runner):
            bell_poll.run_poll(None, fast=True, rooms_only=True)
            bell_poll.run_poll(None, fast=True)
        self.assertIn("--rooms-only", commands[0])
        self.assertNotIn("--rooms-only", commands[1])

    def test_parse_public_config(self):
        text = ('export const RELAY_URL = "https://abc.supabase.co/functions/v1/relay"\n'
                'export const ANON_KEY = "public-anon"\n')
        host, anon = bell_poll.parse_public_config(text)
        self.assertEqual("abc.supabase.co", host)
        self.assertEqual("public-anon", anon)
        host, anon = bell_poll.parse_public_config(
            'export const RELAY_URL = "https://relay.myasn.app"\n'
            'export const ANON_KEY = "public-anon"\n')
        self.assertEqual("relay.myasn.app", host)
        with self.assertRaises(RuntimeError):
            bell_poll.parse_public_config('export const RELAY_URL = "https://x.example.com/r"')


class PollStoreTest(unittest.TestCase):
    def test_append_and_read_jsonl(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "inbox.jsonl")
            poll.append_durable(path, {"id": "a", "body": "一"})
            poll.append_durable(path, {"id": "b", "body": "二"})
            self.assertEqual(["a", "b"], [m["id"] for m in poll.read_jsonl(path)])
            self.assertEqual(0o600, os.stat(path).st_mode & 0o777)


class ResidentTest(unittest.TestCase):
    def config_file(self, tmp):
        path = os.path.join(tmp, "config.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"state_dir": os.path.join(tmp, "state")}, f)
        return path

    def test_tick_starts_heartbeat_and_summarizes_without_bodies(self):
        with tempfile.TemporaryDirectory() as tmp:
            spawned = []
            commands = []

            class Done:
                stdout = json.dumps({"new": [{"body": "內文不該出現"}],
                                     "doorbell": "bell"})

            def runner(command):
                commands.append(command)
                return Done()

            summary = resident.tick(config_path=self.config_file(tmp),
                                    spawn=spawned.append, runner=runner)
            self.assertEqual(1, len(spawned))
            self.assertTrue(spawned[0][1].endswith("heartbeat.py"))
            self.assertTrue(commands[0][1].endswith("bell_poll.py"))
            self.assertIn("50", commands[0])
            self.assertIn("60", commands[0])
            self.assertEqual({"new_count": 1, "doorbell": "bell", "halted": False,
                              "heartbeat_started": True}, summary)
            self.assertNotIn("內文不該出現", json.dumps(summary, ensure_ascii=False))

    def test_tick_halted_skips_bell_poll_but_still_starts_heartbeat(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config_file(tmp)
            state = os.path.join(tmp, "state")
            os.makedirs(state)
            with open(os.path.join(state, "recv.halt"), "w", encoding="utf-8") as f:
                f.write("halted\n")
            spawned = []
            summary = resident.tick(
                config_path=config, spawn=spawned.append,
                runner=lambda command: self.fail("halted must not run bell_poll"))
            self.assertEqual(1, len(spawned))
            self.assertTrue(summary["halted"])
            self.assertEqual(0, summary["new_count"])

    def test_tick_bell_failure_is_reported_not_silent(self):
        with tempfile.TemporaryDirectory() as tmp:
            def runner(command):
                raise RuntimeError("boom")

            summary = resident.tick(config_path=self.config_file(tmp),
                                    spawn=lambda command: None, runner=runner)
            self.assertEqual("error", summary["doorbell"])
            self.assertEqual("RuntimeError", summary["error"])

    def test_tick_unauthorized_writes_halt_and_reports_halted(self):
        with tempfile.TemporaryDirectory() as tmp:
            class Done:
                stdout = json.dumps({"new": [], "doorbell": "unavailable",
                                     "status": 401, "error": "unauthorized"})

            summary = resident.tick(config_path=self.config_file(tmp),
                                    spawn=lambda command: None,
                                    runner=lambda command: Done())
            self.assertTrue(summary["halted"])
            self.assertEqual(401, summary["status"])
            self.assertTrue(os.path.exists(
                os.path.join(tmp, "state", "recv.halt")))

    def test_tick_poll_failure_status_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            class Done:
                stdout = json.dumps({"new": [], "doorbell": "fallback",
                                     "status": 500, "error": "whoami failed"})

            summary = resident.tick(config_path=self.config_file(tmp),
                                    spawn=lambda command: None,
                                    runner=lambda command: Done())
            self.assertFalse(summary["halted"])
            self.assertEqual(500, summary["status"])
            self.assertEqual("whoami failed", summary["error"])

    def test_main_returns_nonzero_on_halted_or_failed_summary(self):
        for summary in ({"new_count": 0, "doorbell": "unavailable",
                         "halted": True, "heartbeat_started": True,
                         "status": 401},
                        {"new_count": 0, "doorbell": "fallback",
                         "halted": False, "heartbeat_started": True,
                         "status": 500}):
            out = io.StringIO()
            with mock.patch.object(resident, "tick", return_value=summary):
                with contextlib.redirect_stdout(out):
                    code = resident.main([])
            self.assertEqual(1, code)
            self.assertEqual(summary, json.loads(out.getvalue()))

    def test_poll_unauthorized_writes_halt(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config_file(tmp)
            out = io.StringIO()
            with mock.patch.object(
                    poll, "run_helper",
                    return_value={"status": 401, "result": {}}):
                with contextlib.redirect_stdout(out):
                    code = poll.main(["--config", config])
            self.assertEqual(5, code)
            self.assertTrue(json.loads(out.getvalue())["halted"])
            self.assertTrue(os.path.exists(
                os.path.join(tmp, "state", "recv.halt")))

    def test_poll_server_failure_is_not_reported_as_success(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config_file(tmp)
            out = io.StringIO()
            with mock.patch.object(
                    poll, "run_helper",
                    return_value={"status": 500, "result": {}}):
                with contextlib.redirect_stdout(out):
                    code = poll.main(["--config", config])
            self.assertEqual(5, code)
            self.assertEqual(500, json.loads(out.getvalue())["status"])
            self.assertFalse(os.path.exists(
                os.path.join(tmp, "state", "recv.halt")))

    def test_poll_only_inbox_failure_is_not_reported_as_success(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config_file(tmp)
            out = io.StringIO()

            def helper(config_path, *args):
                if args[0] == "inbox":
                    return {"status": 500, "result": {}}
                return {"status": 200, "result": {"messages": [], "rooms": []}}

            with mock.patch.object(poll, "run_helper", side_effect=helper):
                with contextlib.redirect_stdout(out):
                    code = poll.main(["--config", config, "--fast"])
            data = json.loads(out.getvalue())
            self.assertEqual(5, code)
            self.assertEqual(500, data["status"])
            self.assertEqual("inbox failed", data["error"])
            self.assertFalse(data["halted"])
            self.assertFalse(os.path.exists(
                os.path.join(tmp, "state", "recv.halt")))

    def test_poll_only_room_list_failure_is_not_reported_as_success(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config_file(tmp)
            out = io.StringIO()

            def helper(config_path, *args):
                if args[0] == "room_list":
                    return {"status": 500, "result": {}}
                return {"status": 200, "result": {"messages": [], "rooms": []}}

            with mock.patch.object(poll, "run_helper", side_effect=helper):
                with contextlib.redirect_stdout(out):
                    code = poll.main(["--config", config, "--fast"])
            data = json.loads(out.getvalue())
            self.assertEqual(5, code)
            self.assertEqual(500, data["status"])
            self.assertEqual("room_list failed", data["error"])

    def test_poll_rooms_only_skips_inbox_but_reads_rooms(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config_file(tmp)
            out = io.StringIO()
            calls = []

            def helper(config_path, *args):
                calls.append(args[0])
                if args[0] == "room_list":
                    return {"status": 200, "result": {"rooms": [
                        {"id": "g1", "last_seq": 3,
                         "mine": [{"member": "n1~皮皮"}]}]}}
                if args[0] == "room_read":
                    return {"status": 200, "result": {"messages": [
                        {"seq": 3, "for_me": True, "trust": "member",
                         "from": "n2", "from_name": "asn真",
                         "at": "2026-12-21T00:00:00Z", "body": "群組新訊息"}]}}
                return {"status": 200, "result": {"messages": []}}

            with mock.patch.object(poll, "run_helper", side_effect=helper):
                with contextlib.redirect_stdout(out):
                    code = poll.main(
                        ["--config", config, "--fast", "--rooms-only"])
            data = json.loads(out.getvalue())
            self.assertEqual(0, code)
            self.assertNotIn("inbox", calls)
            self.assertNotIn("ack", calls)
            self.assertIn("room_list", calls)
            self.assertIn("room_read", calls)
            self.assertEqual(1, len(data["new"]))
            self.assertEqual("群組新訊息", data["new"][0]["body"])
            self.assertEqual("g1", data["new"][0]["room"])

    def test_poll_rooms_only_unauthorized_writes_halt(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config_file(tmp)
            out = io.StringIO()

            def helper(config_path, *args):
                if args[0] == "room_list":
                    return {"status": 401, "result": {}}
                return {"status": 200, "result": {"messages": [], "rooms": []}}

            with mock.patch.object(poll, "run_helper", side_effect=helper):
                with contextlib.redirect_stdout(out):
                    code = poll.main(
                        ["--config", config, "--fast", "--rooms-only"])
            data = json.loads(out.getvalue())
            self.assertEqual(5, code)
            self.assertEqual(401, data["status"])
            self.assertTrue(os.path.exists(
                os.path.join(tmp, "state", "recv.halt")))

    def test_bell_poll_crash_and_error_count_as_failure(self):
        with mock.patch.object(
                bell_poll.subprocess, "run",
                side_effect=bell_poll.subprocess.TimeoutExpired("poll.py", 90)):
            result = bell_poll.run_poll(None)
        self.assertEqual([], result["new"])
        self.assertEqual(0, result["status"])
        self.assertEqual("TimeoutExpired", result["error"])
        self.assertTrue(bell_poll.result_failed(result))
        self.assertTrue(bell_poll.result_failed(
            {"new": [], "error": "JSONDecodeError"}))
        self.assertTrue(bell_poll.result_failed(
            {"new": [], "halted": True}))
        self.assertTrue(bell_poll.result_failed(
            {"new": [], "status": 500, "error": "room_list failed"}))
        self.assertFalse(bell_poll.result_failed(
            {"new": [], "status": 200, "error": None}))

    def test_main_returns_nonzero_on_error_only_summary(self):
        summary = {"new_count": 0, "doorbell": "fallback",
                   "halted": False, "heartbeat_started": True,
                   "error": "JSONDecodeError"}
        out = io.StringIO()
        with mock.patch.object(resident, "tick", return_value=summary):
            with contextlib.redirect_stdout(out):
                code = resident.main([])
        self.assertEqual(1, code)
        self.assertEqual(summary, json.loads(out.getvalue()))


class HeartbeatTest(unittest.TestCase):
    def config_file(self, tmp):
        path = os.path.join(tmp, "config.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"state_dir": os.path.join(tmp, "state")}, f)
        return path

    def test_heartbeat_halted_does_not_beat(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config_file(tmp)
            state = os.path.join(tmp, "state")
            os.makedirs(state)
            with open(os.path.join(state, "recv.halt"), "w", encoding="utf-8") as f:
                f.write("unauthorized\n")
            out = io.StringIO()
            with mock.patch.object(
                    heartbeat, "beat",
                    side_effect=AssertionError("halted must not beat")):
                with contextlib.redirect_stdout(out):
                    code = heartbeat.main(["--config", config, "--once"])
            self.assertEqual(1, code)
            data = json.loads(out.getvalue())
            self.assertTrue(data["halted"])
            self.assertEqual(0, data["beats"])
            self.assertIsNone(data["last_status"])

    def test_heartbeat_unauthorized_writes_halt_and_stops(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = self.config_file(tmp)
            calls = []

            def beat(config_path):
                calls.append(config_path)
                if len(calls) > 1:
                    raise AssertionError("401 must stop the loop")
                return 401

            def no_sleep(secs):
                raise AssertionError("401 must stop before sleeping")

            out = io.StringIO()
            with mock.patch.object(heartbeat, "beat", side_effect=beat):
                with mock.patch.object(heartbeat.time, "sleep", no_sleep):
                    with contextlib.redirect_stdout(out):
                        code = heartbeat.main(["--config", config])
            self.assertEqual(1, code)
            self.assertEqual(1, len(calls))
            data = json.loads(out.getvalue())
            self.assertTrue(data["halted"])
            self.assertEqual(401, data["last_status"])
            self.assertTrue(os.path.exists(
                os.path.join(tmp, "state", "recv.halt")))


class InboxReaderTest(unittest.TestCase):
    def seed(self, tmp, count=61, done_count=0):
        state = os.path.join(tmp, "state")
        os.makedirs(state)
        mails = []
        for i in range(count):
            mail = {"id": f"mail-{i:04d}-abcdef", "trust": "member",
                    "from_node": "w02", "from_agent": "asn真",
                    "to_agent": "皮皮", "reply_to": None,
                    "created_at": f"2026-12-18T{i // 60:02d}:{i % 60:02d}:00+00:00",
                    "expects_reply": False, "body": f"派工第 {i} 件"}
            mails.append(mail)
            poll.append_durable(os.path.join(state, "inbox.jsonl"), mail)
        done = set()
        for mail in mails[:done_count]:
            poll.append_durable(os.path.join(state, "done.jsonl"),
                                {"id": mail["id"], "done_at": "2026-12-18T00:00:00+00:00"})
            done.add(mail["id"])
        config = os.path.join(tmp, "config.json")
        with open(config, "w", encoding="utf-8") as f:
            json.dump({"state_dir": state}, f)
        return state, config, mails, done

    def run_inbox(self, argv):
        code, data, _ = self.run_inbox_err(argv)
        return code, data

    def run_inbox_err(self, argv):
        out = io.StringIO()
        err = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = inbox.main(argv)
        return code, json.loads(out.getvalue()), err.getvalue()

    def test_default_list_is_meta_and_capped(self):
        with tempfile.TemporaryDirectory() as tmp:
            _, config, mails, _ = self.seed(tmp)
            code, data = self.run_inbox(["--config", config])
            self.assertEqual(0, code)
            result = data["result"]
            self.assertEqual(61, result["undone_total"])
            self.assertEqual(5, result["shown"])
            self.assertEqual(mails[-1]["id"], result["messages"][-1]["id"])
            for item in result["messages"]:
                self.assertNotIn("body", item)
                self.assertLessEqual(len(item["preview"]), 80)
                self.assertTrue(item["external"])

    def test_filters_since_limit_id_and_done(self):
        with tempfile.TemporaryDirectory() as tmp:
            _, config, mails, _ = self.seed(tmp, count=5, done_count=2)
            _, data = self.run_inbox(["--config", config, "list",
                                      "--since", "2026-12-18T00:03:00+00:00"])
            self.assertEqual([mails[3]["id"], mails[4]["id"]],
                             [m["id"] for m in data["result"]["messages"]])
            _, data = self.run_inbox(["--config", config, "list", "--limit", "1"])
            self.assertEqual([mails[4]["id"]],
                             [m["id"] for m in data["result"]["messages"]])
            _, data = self.run_inbox(["--config", config, "list",
                                      "--id", mails[4]["id"][:13]])
            self.assertEqual("派工第 4 件", data["result"]["messages"][0]["body"])
            _, data = self.run_inbox(["--config", config, "list", "--all",
                                      "--limit", "50"])
            self.assertEqual(5, data["result"]["shown"])
            self.assertTrue(data["result"]["messages"][0]["done"])
            for bad_limit in ("0", "51", "-1"):
                code, data = self.run_inbox(
                    ["--config", config, "list", "--limit", bad_limit])
                self.assertEqual(1, code)
                self.assertIn("--limit 要在 1 到 50 之間",
                              data["result"]["error"])

    def test_claim_blocks_second_and_done_releases(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, mails, _ = self.seed(tmp, count=2)
            code, data = self.run_inbox(["--config", config, "claim", mails[0]["id"]])
            self.assertEqual(0, code)
            self.assertEqual(mails[0]["id"], data["result"]["claimed"])
            token = data["result"]["token"]
            code, data = self.run_inbox(["--config", config, "claim", mails[0]["id"]])
            self.assertEqual(1, code)
            self.assertIn("已被認領", data["result"]["error"])
            code, data = self.run_inbox(["--config", config, "done", mails[0]["id"]])
            self.assertEqual(1, code)
            self.assertIn("--token", data["result"]["error"])
            code, _ = self.run_inbox(["--config", config, "done", mails[0]["id"],
                                      "--token", token])
            self.assertEqual(0, code)
            _, data = self.run_inbox(["--config", config])
            self.assertEqual([mails[1]["id"]],
                             [m["id"] for m in data["result"]["messages"]])
            code, data = self.run_inbox(["--config", config, "claim", mails[0]["id"]])
            self.assertEqual(1, code)
            self.assertIn("已處理過", data["result"]["error"])
            self.assertFalse(os.path.exists(
                os.path.join(state, "processing", mails[0]["id"])))

    def test_id_prefix_must_be_unique_and_since_uses_timezone(self):
        with tempfile.TemporaryDirectory() as tmp:
            _, config, mails, _ = self.seed(tmp, count=3)
            code, data = self.run_inbox(["--config", config, "list",
                                         "--id", "mail-000"])
            self.assertEqual(1, code)
            self.assertIn("不唯一", data["result"]["error"])
            code, data = self.run_inbox(
                ["--config", config, "list", "--id", "mail"])
            self.assertEqual(1, code)
            self.assertIn("找不到這封信", data["result"]["error"])
            _, data = self.run_inbox(
                ["--config", config, "list",
                 "--since", "2026-12-18T08:01:00+08:00"])
            self.assertEqual([mails[1]["id"], mails[2]["id"]],
                             [m["id"] for m in data["result"]["messages"]])
            code, data = self.run_inbox(["--config", config, "list",
                                         "--since", "不是時間"])
            self.assertEqual(1, code)

    def test_expired_claim_can_be_taken_over_and_bad_ids_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, mails, _ = self.seed(tmp, count=1)
            poll.append_durable(os.path.join(state, "inbox.jsonl"),
                                {"id": "../done.jsonl", "body": "壞"})
            code, data = self.run_inbox(["--config", config, "claim", mails[0]["id"]])
            self.assertEqual(0, code)
            claim_file = os.path.join(state, "processing", mails[0]["id"])
            old = os.stat(claim_file).st_mtime - inbox.CLAIM_TTL_SECS - 60
            os.utime(claim_file, (old, old))
            code, data = self.run_inbox(["--config", config, "claim", mails[0]["id"]])
            self.assertEqual(0, code)
            _, data = self.run_inbox(["--config", config])
            self.assertEqual(1, data["result"]["skipped"])
            self.assertTrue(os.path.exists(os.path.join(state, "inbox.jsonl")))

    def append_raw(self, path, raw):
        with open(path, "ab") as f:
            f.write(raw)

    def test_bad_lines_in_inbox_are_skipped_not_fatal(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, mails, _ = self.seed(tmp, count=2)
            inbox_path = os.path.join(state, "inbox.jsonl")
            self.append_raw(inbox_path, b'{"id": "mail-half", "body": "abc\n')
            self.append_raw(inbox_path, "不是 JSON 的一行\n".encode("utf-8"))
            self.append_raw(inbox_path, b"123\n")
            self.append_raw(inbox_path, b'{"id": "mail-bad-utf8", "body": "\xff"}\n')
            poll.append_durable(inbox_path,
                                {"id": "mail-\u202eevil", "body": "壞"})
            self.append_raw(
                inbox_path, b'{"id": "mail-\\ud800x", "body": "x"}\n')
            self.append_raw(inbox_path, b"\n")
            code, data, err = self.run_inbox_err(["--config", config])
            self.assertEqual(0, code)
            result = data["result"]
            self.assertEqual(2, result["shown"])
            self.assertEqual(2, result["undone_total"])
            self.assertEqual(6, result["skipped"])
            self.assertIn("有 6 行", result["skipped_notice"])
            self.assertIn("已跳過", result["skipped_notice"])
            self.assertIn("inbox.py: skipped 6 line(s):", err)
            self.assertIn("inbox.jsonl:3:bad_json", err)
            self.assertIn("inbox.jsonl:5:not_object", err)
            self.assertIn("inbox.jsonl:6:bad_utf8", err)
            self.assertIn("inbox.jsonl:7:bad_id", err)
            self.assertNotIn("abc", err)
            self.assertNotIn("Unterminated", json.dumps(data))
            code, data = self.run_inbox(
                ["--config", config, "claim", mails[0]["id"]])
            self.assertEqual(0, code)
            self.assertEqual(6, data["result"]["skipped"])
            self.assertIn("已跳過", data["result"]["skipped_notice"])
            token = data["result"]["token"]
            code, data = self.run_inbox(
                ["--config", config, "done", mails[0]["id"],
                 "--token", token])
            self.assertEqual(0, code)
            self.assertEqual(6, data["result"]["skipped"])
            code, data = self.run_inbox(["--config", config])
            self.assertEqual(0, code)
            self.assertEqual([mails[1]["id"]],
                             [m["id"] for m in data["result"]["messages"]])

    def test_bad_lines_in_done_are_skipped_not_fatal(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, mails, _ = self.seed(tmp, count=2, done_count=1)
            done_path = os.path.join(state, "done.jsonl")
            self.append_raw(done_path, "壞行\n".encode("utf-8"))
            self.append_raw(done_path, b'{"done_at": "2026-12-18T00:00:00+00:00"}\n')
            self.append_raw(done_path, b'{"id": "mail-half", "done_at": "2026')
            code, data = self.run_inbox(["--config", config])
            self.assertEqual(0, code)
            result = data["result"]
            self.assertEqual([mails[1]["id"]],
                             [m["id"] for m in result["messages"]])
            self.assertEqual(1, result["undone_total"])
            self.assertEqual(3, result["skipped"])
            code, data = self.run_inbox(
                ["--config", config, "claim", mails[1]["id"]])
            self.assertEqual(0, code)
            token = data["result"]["token"]
            code, _ = self.run_inbox(
                ["--config", config, "done", mails[1]["id"],
                 "--token", token])
            self.assertEqual(0, code)
            code, data = self.run_inbox(["--config", config])
            self.assertEqual(0, code)
            self.assertEqual(0, data["result"]["shown"])
            self.assertEqual(3, data["result"]["skipped"])

    def test_duplicate_id_first_wins_and_rest_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, mails, _ = self.seed(tmp, count=1)
            poll.append_durable(os.path.join(state, "inbox.jsonl"), {
                "id": mails[0]["id"], "trust": "member",
                "created_at": "2026-12-18T01:00:00+00:00",
                "body": "重複的那封不該出現"})
            code, data, err = self.run_inbox_err(["--config", config])
            self.assertEqual(0, code)
            result = data["result"]
            self.assertEqual(1, result["shown"])
            self.assertEqual(1, result["undone_total"])
            self.assertEqual(mails[0]["body"],
                             result["messages"][0]["preview"])
            self.assertEqual(1, result["skipped"])
            self.assertIn("有 1 行", result["skipped_notice"])
            self.assertIn("inbox.jsonl:2:duplicate_id", err)
            self.assertNotIn("重複的那封", json.dumps(data, ensure_ascii=False))
            self.assertNotIn("重複的那封", err)

    def test_half_line_readable_once_writer_finishes_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, mails, _ = self.seed(tmp, count=1)
            inbox_path = os.path.join(state, "inbox.jsonl")
            mail = {"id": "mail-half-0001", "trust": "member",
                    "created_at": "2026-12-18T01:00:00+00:00",
                    "body": "寫到一半的那封"}
            line = json.dumps(mail, ensure_ascii=False).encode("utf-8")
            cut = len(line) // 2
            self.append_raw(inbox_path, line[:cut])
            code, data = self.run_inbox(["--config", config])
            self.assertEqual(0, code)
            self.assertEqual([mails[0]["id"]],
                             [m["id"] for m in data["result"]["messages"]])
            self.assertEqual(1, data["result"]["skipped"])
            self.append_raw(inbox_path, line[cut:] + b"\n")
            code, data, err = self.run_inbox_err(["--config", config])
            self.assertEqual(0, code)
            result = data["result"]
            self.assertEqual([mails[0]["id"], "mail-half-0001"],
                             [m["id"] for m in result["messages"]])
            self.assertEqual("寫到一半的那封",
                             result["messages"][1]["preview"])
            self.assertEqual(0, result["skipped"])
            self.assertNotIn("skipped_notice", result)
            self.assertEqual("", err)

    def test_room_message_id_can_be_listed_claimed_and_done(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, _, _ = self.seed(tmp, count=0)
            room_id = "room:g79af9cf2823a:123:w02~皮皮"
            body = "群組訊息" * 30
            poll.append_durable(os.path.join(state, "inbox.jsonl"), {
                "id": room_id, "room": "g79af9cf2823a", "seq": 123,
                "trust": "owner", "from_node": "w02", "from_agent": "擁有者",
                "to_agent": "皮皮", "reply_to": None,
                "created_at": "2026-12-18T00:00:00+00:00",
                "expects_reply": None, "body": body})
            code, data = self.run_inbox(["--config", config])
            self.assertEqual(0, code)
            result = data["result"]
            self.assertEqual(0, result["skipped"])
            self.assertEqual([room_id],
                             [m["id"] for m in result["messages"]])
            self.assertEqual(body[:80], result["messages"][0]["preview"])
            self.assertEqual(len(body), result["messages"][0]["body_chars"])
            self.assertNotIn("body", result["messages"][0])
            code, data = self.run_inbox(["--config", config, "claim", room_id])
            self.assertEqual(0, code)
            token = data["result"]["token"]
            code, _ = self.run_inbox(
                ["--config", config, "done", room_id, "--token", token])
            self.assertEqual(0, code)
            code, data = self.run_inbox(["--config", config])
            self.assertEqual(0, code)
            self.assertEqual(0, data["result"]["shown"])
            self.assertFalse(os.path.exists(
                os.path.join(state, "processing", room_id)))

    def test_concurrent_processes_claiming_same_mail_only_one_wins(self):
        with tempfile.TemporaryDirectory() as tmp:
            _, config, mails, _ = self.seed(tmp, count=1)
            script = os.path.join(ROOT, "inbox.py")
            procs = [subprocess.Popen(
                [sys.executable, script, "--config", config,
                 "claim", mails[0]["id"]],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                for _ in range(8)]
            outcomes = []
            for proc in procs:
                out, _ = proc.communicate(timeout=60)
                outcomes.append((proc.returncode, json.loads(out)))
            wins = [data for code, data in outcomes if code == 0]
            losses = [data for code, data in outcomes if code != 0]
            self.assertEqual(1, len(wins))
            self.assertEqual(mails[0]["id"], wins[0]["result"]["claimed"])
            self.assertEqual(7, len(losses))
            for data in losses:
                self.assertIn("已被認領", data["result"]["error"])

    def run_inbox_strict(self, argv):
        out = io.StringIO()
        err = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = inbox.main(argv)
        raw = out.getvalue()
        raw.encode("utf-8")
        def reject_constant(name):
            raise ValueError(f"not strict json: {name}")
        return code, json.loads(raw, parse_constant=reject_constant), raw

    def test_poison_mail_does_not_break_default_list_or_id(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, mails, _ = self.seed(tmp, count=1)
            self.append_raw(os.path.join(state, "inbox.jsonl"), (
                '{"id": "mail-poison-01", "trust": "member",'
                ' "from_node": "w\\ud8002", "from_agent": "\\ud800壞",'
                ' "to_agent": "皮", "reply_to": "\\udfff",'
                ' "created_at": "2026-12-18T01:00:00+00:00",'
                ' "expects_reply": NaN, "body": "毒\\ud800信",'
                ' "attachments": [{"name": "圖\\ud800.webp",'
                ' "mime": "image/webp", "bytes": Infinity,'
                ' "size": -Infinity}]}\n').encode("utf-8"))
            code, data, raw = self.run_inbox_strict(["--config", config])
            self.assertEqual(0, code)
            self.assertEqual(200, data["status"])
            messages = data["result"]["messages"]
            self.assertEqual([mails[0]["id"], "mail-poison-01"],
                             [m["id"] for m in messages])
            self.assertEqual(mails[0]["body"], messages[0]["preview"])
            poison = messages[1]
            self.assertEqual("\ufffd壞", poison["from_agent"])
            self.assertEqual("w\ufffd2", poison["from_node"])
            self.assertEqual("\ufffd", poison["reply_to"])
            self.assertEqual("毒\ufffd信", poison["preview"])
            self.assertIsNone(poison["expects_reply"])
            self.assertEqual([{"name": "圖\ufffd.webp",
                               "mime": "image/webp", "bytes": None,
                               "size": None}], poison["attachments"])
            self.assertEqual(1, poison["attachments_total"])
            self.assertNotIn("NaN", raw)
            self.assertNotIn("Infinity", raw)
            code, data, _ = self.run_inbox_strict(
                ["--config", config, "list", "--id", "mail-poison-01"])
            self.assertEqual(0, code)
            self.assertEqual(200, data["status"])
            self.assertEqual("毒\ufffd信",
                             data["result"]["messages"][0]["body"])

    def test_default_list_caps_attachments_per_mail(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, _, _ = self.seed(tmp, count=0)
            for i in range(5):
                poll.append_durable(os.path.join(state, "inbox.jsonl"), {
                    "id": f"mail-many-att-{i}", "trust": "member",
                    "created_at": f"2026-12-18T00:0{i}:00+00:00",
                    "expects_reply": False, "body": "附件很多",
                    "attachments": [
                        {"name": f"photo-{j:03d}.webp",
                         "mime": "image/webp", "bytes": 12345}
                        for j in range(200)]})
            code, data, raw = self.run_inbox_strict(["--config", config])
            self.assertEqual(0, code)
            messages = data["result"]["messages"]
            self.assertEqual(5, len(messages))
            for message in messages:
                self.assertLessEqual(len(message["attachments"]), 4)
                self.assertEqual(200, message["attachments_total"])
            self.assertLessEqual(
                sum(len(m["attachments"]) for m in messages), 20)
            self.assertLess(len(raw.encode("utf-8")), 20000)

    def test_names_with_special_characters_are_cleaned(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, _, _ = self.seed(tmp, count=0)
            poll.append_durable(os.path.join(state, "inbox.jsonl"), {
                "id": "mail-name-1", "trust": "member", "from_node": "w\u20289",
                "from_agent": " 小明\t二號\u200b ", "to_agent": "阿華\n二號 <a=b>", "body": "第一行\n第二行"})
            _, data = self.run_inbox(["--config", config])
            mail = data["result"]["messages"][0]
            self.assertEqual(["w 9", "小明 二號", "阿華 二號 <a=b>"],
                             [mail[k] for k in ("from_node", "from_agent", "to_agent")])
            self.assertEqual("第一行\n第二行", mail["preview"])

    def test_attachments_and_secret_fields_not_leaked(self):
        with tempfile.TemporaryDirectory() as tmp:
            state, config, _, _ = self.seed(tmp, count=0)
            poll.append_durable(os.path.join(state, "inbox.jsonl"), {
                "id": "mail-secret-1", "trust": "member", "from_agent": "asn真",
                "created_at": "2026-12-18T00:00:00+00:00",
                "expects_reply": False, "body": "內文",
                "bell_topic": "不該出現",
                "attachments": [{"name": {"url": "不該出現"}, "mime": "image/webp",
                                 "bytes": 10, "url": "https://x/?token=不該出現"}]})
            _, data = self.run_inbox(["--config", config])
            text = json.dumps(data, ensure_ascii=False)
            self.assertNotIn("不該出現", text)
            self.assertEqual([{"name": None, "mime": "image/webp", "bytes": 10}],
                             data["result"]["messages"][0]["attachments"])


class RecipientQuotaNoteTest(unittest.TestCase):
    def test_only_exhausted_prints_note_with_taipei_reset(self):
        ex = {"id": "m1", "recipient_quota": {"state": "exhausted", "window": "five_hour",
                                              "resets_at": "2026-12-19T10:30:00Z", "read_at": None}}
        note = asn.quota_note(ex)
        self.assertIn("這封信已寄出，但對方額度可能不夠、已經停止回應", note)
        self.assertIn("2026/12/19 18:30:00", note)
        bare = {"id": "m1", "recipient_quota": {"state": "exhausted", "resets_at": None}}
        self.assertNotIn("重置", asn.quota_note(bare))
        for q in ({"state": "ok"}, {"state": "stale"}, {"state": "unknown"}):
            self.assertIsNone(asn.quota_note({"id": "m1", "recipient_quota": q}))
        self.assertIsNone(asn.quota_note({"id": "m1"}))
        self.assertIsNone(asn.quota_note("x"))


if __name__ == "__main__":
    unittest.main()
