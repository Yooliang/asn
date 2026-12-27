import contextlib
import fcntl
import io
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import asn
import inbox
import resident

OUT = "Usage: 100% of free weekly limit, resets " + (
    datetime.now(timezone.utc) + timedelta(days=2)).strftime("%b %-d at %-I:%M %p") + " UTC"


class Relay(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), RelayHandler)
        self.mails, self.acked, self.kill_after_ack = [], [], False
        self.round = None


class RelayHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.do_POST()

    def do_POST(self):
        relay = self.server
        action = dict(urllib.parse.parse_qsl(self.path.partition("?")[2])).get("action")
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        if action == "ack":
            relay.acked += body["ids"]
            relay.mails = [m for m in relay.mails if m["id"] not in body["ids"]]
        if action == "room_list" and relay.kill_after_ack:
            os.killpg(relay.round.pid, signal.SIGKILL)
            return
        raw = json.dumps({"ok": True, "messages": relay.mails, "rooms": []}).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class WakeMissedTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = os.path.join(folder.name, "state")
        self.relay = Relay()
        self.addCleanup(self.relay.server_close)
        self.addCleanup(self.relay.shutdown)
        threading.Thread(target=self.relay.serve_forever, kwargs={"poll_interval": 0.01},
                         daemon=True).start()
        base = f"http://127.0.0.1:{self.relay.server_port}"
        self.path = os.path.join(folder.name, "config.json")
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump({"relay_url": f"{base}/relay", "public_config_url": f"{base}/none",
                       "state_dir": self.state, "node_id": "n1",
                       "subscription_status_cmd": "asn-test-no-such-command"}, f)
        self.config = asn.load_config(config_path=self.path)
        env = mock.patch.dict(os.environ, {"ASN_RELAY_KEY": "k" * 8, "no_proxy": "*"})
        env.start()
        self.addCleanup(env.stop)

    def mail(self, mail_id):
        self.relay.mails.append({"id": mail_id, "from_agent": "雯", "body": "請看",
                                 "created_at": "2026-12-27T05:00:00Z"})

    def run_round(self, command):
        self.seconds = command[command.index("--seconds") + 1]
        self.relay.round = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                            text=True, start_new_session=True)
        try:
            out, _ = self.relay.round.communicate(timeout=60)
        except subprocess.TimeoutExpired:
            os.killpg(self.relay.round.pid, signal.SIGKILL)
            raise
        return subprocess.CompletedProcess(command, 0, out)

    def wake(self):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(resident, "ensure_heartbeat", return_value=True), \
                mock.patch.object(resident.subprocess, "run",
                                  side_effect=lambda command, **kw: self.run_round(command)), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            resident.main(["--config", self.path])
        self.err = err.getvalue()
        return json.loads(out.getvalue())["new_count"]

    def usage(self, text, age=0):
        asn.write_quota(self.config, text, now=datetime.now(timezone.utc) - timedelta(seconds=age))

    def interrupted(self, mail_id):
        self.mail(mail_id)
        self.relay.kill_after_ack = True
        subprocess_run = mock.patch.object(resident, "print", side_effect=SystemExit, create=True)
        with subprocess_run, self.assertRaises(SystemExit):
            self.wake()
        self.relay.kill_after_ack = False

    def handle(self, mail_id):
        mails, done, _ = inbox.read_records(self.state)
        inbox.mark_done(self.state, mails, done, [mail_id])

    def test_mail_saved_by_a_killed_round_still_wakes_once(self):
        self.assertEqual(0, self.wake())
        self.interrupted("m1")
        self.assertEqual((["m1"], []), (self.relay.acked, self.relay.mails))
        self.assertEqual(1, self.wake())
        self.assertEqual("20", self.seconds)
        self.assertEqual("上一輪有 1 封信收下了還沒叫醒過，這一輪補叫\n", self.err)
        self.assertEqual((0, "50"), (self.wake(), self.seconds))

    def test_first_round_ever_can_be_the_killed_one(self):
        self.interrupted("m1")
        self.assertEqual(1, self.wake())

    def test_poll_that_dies_in_this_round_wakes_in_this_round(self):
        self.wake()
        self.mail("m1")
        self.relay.kill_after_ack = True
        self.assertEqual(1, self.wake())

    def test_old_pile_stays_quiet_and_handled_mail_is_not_repeated(self):
        os.makedirs(self.state)
        with open(os.path.join(self.state, "inbox.jsonl"), "w", encoding="utf-8") as f:
            f.write("".join(json.dumps({"id": f"old{i}"}) + "\n" for i in range(60)))
        self.assertEqual(0, self.wake())
        self.interrupted("m1")
        self.handle("m1")
        self.interrupted("m2")
        mails, done, _ = inbox.read_records(self.state)
        inbox.claim(self.state, mails, done, "m2")
        self.assertEqual(0, self.wake())

    def two_mails_then_quota_out(self):
        self.wake()
        self.mail("m1")
        self.mail("m2")
        self.assertEqual(2, self.wake())
        self.handle("m2")
        self.usage(OUT)
        self.assertEqual([0, 0], [self.wake(), self.wake()])

    def test_mail_left_by_quota_out_wakes_once_when_usage_drops(self):
        self.two_mails_then_quota_out()
        self.usage("看不懂的用量")
        self.assertEqual(0, self.wake())
        self.usage(OUT, age=7200)
        self.assertEqual(0, self.wake())
        self.usage("Usage: 3% of free weekly limit")
        self.assertEqual([1, 0], [self.wake(), self.wake()])

    def test_mail_left_by_quota_out_wakes_once_after_the_reset_time(self):
        self.two_mails_then_quota_out()
        os.unlink(asn.quota_path(self.config))
        self.assertEqual(0, self.wake())
        with mock.patch.object(resident.time, "time", return_value=time.time() + 3 * 86400):
            self.assertEqual([1, 0], [self.wake(), self.wake()])

    def test_second_round_at_the_same_time_does_not_wake_again(self):
        self.wake()
        self.interrupted("m1")
        with open(os.path.join(self.state, "bell_poll.lock"), "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertEqual(0, self.wake())
        self.assertEqual(1, self.wake())

    def test_broken_note_and_trimmed_mailbox_keep_the_old_pile_quiet(self):
        os.makedirs(self.state)
        box = os.path.join(self.state, "inbox.jsonl")
        pile = [json.dumps({"id": f"old{i}"}) + "\n" for i in range(9)]
        for broken in ("{", "[]", '{"first": "x"}', '{"first": 0, "told": 99, "quota_out": false, "resets_at": null}'):
            with open(box, "w", encoding="utf-8") as f, \
                    open(resident.told_path(self.state), "w", encoding="utf-8") as g:
                f.writelines(pile)
                g.write(broken)
            with contextlib.redirect_stderr(io.StringIO()) as err:
                self.assertEqual((9, 9), (resident.load_told(self.state)["first"],
                                          resident.load_told(self.state)["told"]))
            self.assertEqual("99" not in broken, "told.json: " in err.getvalue())
        with open(box, "w", encoding="utf-8") as f:
            f.writelines(pile[:5])
        self.interrupted("m3")
        self.assertEqual(1, self.wake())

    def test_files_that_cannot_be_used_do_not_stop_mail_or_wake_every_round(self):
        self.wake()
        for name in ("done.jsonl", "told.json"):
            with self.subTest(name=name):
                path = os.path.join(self.state, name)
                if os.path.exists(path):
                    os.unlink(path)
                os.mkdir(path)
                self.mail(name)
                self.assertEqual(1, self.wake())
                self.assertIn("told.json: IsADirectoryError", self.err)
                self.assertEqual(0, self.wake())
                os.rmdir(path)

    def test_note_that_cannot_be_saved_leaves_no_scraps(self):
        os.makedirs(resident.told_path(self.state))
        with self.assertRaises(OSError):
            resident.save_told(self.state, {})
        self.assertEqual(["told.json"], os.listdir(self.state))


if __name__ == "__main__":
    unittest.main()
