import contextlib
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
import bell_poll
import heartbeat
import poll
import resident

PAUSED = {"error": "unauthorized", "reason": "unknown", "code": "tenant_inactive"}
UNKNOWN = {"error": "unauthorized", "reason": "unknown"}
REVOKED = {"error": "unauthorized", "reason": "revoked", "message": "金鑰已被移除，要重新加入"}
MAIL = {"id": "m1", "from_agent": "阿華", "body": "恢復後的信"}


class PausedTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = os.path.join(folder.name, "state")
        self.config = os.path.join(folder.name, "config.json")
        with open(self.config, "w", encoding="utf-8") as f:
            json.dump({"state_dir": self.state, "node_id": "n1"}, f)
        self.refuse = None
        self.only = None
        self.rooms = {"rooms": []}
        for patch in (mock.patch.dict(os.environ, {"ASN_RELAY_KEY": "test"}),
                      mock.patch.object(asn, "api", self.api(asn.api)),
                      mock.patch.object(poll.fcntl, "flock"),
                      mock.patch.object(poll, "run_helper", self.helper),
                      mock.patch.object(heartbeat.subprocess, "run", self.child),
                      mock.patch.object(bell_poll.subprocess, "run", self.child)):
            patch.start()
            self.addCleanup(patch.stop)

    def api(self, real):
        def call(action, *args, **kwargs):
            if self.refuse and self.only in (None, action):
                broken = urllib.error.HTTPError("https://x", 401, "", {}, io.BytesIO(json.dumps(self.refuse).encode()))
                with mock.patch.object(asn.urllib.request, "build_opener",
                                       return_value=mock.Mock(open=mock.Mock(side_effect=broken))):
                    return real(action, *args, **kwargs)
            answers = {"whoami": {"node_id": "n1"}, "inbox": {"messages": [MAIL]}, "room_list": self.rooms}
            return 200, answers.get(action, {"ok": True})
        return call

    def main(self, module, *argv):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = module.main(["--config", self.config, *argv])
        return code, out.getvalue()

    def helper(self, _config, *args):
        return json.loads(self.main(asn, *args)[1])

    def child(self, command, **_):
        module = {"asn.py": asn, "poll.py": poll}[os.path.basename(command[1])]
        return mock.Mock(stdout=self.main(module, *[a for a in command[2:] if a not in ("--config", self.config)])[1])

    def halted(self):
        return os.path.exists(asn.halt_path(self.state))

    def test_poll_keeps_going_while_the_account_is_paused(self):
        for only in (None, "inbox", "room_list"):
            self.refuse, self.only = PAUSED, only
            code, out = self.main(poll)
            said = json.loads(out)
            self.assertEqual((code, said["status"], said["error"], said["notice"], self.halted()),
                             (5, 401, "tenant_inactive", asn.PAUSED_TEXT, False), only)
        self.refuse = None
        self.assertEqual(self.main(poll)[0], 0)
        self.assertIn(MAIL["id"], [m["id"] for m in poll.read_jsonl(os.path.join(self.state, "inbox.jsonl"))])

    def test_poll_still_stops_for_a_refused_key(self):
        for refuse in (UNKNOWN, REVOKED):
            for only in (None, "inbox", "room_list"):
                self.refuse, self.only = refuse, only
                self.main(poll)
                self.assertTrue(self.halted(), (refuse, only))
                os.remove(asn.halt_path(self.state))

    def test_heartbeat_keeps_beating_while_paused_and_stops_for_a_refused_key(self):
        self.refuse = PAUSED
        code, out = self.main(heartbeat, "--once")
        self.assertEqual((code, json.loads(out)), (1, {"beats": 1, "last_status": "tenant_inactive"}))
        self.assertFalse(self.halted())
        self.refuse = None
        self.assertEqual(self.main(heartbeat, "--once")[0], 0)
        self.refuse = UNKNOWN
        self.assertTrue(json.loads(self.main(heartbeat, "--once")[1])["halted"])
        self.assertTrue(self.halted())

    def tick(self, **how):
        return resident.tick(config_path=self.config, spawn=lambda command: None, runner=lambda command: mock.Mock(
            stdout=json.dumps({**bell_poll.run_poll(self.config, **how), "doorbell": "fallback"})))

    def test_paused_halfway_through_a_round_does_not_stop_the_next_one(self):
        self.rooms = {"dm_rooms": True, "rooms": [{"id": "d1", "last_seq": 1, "pair": True, "mine": [{"member": "n1~小真"}]}]}
        for only, how in (("inbox", {}), ("room_list", {}), ("room_list", {"rooms_only": True}),
                          ("room_read", {}), ("room_read", {"rooms_only": True})):
            self.refuse, self.only = PAUSED, only
            said = self.tick(**how)
            self.assertEqual((said["halted"], said.get("error"), self.halted()), (False, "tenant_inactive", False), (only, how))
        self.assertIn(MAIL["id"], [m["id"] for m in poll.read_jsonl(os.path.join(self.state, "inbox.jsonl"))])
        self.refuse = None
        self.rooms = {"rooms": []}
        self.assertNotIn("error", self.tick())

    def test_refused_key_halfway_through_a_round_still_stops(self):
        for only, how in (("inbox", {}), ("room_list", {}), ("room_list", {"rooms_only": True})):
            self.refuse, self.only = UNKNOWN, only
            self.assertTrue(self.tick(**how)["halted"], (only, how))
            os.remove(asn.halt_path(self.state))

    def test_sending_while_paused_says_it_was_not_sent_and_must_be_sent_again(self):
        self.refuse = PAUSED
        for argv, words in ((("send", "--to-node", "n2", "--body", "內文", "--expects-reply", "false"), "這封沒有寄出，恢復後要再寄一次"),
                            (("room_post", "--room", "g1", "--as-agent", "小真", "--body", "內文"), "這則沒有貼出去，恢復後要再貼一次"),
                            (("inbox",), None)):
            code, out = self.main(asn, *argv)
            said = json.loads(out)["result"]
            self.assertEqual((code, said["notice"]), (1, asn.PAUSED_TEXT + (f"；{words}" if words else "")), argv)
        self.refuse = UNKNOWN
        self.assertNotIn("notice", json.loads(self.main(asn, "send", "--to-node", "n2", "--body", "內文", "--expects-reply", "false")[1])["result"])

    def test_attachment_refused_while_paused_says_the_letter_was_not_sent(self):
        photo = os.path.join(os.path.dirname(self.config), "photo.webp")
        with open(photo, "wb") as f:
            f.write(b"RIFF" + bytes(4) + b"WEBP")
        for refuse, paused in ((PAUSED, True), (UNKNOWN, False)):
            self.refuse = refuse
            code, out = self.main(asn, "send", "--to-node", "n2", "--body", "內文", "--expects-reply", "false", "--attach", photo)
            said = json.loads(out)["result"]["error"]
            self.assertEqual((code, asn.PAUSED_TEXT + asn.NOT_SENT["send"] in said), (1, paused), said)

    def test_send_without_a_node_id_says_paused_instead_of_blaming_the_key(self):
        self.refuse = PAUSED
        with self.assertRaisesRegex(RuntimeError, "停用中.*不用換金鑰"):
            asn.own_node_id(asn.Config())

    def test_resident_says_paused_and_comes_back_by_itself(self):
        self.refuse = PAUSED
        for _ in range(3):
            said = self.tick()
            self.assertEqual((said["halted"], said["status"], said["error"], said["notice"], said["new_count"]),
                             (False, 401, "tenant_inactive", asn.PAUSED_TEXT, 0))
        self.assertFalse(self.halted())
        self.refuse = None
        said = self.tick()
        self.assertEqual((said["halted"], said["new_count"]), (False, 1))

    def test_resident_still_stops_for_a_refused_key(self):
        self.refuse = UNKNOWN
        self.assertTrue(self.tick()["halted"])
        self.assertTrue(self.halted())

    def test_only_the_exact_answer_counts_as_paused(self):
        self.assertTrue(asn.account_paused({"status": 401, "result": PAUSED}))
        for status, result in ((403, PAUSED), (401, {"code": "tenant_inactive"}), (401, {"error": "tenant_inactive"}),
                               (401, "tenant_inactive"), (401, None), (401, UNKNOWN)):
            self.assertFalse(asn.account_paused({"status": status, "result": result}), (status, result))


if __name__ == "__main__":
    unittest.main()
