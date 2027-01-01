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

OVER = "提醒：一則最多點名 8 位，小寶（家用機）、小美（筆電） 沒有點到。請再傳一則點他們。"
MISSED = "提醒：這則已貼出，但沒有點到 @阿華，群組裡沒有這個名字。"


class RoomOverLimitTest(unittest.TestCase):
    def post(self, answer):
        with tempfile.TemporaryDirectory() as folder:
            config = os.path.join(folder, "config.json")
            with open(config, "w", encoding="utf-8") as f:
                json.dump({"state_dir": folder, "node_id": "n1"}, f)
            response = mock.MagicMock(status=200)
            response.__enter__.return_value = response
            response.read.return_value = json.dumps(answer).encode("utf-8")
            out = io.StringIO()
            with mock.patch.dict(os.environ, {"ASN_RELAY_KEY": "k" * 8}), \
                    mock.patch("urllib.request.OpenerDirector.open", return_value=response), \
                    contextlib.redirect_stdout(out):
                code = asn.main(["--config", config, "room_post", "--room", "g1", "--body", "嗨"])
        self.assertEqual(0, code)
        return json.loads(out.getvalue())["result"]

    def test_8703_names_past_the_eighth_are_told_to_the_sender(self):
        over = ["小寶（家用機）", " 小美（筆電） "]
        self.assertEqual(OVER, self.post({"seq": 7, "over_limit": over})["note"])
        both = self.post({"seq": 7, "unmatched": ["阿華"], "over_limit": over})
        self.assertEqual(MISSED + OVER, both["note"])
        self.assertEqual((7, over), (both["seq"], both["over_limit"]))

    def test_8703_nothing_missed_or_an_older_backend_adds_no_note(self):
        for more in ({}, {"over_limit": [], "unmatched": []}, {"over_limit": "x", "unmatched": "x"},
                     {"over_limit": [None, " ", 3], "unmatched": [None]}):
            with self.subTest(more=more):
                self.assertNotIn("note", self.post({"seq": 7, **more}))


if __name__ == "__main__":
    unittest.main()
