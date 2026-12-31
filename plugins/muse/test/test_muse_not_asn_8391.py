import json
import os
import sys
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import asn

REPO = os.path.dirname(os.path.dirname(ROOT))
BLOCKED = {"send": ({"ok": True}, {"id": 5}, {"id": None}), "room_post": ({}, {"seq": -1}, {"seq": "7"}, {"seq": True}),
           "list": ({"blocked": True}, {"members": "x"}), "room_list": ({}, {"rooms": None}),
           "inbox": ({"blocked": True}, {"messages": {}}), "inbox_peek": ({}, {"messages": "x"}), "room_read": ({"blocked": True}, {"messages": None})}
REAL = {"send": {"id": "m-1"}, "room_post": {"seq": 7}, "list": {"members": []}, "room_list": {"rooms": []},
        "inbox": {"messages": []}, "inbox_peek": {"messages": []}, "room_read": {"messages": [], "last_seq": 0}}


class NotAsnReplyTest(unittest.TestCase):
    def ask(self, action, payload):
        response = mock.MagicMock()
        response.__enter__.return_value.status = 200
        response.__enter__.return_value.read.return_value = json.dumps(payload).encode()
        opener = mock.MagicMock()
        opener.open.return_value = response
        config = asn.load_config(env={})
        with mock.patch.object(asn.urllib.request, "build_opener", return_value=opener), \
                mock.patch.dict(os.environ, {"ASN_RELAY_KEY": "test-key-value"}), \
                mock.patch("sys.stderr"):
            return asn.api(action, config=config)

    def test_8391_table_is_the_shared_one(self):
        with open(os.path.join(REPO, "supabase", "functions", "_shared", "action_retry.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["must_have"], asn.MUST_HAVE)

    def test_8391_reply_missing_the_field_is_not_asn_and_not_empty(self):
        self.assertEqual(set(BLOCKED), set(asn.MUST_HAVE))
        for action, payloads in BLOCKED.items():
            for payload in payloads:
                with self.subTest(action=action, payload=payload):
                    with self.assertRaises(asn.Unreachable) as caught:
                        self.ask(action, payload)
                    self.assertIn("不是 ASN 的回應", str(caught.exception))

    def test_8391_real_replies_and_other_actions_unchanged(self):
        for action, payload in REAL.items():
            with self.subTest(action=action):
                self.assertEqual((200, payload), self.ask(action, payload))
        self.assertEqual((200, {"blocked": True}), self.ask("whoami", {"blocked": True}))


if __name__ == "__main__":
    unittest.main()
