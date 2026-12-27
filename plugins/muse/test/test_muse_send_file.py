import contextlib
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import asn
import attach

ATT = "c8da09a1-6860-4084-b0d6-bea4b705025"
WEBP = b"RIFF\x1a\x00\x00\x00WEBPVP8L"
SAMPLES = {
    "圖.webp": WEBP, "報表.pdf": b"%PDF-1.7\n", "說明.txt": "你好".encode(), "筆記.md": b"# hi",
    "資料.json": b"{}", "表.csv": b"a,b", "包.zip": b"PK\x03\x04",
    "信.docx": b"PK\x03\x04", "帳.xlsx": b"PK\x03\x04", "簡報.pptx": b"PK\x03\x04",
}


class Relay(HTTPServer):
    def __init__(self):
        super().__init__(("127.0.0.1", 0), RelayHandler)
        self.calls, self.uploads, self.posts = [], {}, []
        self.commit_errors, self.put_status = [], 200
        self.lost = set()

    def kinds(self):
        return [c[0] for c in self.calls]


class RelayHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, status, body):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def read_body(self):
        return self.rfile.read(int(self.headers.get("content-length") or 0))

    def do_PUT(self):
        self.server.uploads[self.path.rsplit("/", 1)[1]] = (
            self.headers.get("content-type"), self.read_body())
        self.server.calls.append(("put", None))
        self.answer(self.server.put_status, {"ok": True})

    def do_POST(self):
        action = dict(urllib.parse.parse_qsl(self.path.partition("?")[2]))["action"]
        body = json.loads(self.read_body())
        self.server.calls.append((action, body))
        if action == "attach_init":
            att_id = ATT + str(self.server.kinds().count("attach_init"))
            url = f"http://127.0.0.1:{self.server.server_port}/up/{att_id}"
            return self.answer(200, {"id": att_id.upper(), "upload_url": url})
        if action == "attach_commit" and self.server.commit_errors:
            status, error = self.server.commit_errors.pop(0)
            return self.answer(status, {"error": error})
        if action in ("send", "room_post"):
            self.server.posts.append(body)
            lost = [i for i in body.get("attachment_ids", []) if i in self.server.lost]
            extra = {"attachments_missing": lost} if lost else {}
            return self.answer(200, {"id": "m1", "seq": 7, **extra})
        self.answer(200, {"ok": True})


class SendFileTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.tmp = folder.name
        self.relay = Relay()
        self.addCleanup(self.relay.server_close)
        self.addCleanup(self.relay.shutdown)
        threading.Thread(target=self.relay.serve_forever, kwargs={"poll_interval": 0.01},
                         daemon=True).start()
        self.config = self.file("config.json", json.dumps({
            "relay_url": f"http://127.0.0.1:{self.relay.server_port}/relay",
            "state_dir": os.path.join(self.tmp, "state"), "node_id": "n1"}).encode())

    def file(self, name, raw):
        path = os.path.join(self.tmp, name)
        with open(path, "wb") as f:
            f.write(raw)
        return path

    def run_main(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, {"ASN_RELAY_KEY": "k" * 8}), \
                mock.patch.object(asn, "COMMIT_RETRY_SECS", (0, 0)), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = asn.main(["--config", self.config, *argv])
        self.err = err.getvalue()
        return code, json.loads(out.getvalue())["result"]

    def send(self, *files, body="請看"):
        flags = [part for f in files for part in ("--file", f)]
        return self.run_main("send", "--to-node", "n2", "--expects-reply", "false",
                             "--body", body, *flags)

    def post(self, *files, body="請看"):
        flags = [part for f in files for part in ("--file", f)]
        return self.run_main("room_post", "--room", "g1", "--body", body, *flags)

    def test_every_file_kind_asn_accepts_can_be_sent(self):
        for name, raw in SAMPLES.items():
            with self.subTest(name=name):
                self.assertEqual(0, self.send(self.file(name, raw))[0])
                init = [b for a, b in self.relay.calls if a == "attach_init"][-1]
                photo = name.endswith(".webp")
                self.assertEqual(("image" if photo else "file", name, len(raw)),
                                 (init["kind"], init["name"], init["bytes"]))
                mail = self.relay.posts[-1]
                self.assertEqual((init["mime"], raw), self.relay.uploads[mail["attachment_ids"][0]])
                self.assertEqual(f"{'〔照片〕' if photo else '〔檔案〕'}{name}\n請看", mail["body"])

    def test_what_can_be_sent_is_what_can_be_opened(self):
        self.assertEqual(set(asn.ATTACH_TYPES.values()), set(attach.EXTENSIONS))
        self.assertEqual({os.path.splitext(n)[1] for n in SAMPLES}, set(asn.ATTACH_TYPES))

    def test_one_bad_file_stops_everything_before_the_network(self):
        good = self.file("好.pdf", b"%PDF-")
        cases = [
            (self.file("a.png", b"x"), "請先轉成 webp"),
            (self.file("a.exe", b"MZ"), "不能寄"),
            (self.file("noext", b"x"), "不能寄"),
            (self.file("空.txt", b""), "空的"),
            (self.file("假.pdf", b"<html>"), "對不上"),
            (self.file("假.txt", b"a\0b"), "對不上"),
            (self.file("大.webp", WEBP + b"\0" * (5 * 1024 * 1024)), "至多 5 MB"),
            (self.file("大.csv", b"a" * (25 * 1024 * 1024 + 1)), "至多 25 MB"),
            (os.path.join(self.tmp, "沒有.pdf"), "找不到"),
        ]
        for bad, words in cases:
            for run in (self.send, self.post):
                with self.subTest(words=words, run=run.__name__):
                    code, result = run(good, bad)
                    self.assertEqual(1, code)
                    self.assertIn(words, result["error"])
        self.assertIn("一次最多 4 個", self.send(*[good] * 5)[1]["error"])
        self.assertIn("內文是空的", self.send(body=" ")[1]["error"])
        self.assertEqual([], self.relay.calls)

    def test_file_without_words_is_enough(self):
        self.assertEqual(0, self.send(self.file("報表.pdf", b"%PDF-"), body="")[0])
        self.assertEqual("〔檔案〕報表.pdf", self.relay.posts[-1]["body"])

    def test_name_keeps_its_extension_after_the_backend_cleans_it(self):
        for stem, want in (("字" * 75, "字" * 75), ("字" * 76, "字" * 75), ("😀" * 40, "😀" * 37),
                           ("「報表」(1)", "報表 1"), ("..", "file"), ("a\u202eb", "a b")):
            with self.subTest(stem=stem):
                name = asn.attachment_name(stem, ".docx")
                self.assertEqual(want + ".docx", name)
                self.assertLessEqual(len(name.encode("utf-16-le")) // 2, 80)

    def test_failed_upload_sends_nothing(self):
        path = self.file("報表.pdf", b"%PDF-")
        self.relay.put_status = 500
        for run in (self.send, self.post):
            code, result = run(path)
            self.assertEqual(1, code)
            self.assertIn("還沒寄出", result["error"])
        self.relay.put_status = 200
        self.relay.commit_errors = [(500, "storage_unavailable")] * 3
        self.assertIn("再試一次", self.send(path)[1]["error"])
        self.assertEqual([], self.relay.posts)

    def test_only_the_confirm_step_is_retried_when_storage_is_slow(self):
        self.relay.commit_errors = [(500, "storage_unavailable")] * 2
        self.assertEqual(0, self.send(self.file("報表.pdf", b"%PDF-"))[0])
        self.assertEqual(["attach_init", "put", *["attach_commit"] * 3, "send"], self.relay.kinds())

    def test_mail_sent_without_a_file_says_which_and_not_to_resend(self):
        self.relay.lost = {ATT + "2"}
        code, result = self.send(self.file("甲.pdf", b"%PDF-"), self.file("乙.txt", b"x"))
        self.assertEqual((5, "m1"), (code, result["id"]))
        self.assertIn("〔檔案〕乙.txt 沒附上", result["attach_note"])
        self.assertNotIn("甲.pdf", result["attach_note"])
        self.assertIn("不要整份重寄", result["attach_note"])

    def test_room_post_without_a_file_says_which_and_not_to_resend(self):
        path = self.file("甲.pdf", b"%PDF-")
        self.assertEqual((0, {"id": "m1", "seq": 7}), self.post(path))
        self.assertEqual("〔檔案〕甲.pdf\n請看", self.relay.posts[-1]["body"])
        self.relay.lost = {ATT + "2"}
        code, result = self.post(path)
        self.assertEqual((5, 7), (code, result["seq"]))
        self.assertIn("訊息已發出，但 〔檔案〕甲.pdf 沒附上", result["attach_note"])


if __name__ == "__main__":
    unittest.main()
