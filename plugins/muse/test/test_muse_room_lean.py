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
import bell_poll
import poll

ROOM_BELL = {"event": "broadcast", "payload": {"event": "bell", "payload": {"kind": "room"}}}


def said(seq, for_me=False):
    return {"seq": seq, "for_me": for_me, "trust": "member", "from": "n2", "from_name": "asn真", "at": "2026-12-25T00:00:00Z", "body": f"第 {seq} 則"}


class RoomPollTest(unittest.TestCase):
    def run_poll(self, tmp, rooms, logs):
        reads = []

        def helper(config_path, *args):
            if args[0] == "room_list":
                return {"status": 200, "result": {"rooms": [
                    {"id": room, **row, "mine": [{"member": "n1~皮皮"}]} for room, row in rooms.items()]}}
            if args[0] == "room_read":
                room, since = args[args.index("--room") + 1], int(args[args.index("--since") + 1])
                reads.append(room)
                return {"status": 200, "result": {"messages": [m for m in logs.get(room, []) if m["seq"] > since]}}
            return {"status": 200, "result": {}}

        config = os.path.join(tmp, "config.json")
        with open(config, "w", encoding="utf-8") as f:
            json.dump({"state_dir": tmp, "agent_name": "皮皮"}, f)
        out = io.StringIO()
        with mock.patch.object(poll, "run_helper", side_effect=helper), mock.patch.object(poll.fcntl, "flock"), contextlib.redirect_stdout(out):
            self.assertEqual(0, poll.main(["--config", config, "--fast", "--rooms-only"]))
        return json.loads(out.getvalue()), reads

    def test_only_rooms_with_something_newer_are_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            logs = {"g1": [said(1)], "g2": [said(1)]}
            quiet = {"g1": {"last_seq": 1}, "g2": {"last_seq": 1}, "g3": {"last_seq": 0}}
            first, reads = self.run_poll(tmp, quiet, logs)
            self.assertEqual(["g1", "g2"], reads)
            self.assertTrue(first["rooms_moved"])
            again, reads = self.run_poll(tmp, quiet, logs)
            self.assertEqual([], reads)
            self.assertFalse(again["rooms_moved"])
            logs["g2"].append(said(2, for_me=True))
            fresh, reads = self.run_poll(tmp, {**quiet, "g2": {"last_seq": 2}}, logs)
            self.assertEqual(["g2"], reads)
            self.assertEqual(["第 2 則"], [m["body"] for m in fresh["new"]])

    def test_another_partner_in_the_room_does_not_take_a_renamed_partners_place(self):
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "renamed.json"), "w", encoding="utf-8") as f:
                json.dump({"from": "皮皮", "to": "新皮皮", "former": ["皮皮"], "partner_id": "p_1", "pending": None}, f)
            with open(os.path.join(tmp, "rooms.json"), "w", encoding="utf-8") as f:
                json.dump({"g1|n1~皮皮": 500}, f)
            asked = []

            def helper(config_path, *args):
                if args[0] == "room_list":
                    return {"status": 200, "result": {"rooms": [
                        {"id": "g1", "last_seq": 501, "mine": [{"member": "n1~另一位"}, {"member": "n1~新皮皮"}]}]}}
                if args[0] == "room_read":
                    asked.append((args[args.index("--as-agent") + 1], int(args[args.index("--since") + 1])))
                return {"status": 200, "result": {"messages": []}}

            config = os.path.join(tmp, "config.json")
            with open(config, "w", encoding="utf-8") as f:
                json.dump({"state_dir": tmp, "agent_name": "皮皮"}, f)
            with mock.patch.object(poll, "run_helper", side_effect=helper), mock.patch.object(poll.fcntl, "flock"), \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(0, poll.main(["--config", config, "--fast", "--rooms-only"]))
            self.assertEqual([("另一位", 301), ("新皮皮", 500)], asked)

    def test_room_without_last_seq_is_still_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            logs = {"g1": [said(1, for_me=True)]}
            for expected in (1, 0):
                result, reads = self.run_poll(tmp, {"g1": {}}, logs)
                self.assertEqual(["g1"], reads)
                self.assertEqual(expected, len(result["new"]))


class RoomBellRetryTest(unittest.TestCase):
    def rung(self, results):
        with tempfile.TemporaryDirectory() as tmp:
            config = mock.Mock()
            config.resolved_state_dir.return_value = tmp
            clock = [0.0]
            bells = [ROOM_BELL]

            def recv(timeout):
                clock[0] += timeout
                return bells.pop() if bells else None

            door = mock.Mock()
            door.recv_json.side_effect = recv
            quick = []

            def run(config_path, fast=False, rooms_only=False):
                if not fast:
                    return {"new": [], "status": 200, "error": None}
                quick.append(rooms_only)
                return results[min(len(quick), len(results)) - 1]

            def sleep(seconds):
                clock[0] += seconds

            with mock.patch.object(bell_poll.asn, "load_config", return_value=config), \
                    mock.patch.object(bell_poll.asn, "api", return_value=(200, {"bell_topic": "t"})), \
                    mock.patch.object(bell_poll, "public_config", return_value=("relay.myasn.app", "anon")), \
                    mock.patch.object(bell_poll, "Doorbell", return_value=door), \
                    mock.patch.object(bell_poll, "run_poll", side_effect=run), \
                    mock.patch.object(bell_poll.time, "monotonic", side_effect=lambda: clock[0]), \
                    mock.patch.object(bell_poll.time, "sleep", side_effect=sleep), \
                    contextlib.redirect_stdout(io.StringIO()):
                bell_poll.main(["--seconds", "20"])
            return len(quick)

    def test_message_not_for_me_is_looked_at_once(self):
        self.assertEqual(1, self.rung([{"new": [], "status": 200, "error": None, "rooms_moved": True}]))

    def test_bell_that_beat_the_message_is_retried(self):
        empty = {"new": [], "status": 200, "error": None, "rooms_moved": False}
        self.assertEqual(3, self.rung([empty]))
        self.assertEqual(2, self.rung([empty, {**empty, "rooms_moved": True}]))

    def test_run_poll_passes_rooms_moved_through(self):
        for printed, expected in (({"rooms_moved": True}, True), ({}, False)):
            done = mock.Mock(stdout=json.dumps({"status": 200, "new": [], **printed}))
            with mock.patch.object(bell_poll.subprocess, "run", return_value=done):
                self.assertIs(expected, bell_poll.run_poll(None, fast=True, rooms_only=True)["rooms_moved"])


if __name__ == "__main__":
    unittest.main()
