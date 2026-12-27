import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import asn
import inbox
import poll

START = 1_800_000_000
MINUTE = 60


class ProgressTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = os.path.join(folder.name, "config.json")
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump({"state_dir": folder.name, "node_id": "n1"}, f)
        self.config = asn.load_config(config_path=self.path)

    def run_at(self, now, module, *argv):
        self.sent = {}

        def fake_api(action, method="GET", body=None, query="", config=None):
            self.sent[action] = body or {}
            return 200, {"ok": True, "id": "m1", "seq": 1}

        with mock.patch.object(asn, "api", side_effect=fake_api), \
                mock.patch("time.time", return_value=now), \
                contextlib.redirect_stdout(io.StringIO()):
            return module.main(["--config", self.path, *argv])

    def progress_at(self, minutes, *argv):
        self.run_at(START + minutes * MINUTE, asn, "roster", *argv)
        return self.sent["roster"]["agents"][0].get("progress_at")

    def busy(self, minutes=0):
        self.run_at(START + minutes * MINUTE, asn, "presence", "busy", "--detail", "編譯",
                    "--ttl-secs", "3600")

    def test_quiet_for_over_ten_minutes_tells_when_it_last_did_something(self):
        self.busy()
        self.assertIsNone(self.progress_at(10))
        self.assertEqual("編譯", self.sent["roster"]["agents"][0]["detail"])
        self.assertEqual(START * 1000, self.progress_at(11))
        self.assertEqual("可能停住了，16:00 之後沒有新進度・編譯", self.sent["roster"]["agents"][0]["detail"])
        self.assertEqual(START * 1000, self.progress_at(40))
        self.run_at(START + 41 * MINUTE, asn, "roster", "--detail", "很長的說明" * 11 + "已用 63%")
        self.assertEqual("可能停住了，16:00 之後沒有新進度", self.sent["roster"]["agents"][0]["detail"])
        self.assertIsNone(self.progress_at(11, "--status", "busy"))

    def test_the_day_is_named_when_it_was_yesterday(self):
        night = (24 - 16) * 60 - 5
        self.busy(night)
        self.assertEqual((START + night * MINUTE) * 1000, self.progress_at(night + 11))
        self.assertRegex(self.sent["roster"]["agents"][0]["detail"], r"^可能停住了，1/15 23:55 之後")

    def test_anything_the_agent_does_counts(self):
        poll.append_durable(os.path.join(self.config.resolved_state_dir(), "inbox.jsonl"),
                            {"id": "mail-0001", "body": "x"})
        acts = [(asn, "send", "--to-node", "n2", "--body", "x", "--expects-reply", "false"),
                (asn, "room_post", "--room", "g1", "--body", "x"),
                (inbox, "claim", "mail-0001"),
                (asn, "presence", "busy", "--detail", "編譯", "--ttl-secs", "3600")]
        for module, *argv in acts:
            with self.subTest(argv=argv[0]):
                self.busy()
                self.assertEqual(0, self.run_at(START + 9 * MINUTE, module, *argv))
                self.assertIsNone(self.progress_at(19))
                self.assertEqual((START + 9 * MINUTE) * 1000, self.progress_at(20))

    def test_heartbeat_and_reading_do_not_count(self):
        self.busy()
        self.progress_at(9)
        self.run_at(START + 9 * MINUTE, inbox)
        self.run_at(START + 9 * MINUTE, asn, "inbox")
        self.assertEqual(START * 1000, self.progress_at(11))

    def test_not_busy_or_no_record_sends_nothing(self):
        self.busy()
        self.run_at(START, asn, "presence", "waiting", "--detail", "等你回答：選哪個")
        self.assertIsNone(self.progress_at(30))
        self.run_at(START, asn, "presence", "idle")
        self.assertIsNone(self.progress_at(30))
        asn.write_presence(self.config, "busy", detail="處理 ASN 信件", ttl_secs=3600,
                           now=START + 5 * MINUTE)
        self.assertIsNone(self.progress_at(30))
        os.unlink(asn.activity_path(self.config))
        self.assertIsNone(self.progress_at(30))

    def test_ten_minutes_is_the_same_number_the_screen_uses(self):
        path = os.path.join(ROOT, "../../app/ui/lib/partner/partner-state.mjs")
        with open(path, encoding="utf-8") as f:
            self.assertIn("MAYBE_STUCK_AFTER_MS = 10 * 60 * 1000", f.read())
        self.assertEqual(600, asn.MAYBE_STUCK_AFTER_SECS)


if __name__ == "__main__":
    unittest.main()
