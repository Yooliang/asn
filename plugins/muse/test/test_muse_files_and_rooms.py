import contextlib
import http.client
import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import asn
import attach
import inbox
import poll

ATT_ID = "c8da09a1-6860-4084-b0d6-bea4b7050255"
WEBP = b"RIFF\x1a\x00\x00\x00WEBPVP8L"


class Base(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.tmp = folder.name
        self.state = os.path.join(self.tmp, "state")
        os.makedirs(self.state)
        self.config = os.path.join(self.tmp, "config.json")
        with open(self.config, "w", encoding="utf-8") as f:
            json.dump({"state_dir": self.state, "node_id": "n1"}, f)

    def run_main(self, module, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = module.main(["--config", self.config, *argv])
        return code, json.loads(out.getvalue()), err.getvalue()

    def poll_with(self, messages=(), room_messages=(), member="n1~Muse A"):
        acked = []

        def helper(config_path, *args):
            if args[0] == "inbox":
                return {"status": 200, "result": {"messages": list(messages)}}
            if args[0] == "ack":
                acked.extend(args[1:])
            if args[0] == "room_list" and room_messages:
                return {"status": 200, "result": {"rooms": [
                    {"id": "g4bbaa69b0789", "last_seq": 9, "mine": [{"member": member}]}]}}
            if args[0] == "room_read":
                return {"status": 200, "result": {"messages": list(room_messages)}}
            return {"status": 200, "result": {}}

        with mock.patch.object(poll, "run_helper", side_effect=helper):
            code, data, _ = self.run_main(poll, "--fast")
        return code, data, acked


class RoomMentionTest(Base):
    def test_mention_can_be_read_claimed_and_done_whatever_the_partner_is_called(self):
        for name in ("Muse A", "甲/乙", "..", "家\u200d人", "長" * 60, "😀" * 60, "a\\b"):
            with self.subTest(name=name):
                self.setUp()
                rid = f"room:g4bbaa69b0789:9:t1-65902f51~{name}"
                self.poll_with(room_messages=[{
                    "seq": 9, "for_me": True, "from": "n2~乙", "from_name": "乙",
                    "at": "2026-12-24T00:00:00Z", "body": "請看"}], member=f"t1-65902f51~{name}")
                code, data, err = self.run_main(inbox)
                self.assertEqual((0, ""), (code, err))
                shown = data["result"]["messages"]
                self.assertEqual([(rid, "g4bbaa69b0789", 9)],
                                 [(m["id"], m["room"], m["seq"]) for m in shown])
                code, data, _ = self.run_main(inbox, "claim", rid)
                self.assertEqual(0, code)
                files = [f for f in os.listdir(os.path.join(self.state, "processing"))
                         if f != ".lock"]
                self.assertEqual(1, len(files))
                self.assertEqual(1, self.run_main(inbox, "claim", rid)[0])
                token = data["result"]["token"]
                self.assertEqual(0, self.run_main(inbox, "done", rid, "--token", token)[0])
                self.assertEqual([".lock"],
                                 os.listdir(os.path.join(self.state, "processing")))
                self.assertEqual(0, self.run_main(inbox)[1]["result"]["shown"])

    def test_room_photo_is_kept_and_listed_with_how_to_open_it(self):
        self.poll_with(room_messages=[{
            "seq": 9, "for_me": True, "body": "看圖", "at": "2026-12-24T00:00:00Z",
            "attachments": [{"id": ATT_ID, "name": "圖.webp", "mime": "image/webp",
                             "bytes": 34, "expired": False}]}])
        message = self.run_main(inbox)[1]["result"]["messages"][0]
        self.assertEqual([{"id": ATT_ID, "name": "圖.webp", "mime": "image/webp",
                           "bytes": 34, "expired": False}], message["attachments"])
        self.assertIn("attach.py --id", message["attachments_hint"])


class NamesTest(Base):
    def test_names_are_cleaned_in_the_poll_result_and_kept_as_is_in_the_inbox(self):
        flag = "\U0001f3f4\U000e0067\U000e0062\U000e0065\U000e006e\U000e0067\U000e007f"
        mail = {"id": "mail-names", "from_node": "w\u20289", "from_agent": f" 小明\t二號{flag}\U000e0041\n",
                "to_agent": "阿華\u00ad\U0001f469\u200d\U0001f4bb", "body": "第一行\n第二行"}
        shown = self.poll_with(messages=[mail])[1]["new"][0]
        self.assertEqual(["w 9", f"小明 二號{flag}", "阿華\U0001f469\u200d\U0001f4bb", "第一行\n第二行"],
                         [shown[k] for k in ("from_node", "from_agent", "to_agent", "body")])
        with open(os.path.join(self.state, "inbox.jsonl"), encoding="utf-8") as f:
            self.assertEqual(mail["from_agent"], json.loads(f.readlines()[-1])["from_agent"])


class HalfLineTest(Base):
    def test_half_written_line_does_not_stop_receiving(self):
        path = os.path.join(self.state, "inbox.jsonl")
        poll.append_durable(path, {"id": "mail-old", "body": "舊信"})
        with open(path, "ab") as f:
            f.write(b'5\n\xff\n{"id": "mail-ha')
        mails = [{"id": "mail-old", "body": "舊信"}, {"id": "mail-half", "body": "寫到一半的那封"}]
        code, data, acked = self.poll_with(messages=mails)
        self.assertEqual(0, code)
        self.assertEqual(["mail-half"], [m["id"] for m in data["new"]])
        self.assertEqual(["mail-old", "mail-half"], acked)
        _, data, _ = self.run_main(inbox)
        self.assertEqual({"mail-old", "mail-half"},
                         {m["id"] for m in data["result"]["messages"]})
        self.assertEqual([], self.poll_with(messages=mails)[1]["new"])


class UnreachableTest(Base):
    def run_offline(self, *argv, error=http.client.RemoteDisconnected("x")):
        with mock.patch.dict(os.environ, {"ASN_RELAY_KEY": "k" * 8}), \
                mock.patch.object(asn, "RESEND_SECS", (0, 0, 0)), \
                mock.patch("urllib.request.OpenerDirector.open", side_effect=error):
            return self.run_main(asn, *argv)

    def test_lost_connection_is_json_in_plain_words(self):
        for error in (http.client.RemoteDisconnected("x"), TimeoutError(), OSError(111, "refused"),
                      urllib.error.URLError("certificate verify failed")):
            code, data, err = self.run_offline("list", error=error)
            self.assertEqual((1, 503), (code, data["status"]))
            self.assertIn("連不到 ASN", data["result"]["error"])
            self.assertNotIn("不確定", data["result"]["error"])
            self.assertIn(type(error).__name__, err)
        self.assertIn("certificate verify failed", err)

    def test_send_and_room_post_say_it_may_have_gone_out(self):
        with mock.patch.object(asn, "own_node_id", return_value="n1"):
            _, data, _ = self.run_offline("send", "--to-node", "n2", "--body", "x",
                                          "--expects-reply", "false")
        self.assertIn("不確定有沒有寄出", data["result"]["error"])
        _, data, _ = self.run_offline("room_post", "--room", "g1", "--body", "x")
        self.assertIn("不確定有沒有貼出去", data["result"]["error"])

    def test_server_error_is_not_blamed_on_the_key(self):
        config = asn.Config()
        with mock.patch.object(asn, "api", return_value=(500, {})):
            with self.assertRaisesRegex(RuntimeError, "HTTP 500"):
                asn.own_node_id(config)
        with mock.patch.object(asn, "api", return_value=(401, {})):
            with self.assertRaisesRegex(RuntimeError, "確認金鑰"):
                asn.own_node_id(config)


class SendOnceTest(Base):
    COMMANDS = {"send": ("send", "--to-node", "n2", "--body", "x", "--expects-reply", "false"),
                "room_post": ("room_post", "--room", "g1", "--body", "x")}

    def run_replies(self, action, *replies):
        bodies = []

        def reply(_, request, timeout=None):
            bodies.append(json.loads(request.data))
            status, raw = replies[min(len(bodies), len(replies)) - 1]
            if status == 0:
                raise http.client.RemoteDisconnected("x")
            if status >= 400:
                raise urllib.error.HTTPError(request.full_url, status, "x", None, io.BytesIO(raw))
            response = mock.MagicMock(status=status)
            response.__enter__.return_value = response
            response.read.return_value = raw
            return response

        with mock.patch.dict(os.environ, {"ASN_RELAY_KEY": "k" * 8}), \
                mock.patch.object(asn, "RESEND_SECS", (0, 0, 0)), \
                mock.patch("urllib.request.OpenerDirector.open", autospec=True, side_effect=reply):
            code, data, _ = self.run_main(asn, *self.COMMANDS[action])
        return code, data, [b.get("client_id") for b in bodies]

    def test_broken_gateway_or_line_is_resent_with_the_same_client_id(self):
        done = (200, b'{"id": "m1", "seq": 7}')
        for action in self.COMMANDS:
            code, data, ids = self.run_replies(action, (502, b"<html>"), (0, b""), done)
            self.assertEqual((0, 200), (code, data["status"]))
            self.assertEqual(3, len(ids))
            self.assertEqual(1, len(set(ids)))
            self.assertRegex(ids[0], r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

    def test_reply_that_is_not_from_asn_is_never_success(self):
        for action in self.COMMANDS:
            for broken in ((200, b"<html>blocked</html>"), (200, b""), (200, b"[]"), (200, b'{"ok": true}'), (504, b"")):
                code, data, ids = self.run_replies(action, broken)
                self.assertEqual((1, 503, 4), (code, data["status"], len(ids)))
                self.assertIn("不確定", data["result"]["error"])
                self.assertIn("先問", data["result"]["error"])

    def test_plain_refusal_is_not_resent_unless_an_earlier_try_was_lost(self):
        refused = (400, b'{"error": "unknown_to_node"}')
        code, data, ids = self.run_replies("send", refused)
        self.assertEqual((1, 400, {"error": "unknown_to_node"}, 1), (code, data["status"], data["result"], len(ids)))
        code, data, ids = self.run_replies("send", (0, b""), refused)
        self.assertEqual((1, 503, 2), (code, data["status"], len(ids)))
        self.assertIn("不確定", data["result"]["error"])


class AttachTest(Base):
    def get(self, *argv, status=200, raw=WEBP, **info):
        reply = {"url": "https://relay.myasn.app/storage/x", "name": "圖 1.webp",
                 "mime": "image/webp", "bytes": len(raw), **info}
        with mock.patch.object(asn, "api", return_value=(status, reply)) as api, \
                mock.patch.object(attach, "download", return_value=raw) as down:
            code, data, _ = self.run_main(attach, "--id", ATT_ID, *argv)
        self.calls = (api.call_args, down.call_count)
        return code, data["result"]

    def test_saves_once_into_state_dir(self):
        code, result = self.get()
        self.assertEqual(0, code)
        self.assertEqual(os.path.join(self.state, "attachments", "c8da09a1-圖_1.webp"),
                         result["saved"])
        with open(result["saved"], "rb") as f:
            self.assertEqual(WEBP, f.read())
        self.assertEqual(0o600, os.stat(result["saved"]).st_mode & 0o777)
        self.assertIn(ATT_ID, self.calls[0].kwargs["query"])
        self.assertEqual((0, result), self.get())
        self.assertEqual(0, self.calls[1])
        self.assertEqual(1, len(os.listdir(os.path.dirname(result["saved"]))))

    def test_name_cannot_leave_the_folder(self):
        code, result = self.get(name="../../etc/x")
        self.assertEqual(0, code)
        self.assertEqual(os.path.join(self.state, "attachments"),
                         os.path.dirname(result["saved"]))

    def test_out_never_overwrites(self):
        out = os.path.join(self.tmp, "a.webp")
        self.assertEqual(0, self.get("--out", out)[0])
        code, result = self.get("--out", out)
        self.assertEqual(1, code)
        self.assertIn("不覆蓋", result["error"])

    def test_refusals_say_why_and_leave_no_file(self):
        cases = [
            ({"status": 404}, "找不到這個附件"),
            ({"status": 410}, "已過期"),
            ({"status": 500}, "HTTP 500"),
            ({"url": "https://example.com/x"}, "不在 ASN 的主機上"),
            ({"mime": "text/html"}, "不認得的檔案型別"),
            ({"bytes": 1}, "沒有完成"),
            ({"raw": b"<html>nope</html>"}, "內容跟型別對不上"),
            ({"raw": WEBP + b"\0" * (5 * 1024 * 1024)}, "超過上限"),
        ]
        for info, words in cases:
            with self.subTest(words=words):
                code, result = self.get(**info)
                self.assertEqual(1, code)
                self.assertIn(words, result["error"])
        self.assertFalse(os.path.exists(os.path.join(self.state, "attachments")))


if __name__ == "__main__":
    unittest.main()
