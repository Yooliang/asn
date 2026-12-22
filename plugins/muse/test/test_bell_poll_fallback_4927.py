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


class FakeConfig:
    def __init__(self, state_dir):
        self.state_dir = state_dir

    def resolved_state_dir(self):
        return self.state_dir


class FallbackWiringTest(unittest.TestCase):
    def run_main(self, state_dir, doorbell_ok):
        config = FakeConfig(state_dir)
        skipped = {"new": [{"body": "x"}], "status": 200,
                   "error": None, "skipped": True}
        door = mock.Mock()
        if doorbell_ok:
            door.connect.side_effect = RuntimeError("no bell")
        patches = [
            mock.patch.object(bell_poll.asn, "load_config",
                              return_value=config),
            mock.patch.object(bell_poll, "run_poll", return_value=skipped),
        ]
        if doorbell_ok:
            patches += [
                mock.patch.object(bell_poll, "public_config",
                                  return_value=("relay.myasn.app", "anon")),
                mock.patch.object(bell_poll.asn, "api",
                                  return_value=(200, {"bell_topic": "t"})),
                mock.patch.object(bell_poll, "Doorbell", return_value=door),
            ]
        else:
            patches.append(mock.patch.object(
                bell_poll, "public_config",
                side_effect=RuntimeError("unavailable")))
        with contextlib.ExitStack() as stack:
            for patch in patches:
                stack.enter_context(patch)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = bell_poll.main(["--seconds", "5"])
        self.assertEqual(0, code)
        with open(os.path.join(state_dir, "bell_metrics.json"),
                  encoding="utf-8") as f:
            return json.load(f)

    def test_4927_unavailable_fallback_counts_skipped_in_metrics_file(self):
        with tempfile.TemporaryDirectory() as state_dir:
            metrics = self.run_main(state_dir, doorbell_ok=False)
        self.assertEqual(1, metrics["fallback_polls"])
        self.assertEqual(1, metrics["fallback_skipped"])

    def test_4927_loop_fallback_counts_skipped_in_metrics_file(self):
        with tempfile.TemporaryDirectory() as state_dir:
            metrics = self.run_main(state_dir, doorbell_ok=True)
        self.assertEqual(1, metrics["fallback_polls"])
        self.assertEqual(1, metrics["fallback_skipped"])


if __name__ == "__main__":
    unittest.main()
