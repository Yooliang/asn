import contextlib
import io
import json
import os
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import asn
import attach
import bell_poll
import inbox
import poll
import resident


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
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = module.main(["--config", self.config, *argv])
        return code, json.loads(out.getvalue())


class WakeTest(Base):
    def setUp(self):
        super().setUp()
        self.now = time.time()

    def store(self, *ids):
        for mail_id in ids:
            poll.append_durable(os.path.join(self.state, "inbox.jsonl"),
                                {"id": mail_id, "from_agent": "阿華", "body": "請處理"})

    def tick(self, new=(), minutes=0, runner=None):
        self.now += minutes * 60
        done = mock.Mock(stdout=json.dumps(
            {"new": [{"id": mail_id} for mail_id in new], "doorbell": "joined"}))
        with mock.patch.object(resident.time, "time", return_value=self.now):
            return resident.tick(config_path=self.config, spawn=lambda command: None,
                                 runner=runner or (lambda command: done))["new_count"]

    def claim(self, mail_id):
        _, data = self.run_main(inbox, "claim", mail_id)
        os.utime(inbox.claim_path(self.state, mail_id), (self.now, self.now))
        return data["result"]["token"]

    def test_8454_mail_stored_by_a_stopped_round_wakes_next_round(self):
        self.store("mail-0001")
        self.assertEqual(1, self.tick())

    def test_8454_poll_timeout_still_wakes_for_mail_already_stored(self):
        def slow_poll(command, **kwargs):
            self.store("mail-0001")
            raise bell_poll.subprocess.TimeoutExpired("poll.py", 90)

        def runner(command):
            with mock.patch.object(bell_poll, "public_config", side_effect=RuntimeError("x")), \
                    mock.patch.object(bell_poll.subprocess, "run", side_effect=slow_poll), \
                    contextlib.redirect_stdout(io.StringIO()) as out:
                bell_poll.main(command[2:])
            return mock.Mock(stdout=out.getvalue())

        self.assertEqual(1, self.tick(runner=runner))

    def test_8454_same_mail_is_not_woken_every_round_and_gaps_double(self):
        self.store("mail-0001")
        woken = [minute for minute in range(0, 160)
                 if self.tick(minutes=1 if minute else 0)]
        self.assertEqual([0, 10, 30, 70, 150], woken)

    def test_8454_gap_never_grows_past_one_day(self):
        self.store("mail-0001")
        for _ in range(12):
            self.assertEqual(1, self.tick(minutes=24 * 60))
        self.assertEqual(0, self.tick(minutes=23 * 60))

    def test_8454_new_mail_wakes_at_once_and_restarts_the_gap(self):
        self.store("mail-0001")
        self.tick()
        self.assertEqual(1, self.tick(minutes=10))
        self.store("mail-0002")
        self.assertEqual(2, self.tick(new=["mail-0002"], minutes=1))
        self.assertEqual(0, self.tick(minutes=9))
        self.assertEqual(2, self.tick(minutes=1))

    def test_8454_claimed_mail_is_quiet_until_the_claim_expires(self):
        self.store("mail-0001", "mail-0002")
        self.assertEqual(2, self.tick())
        self.now += 60
        self.claim("mail-0001")
        self.store("mail-0003")
        self.assertEqual(2, self.tick(new=["mail-0003"], minutes=1))
        for mail_id in ("mail-0002", "mail-0003"):
            self.run_main(inbox, "done", mail_id)
        self.assertEqual(0, self.tick(minutes=8))
        self.assertEqual(1, self.tick(minutes=2))

    def test_8454_done_mail_never_wakes_again(self):
        self.store("mail-0001")
        self.assertEqual(1, self.tick(new=["mail-0001"]))
        self.run_main(inbox, "done", "mail-0001", "--token", self.claim("mail-0001"))
        self.assertEqual(0, self.tick(minutes=60))

    def test_8454_mail_claimed_before_the_round_ends_is_not_counted(self):
        self.store("mail-0001")
        self.claim("mail-0001")
        self.assertEqual(0, self.tick(new=["mail-0001"]))

    def test_8454_overlapping_rounds_wake_once_for_the_same_mail(self):
        self.store("mail-0001")
        self.assertEqual([1, 0], [self.tick(), self.tick(new=["mail-0001"])])

    def test_8454_broken_or_unwritable_wake_file_still_wakes(self):
        self.store("mail-0001")
        path = os.path.join(self.state, "wake.json")
        for broken in ("", "[]", "{}", '{"at": "x", "gap": 1, "ids": ["mail-0001"]}'):
            with open(path, "w", encoding="utf-8") as f:
                f.write(broken)
            self.assertEqual([1, 0], [self.tick(), self.tick()], broken)
        os.unlink(path)
        os.mkdir(path)
        self.assertEqual(1, self.tick(new=["mail-0001"]))

    def test_8454_bell_poll_lists_the_mail_id(self):
        done = mock.Mock(stdout=json.dumps({"status": 200, "new": [{"id": "mail-0001"}]}))
        with mock.patch.object(bell_poll.subprocess, "run", return_value=done):
            self.assertEqual("mail-0001", bell_poll.run_poll(None)["new"][0]["id"])


class Utf16Test(unittest.TestCase):
    def test_8454_utf16_text_files_are_accepted(self):
        text = "\ufeff姓名,電話\r\n小明Ø,1\r\n"
        for mime in ("text/csv", "text/plain", "text/markdown"):
            for encoding in ("utf-16-le", "utf-16-be", "utf-8"):
                with self.subTest(mime=mime, encoding=encoding):
                    self.assertTrue(attach.content_matches(mime, text.encode(encoding)))

    def test_8454_files_that_only_look_like_utf16_are_still_refused(self):
        raw = "\ufeffname,數量\r\n".encode("utf-16-le")
        program = b"\xff\xfeMZ\x90\0\x03\0\0\0\x04\0\0\0"
        for broken in (raw[1:], raw[:-1], raw[2:], program, program[2:]):
            with self.subTest(broken=broken):
                self.assertFalse(attach.content_matches("text/csv", broken))
        self.assertFalse(attach.content_matches("application/pdf", raw))


class DashBodyTest(Base):
    def sent(self, *argv):
        with mock.patch.object(asn, "post_once", return_value=(200, {"id": "m1"})) as post:
            self.assertEqual(0, self.run_main(asn, *argv)[0])
        return post.call_args.args[1]

    def test_8454_body_starting_with_a_dash_is_sent_as_written(self):
        for body in ("-先改標題\n-再改", "---\n重點：好了", "-hello", "-", "--", "--完成=是", "-5",
                     "- 有 空格", "照舊\n-第二行"):
            with self.subTest(body=body):
                self.assertEqual(body, self.sent("room_post", "--room", "g1", "--body", body)["body"])
                self.assertEqual(body, self.sent("send", "--to-node", "n2", "--body", body,
                                                 "--expects-reply", "false")["body"])
                self.assertEqual(body, self.sent("room_post", f"--body={body}", "--room", "g1")["body"])

    def test_8454_body_starting_with_a_dash_works_from_the_command_line(self):
        argv = ["asn.py", "--config", self.config, "room_post", "--room", "g1", "--body", "-先改標題"]
        with mock.patch.object(sys, "argv", argv), \
                mock.patch.object(asn, "post_once", return_value=(200, {"seq": 1})) as post, \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(0, asn.main())
        self.assertEqual("-先改標題", post.call_args.args[1]["body"])

    def test_8454_forgotten_body_is_still_an_error_not_a_message(self):
        for argv in (("room_post", "--body", "--room=g1"),
                     ("send", "--to-node", "n2", "--expects-reply", "false", "--body", "--to-agent=阿華"),
                     ("send", "--to-node", "n2", "--expects-reply", "false", "--body", "--reply=m1")):
            with self.subTest(argv=argv), mock.patch.object(asn, "post_once") as post:
                with self.assertRaises(SystemExit) as stopped:
                    self.run_main(asn, *argv)
                self.assertEqual(2, stopped.exception.code)
                post.assert_not_called()


class MissingFileTest(Base):
    def test_8454_wrong_attachment_path_is_json_and_nothing_is_sent(self):
        for path in (os.path.join(self.tmp, "沒有.webp"), self.tmp):
            with mock.patch.object(asn, "post_once") as post:
                code, data = self.run_main(asn, "send", "--to-node", "n2", "--body", "x",
                                           "--expects-reply", "false", "--attach", path)
            self.assertEqual((1, 400), (code, data["status"]))
            self.assertIn(f"檔案打不開：{path}", data["result"]["error"])
            post.assert_not_called()


if __name__ == "__main__":
    unittest.main()
