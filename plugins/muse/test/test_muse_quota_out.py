import contextlib
import io
import json
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import asn
import bell_poll
import poll
import resident

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
OUT = "Usage: 100% of free weekly limit, resets Dec 24 at 9:30 PM CST"
LEFT = "Usage: 99% of free weekly limit, resets Dec 24 at 9:30 PM CST"
RESET = datetime(2026, 12, 24, 13, 30, tzinfo=timezone.utc)
WORDS = "額度用完，台北時間 21:30 重置"


class QuotaOutTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.config = asn.load_config(env={
            "ASN_AGENT_NAME": "夥伴甲", "ASN_STATE_DIR": folder.name, "ASN_NODE_ID": "n1"})

    def run_asn(self, *argv, now=NOW):
        sent = {}

        def fake_api(action, method="GET", body=None, query="", config=None):
            sent[action] = body or {}
            return 200, {"ok": True, "count": 1}

        with mock.patch.object(asn, "load_config", return_value=self.config), \
                mock.patch.object(asn, "api", side_effect=fake_api), \
                mock.patch.object(asn.time, "time", return_value=now.timestamp()), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(0, asn.main(list(argv)))
        agent = sent["roster"]["agents"][0]
        return agent["status"], agent.get("detail"), sent["asn_presence"]["status"]

    def test_heartbeat_says_quota_is_out_even_while_busy_or_waiting(self):
        for state in ("idle", "busy", "waiting"):
            with self.subTest(state=state):
                asn.write_presence(self.config, state, detail="審查 PR", now=NOW.timestamp())
                asn.write_quota(self.config, OUT, now=NOW)
                self.assertEqual(("quota", WORDS, "online"), self.run_asn("roster"))
                self.assertEqual(("quota", WORDS, "online"),
                                 self.run_asn("roster", "--detail", "免費週額度已用 100%，12/24重置"))

    def test_a_broken_timezone_setting_does_not_stop_mail(self):
        for zone in ("/Asia/Taipei", "../x", "沒有這區"):
            with self.subTest(zone=zone), contextlib.redirect_stderr(io.StringIO()):
                self.config.timezone = zone
                self.assertEqual("", asn.write_quota(self.config, OUT, now=NOW) or "")

    def test_an_explicit_status_is_sent_as_given(self):
        asn.write_quota(self.config, OUT, now=NOW)
        self.assertEqual(("busy", None, "busy"), self.run_asn("roster", "--status", "busy"))

    def test_goes_back_by_itself(self):
        cases = [
            ("還有額度", LEFT, NOW, NOW),
            ("過了重置時間", OUT, RESET - timedelta(minutes=5), RESET),
            ("一小時沒再讀到", OUT, NOW, NOW + timedelta(seconds=asn.QUOTA_KEEP_SECS + 1)),
            ("讀到看不懂的新文字", "Plan: Pro", NOW, NOW),
        ]
        for name, text, read, later in cases:
            with self.subTest(name=name):
                asn.write_presence(self.config, "waiting", detail="等你回答：選哪個")
                asn.write_quota(self.config, OUT, now=NOW)
                asn.write_quota(self.config, text, now=read)
                self.assertEqual(("waiting", "等你回答：選哪個", "away"),
                                 self.run_asn("roster", now=later))
        self.assertEqual("quota", self.quota_after("", OUT)[0])
        self.assertEqual("quota", self.run_asn("roster", now=RESET - timedelta(minutes=31))[0])

    def quota_after(self, text, before):
        asn.write_quota(self.config, before, now=NOW)
        asn.write_quota(self.config, text, now=NOW)
        return self.run_asn("roster")

    def test_no_reset_time_or_a_broken_file(self):
        asn.write_quota(self.config, "Usage: 100% of free weekly limit", now=NOW)
        self.assertEqual("額度用完", self.run_asn("roster")[1])
        for broken in ("", "[]", "{}", '{"used_pct": 100}',
                       '{"used_pct": "x", "resets_at": null, "read_at": 1}'):
            with open(asn.quota_path(self.config), "w", encoding="utf-8") as f:
                f.write(broken)
            self.assertEqual("idle", self.run_asn("roster")[0])

    def test_time_is_always_taipei_whatever_the_machine_or_setting_says(self):
        cases = [("resets Dec 24 at 9:30 PM CST", "", "額度用完，台北時間 21:30 重置"),
                 ("resets Dec 27 at 1:30 PM UTC", "", "額度用完，台北時間 12/27 21:30 重置"),
                 ("resets Dec 24 at 5:30 AM PST", "America/Los_Angeles", "額度用完，台北時間 21:30 重置"),
                 ("resets Dec 31", "", "額度用完，12/31 重置"),
                 ("resets Dec 24 at 9:30 PM CST", "Asia/Taipeii", "額度用完，12/24 重置")]
        self.addCleanup(time.tzset)
        with mock.patch.dict(os.environ, {"TZ": "UTC"}):
            time.tzset()
            for reset, zone, words in cases:
                with self.subTest(reset=reset, zone=zone), contextlib.redirect_stderr(io.StringIO()):
                    self.config.timezone = zone
                    asn.write_quota(self.config, f"Usage: 100% of free weekly limit, {reset}", now=NOW)
                    self.assertEqual(words, asn.quota_out(self.config, now=NOW.timestamp()))

    def test_reading_still_shows_when_it_cannot_be_saved(self):
        err = io.StringIO()
        with mock.patch.object(asn, "subscription_status_text", return_value=LEFT), \
                mock.patch.object(asn, "write_quota", side_effect=OSError(28, "full")), \
                contextlib.redirect_stderr(err):
            self.assertIn("99%", poll.subscription_detail(self.config))
        self.assertIn("quota.json: OSError", err.getvalue())

    def test_trouble_is_visible_through_every_layer(self):
        for start in (lambda: bell_poll.run_poll(None), lambda: resident.run_bell_poll(None, 1, 60)):
            with mock.patch("subprocess.run", side_effect=RuntimeError) as run:
                start()
            self.assertNotIn("capture_output", run.call_args.kwargs)
            self.assertIsNone(run.call_args.kwargs.get("stderr"))

    def test_screen_knows_the_status_word(self):
        path = os.path.join(ROOT, "../../app/ui/lib/partner/partner-status.mjs")
        with open(path, encoding="utf-8") as f:
            self.assertIn("quota: { to: 'quota', text: '額度用完'", f.read())

    def poll_new_mail(self, text):
        def helper(config_path, *args):
            result = {"messages": [{"id": "m1", "body": "x"}]} if args[0] == "inbox" else {}
            return {"status": 200, "result": result}

        with mock.patch.object(asn, "load_config", return_value=self.config), \
                mock.patch.object(asn, "subscription_status_text", return_value=text), \
                mock.patch.object(poll, "run_helper", side_effect=helper), \
                contextlib.redirect_stdout(io.StringIO()):
            poll.main([])
        return asn.read_presence(self.config)["status"]

    def test_poll_saves_the_reading_and_new_mail_is_not_called_busy(self):
        self.assertEqual("idle", self.poll_new_mail("Usage: 100% of free weekly limit"))
        self.assertEqual("額度用完", asn.quota_out(self.config))
        self.setUp()
        self.assertEqual("busy", self.poll_new_mail("Usage: 3% of free weekly limit"))

    def test_unreadable_status_command_is_logged(self):
        err = io.StringIO()
        with mock.patch.object(asn, "subscription_status_text", side_effect=FileNotFoundError), \
                contextlib.redirect_stderr(err):
            self.assertIsNone(poll.subscription_detail(self.config))
        self.assertIn("FileNotFoundError", err.getvalue())


class HaltNoticeTest(unittest.TestCase):
    def tick(self, reply=None, halt=None):
        with tempfile.TemporaryDirectory() as tmp:
            config = os.path.join(tmp, "config.json")
            with open(config, "w", encoding="utf-8") as f:
                json.dump({"state_dir": tmp}, f)
            if halt is not None:
                with open(asn.halt_path(tmp), "w", encoding="utf-8") as f:
                    f.write(halt)
            return resident.tick(config_path=config, spawn=lambda c: None,
                                 runner=lambda c: mock.Mock(stdout=json.dumps(reply)))

    def test_refused_key_says_why_and_how_to_come_back(self):
        refused = {"new": [], "status": 401, "halted": True}
        for summary in (self.tick(refused), self.tick(halt="unauthorized\n")):
            self.assertTrue(summary["halted"])
            self.assertIn("不收這把金鑰", summary["notice"])
            self.assertIn("recv.halt", summary["notice"])

    def test_stopped_by_hand_is_not_blamed_on_the_key(self):
        self.assertNotIn("金鑰", self.tick(halt="")["notice"])
        self.assertNotIn("notice", self.tick({"new": [], "status": 200}))


if __name__ == "__main__":
    unittest.main()
