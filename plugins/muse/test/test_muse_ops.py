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
import ops

PARTNER = "p_" + "a" * 20


class RenameTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.env = {"ASN_AGENT_NAME": "夥伴甲", "ASN_STATE_DIR": folder.name}

    def rename(self, name, reply=(200, {"ok": True}), partner_id=PARTNER):
        config = asn.load_config(env=self.env)
        with mock.patch.object(asn, "api", return_value=reply) as api:
            got = ops.rename(config, name, partner_id)[0]
        self.calls = api.call_count
        return got

    def name(self, **env):
        return asn.load_config(env={**self.env, **env}).agent_name

    def test_new_name_survives_restart_and_a_second_rename(self):
        self.assertEqual("ok", self.rename("夥伴乙"))
        self.assertEqual("夥伴乙", self.name())
        self.assertEqual("ok", self.rename("Muse-2"))
        self.assertEqual("Muse-2", self.name())

    def test_changing_the_setting_by_hand_wins(self):
        self.rename("夥伴乙")
        self.assertEqual("夥伴丙", self.name(ASN_AGENT_NAME="夥伴丙"))

    def test_refused_name_goes_back_to_the_one_before(self):
        for reply in ((400, {"error": "bad_request"}), (200, {"refused": [PARTNER]}),
                      (200, {"dropped": ["夥伴乙"]})):
            self.assertEqual("failed", self.rename("夥伴乙", reply))
            self.assertEqual("夥伴甲", self.name())
        self.rename("夥伴乙")
        self.assertEqual("failed", self.rename("夥伴丁", (400, {})))
        self.assertEqual("夥伴乙", self.name())

    def test_old_name_stays_until_asn_accepts_it(self):
        seen = []

        def slow(*args, **kwargs):
            seen.append(self.name())
            raise asn.Unreachable("partner_sync")

        config = asn.load_config(env=self.env)
        with mock.patch.object(asn, "api", side_effect=slow), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual("unconfirmed", ops.rename(config, "夥伴乙", PARTNER)[0])
        self.assertEqual((["夥伴甲"], "夥伴甲"), (seen, self.name()))
        for reply, name in (((200, {"refused": [PARTNER]}), "夥伴甲"), ((200, {"ok": True}), "夥伴乙")):
            with mock.patch.object(asn, "api", side_effect=slow), contextlib.redirect_stderr(io.StringIO()):
                ops.rename(asn.load_config(env=self.env), "夥伴乙", PARTNER)
            with mock.patch.object(asn, "api", return_value=reply) as api, \
                    contextlib.redirect_stderr(io.StringIO()):
                ops.finish_rename(asn.load_config(env=self.env))
                ops.finish_rename(asn.load_config(env=self.env))
            self.assertEqual((1, name), (api.call_count, self.name()))

    def test_a_busy_or_locked_backend_is_not_a_refusal(self):
        for status in (401, 403, 404, 429, 500):
            with self.subTest(status=status), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual("unconfirmed", self.rename("夥伴乙", (status, {"error": "x"})))
                config = asn.load_config(env=self.env)
                with mock.patch.object(asn, "api", return_value=(status, {})):
                    self.assertFalse(ops.finish_rename(config))
                self.assertEqual("夥伴乙", asn.read_renamed(config)["pending"])
        with mock.patch.object(asn, "api", return_value=(200, {"ok": True})):
            self.assertTrue(ops.finish_rename(asn.load_config(env=self.env)))
        self.assertEqual("夥伴乙", self.name())

    def test_claiming_again_after_a_rename_asks_for_the_same_partner(self):
        keys = []

        def fake_api(action, method="GET", body=None, query="", config=None):
            keys.append((body or {}).get("claim_key"))
            return 200, {"ok": True}

        def claim():
            with mock.patch.dict(os.environ, {**self.env, "ASN_NODE_ID": "n1"}), \
                    mock.patch.object(asn, "api", side_effect=fake_api), \
                    contextlib.redirect_stdout(io.StringIO()):
                asn.main(["partner_claim"])

        claim()
        self.rename("夥伴乙")
        claim()
        self.assertEqual(1, len(set(keys)))

    def test_missing_name_or_partner_id_never_reaches_the_backend(self):
        for name in ("", None, 5):
            with self.subTest(name=name):
                self.assertEqual("failed", self.rename(name))
                self.assertEqual(0, self.calls)
        self.assertEqual("failed", self.rename("夥伴乙", partner_id=None))
        self.assertEqual("夥伴甲", self.name())

    def test_broken_file_keeps_the_configured_name(self):
        config = asn.load_config(env=self.env)
        for text in ("", "[]", '{"from": "夥伴甲"}', json.dumps(
                {"from": "夥伴甲", "to": 5, "former": [], "partner_id": PARTNER, "pending": None})):
            with open(asn.renamed_path(config), "w", encoding="utf-8") as f:
                f.write(text)
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual("夥伴甲", self.name())


class PendingTest(unittest.TestCase):
    def test_backend_without_this_feature_is_quiet(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = asn.load_config(env={"ASN_STATE_DIR": tmp})
            err = io.StringIO()
            with mock.patch.object(asn, "api", return_value=(404, {"error": "not_found"})), \
                    contextlib.redirect_stderr(err):
                self.assertFalse(ops.handle_pending(config))
            self.assertEqual("", err.getvalue())

    def test_lost_answer_is_sent_again_and_the_rest_still_runs(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = asn.load_config(env={"ASN_STATE_DIR": tmp})
            told, lost = [], [asn.Unreachable("x"), (502, {}), None] + [asn.Unreachable("x")] * 4

            def fake_api(action, method="GET", body=None, query="", config=None):
                if action == "partner_op_pending":
                    return 200, {"ops": [{"id": i, "op": "info"} for i in ("a", "b", "c")]}
                fault = lost.pop(0) if lost else None
                if isinstance(fault, Exception):
                    raise fault
                if fault is None:
                    told.append(body["id"])
                return fault or (200, {"ok": True})

            err = io.StringIO()
            with mock.patch.object(asn, "api", side_effect=fake_api), \
                    mock.patch.object(asn, "RESEND_SECS", (0, 0, 0)), contextlib.redirect_stderr(err):
                ops.handle_pending(config)
            self.assertEqual(["a", "c"], told)
            self.assertEqual("partner_op_result: Unreachable\n", err.getvalue())

    def test_order_for_someone_else_on_this_node_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = asn.load_config(env={"ASN_STATE_DIR": tmp, "ASN_AGENT_NAME": "夥伴甲"})
            ops.save_name(config, {"from": "夥伴甲", "to": None, "former": [], "partner_id": PARTNER, "pending": "夥伴乙"})
            for op in ("info", "rename"):
                got = ops.run_one(config, {"op": op, "name": "夥伴甲", "new_name": "夥伴丙", "partner_id": "p_" + "b" * 20})
                self.assertEqual(("failed", ops.NOT_HERE), (got["status"], got["detail"]))
            self.assertEqual("ok", ops.run_one(config, {"op": "info", "name": "別的舊名", "partner_id": PARTNER})["status"])

    def test_order_for_someone_else_is_refused_before_any_rename(self):
        other = "p_" + "b" * 20
        with tempfile.TemporaryDirectory() as tmp:
            env = {"ASN_STATE_DIR": tmp, "ASN_AGENT_NAME": "夥伴甲"}

            def sync(reply, name="夥伴甲"):
                with mock.patch.dict(os.environ, env), mock.patch.object(asn, "api", return_value=reply), \
                        contextlib.redirect_stdout(io.StringIO()):
                    asn.main(["partner_sync", "--name", name, "--partner-id", PARTNER])

            def took(partner_id):
                config = asn.load_config(env=env)
                return ops.run_one(config, {"op": "info", "partner_id": partner_id})["status"]

            sync((200, {"refused": [PARTNER]}))
            sync((200, {"ok": True}), name="別人")
            self.assertEqual("ok", took(other))
            sync((200, {"ok": True}))
            self.assertEqual(["ok", "failed"], [took(PARTNER), took(other)])

    def test_folder_is_sent_only_when_it_was_set(self):
        for env, folder in (({}, None), ({"ASN_CWD_LABEL": "work"}, "work")):
            self.assertEqual(folder, ops.info(asn.load_config(env=env)).get("cwd"))

    def test_says_it_takes_orders_only_while_it_really_keeps_asking(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = asn.load_config(env={"ASN_STATE_DIR": tmp})

            def caps(now):
                with mock.patch.object(asn.time, "time", return_value=now):
                    return "partner_ops" in asn.build_presence_body(config, "甲", "idle")["caps"]

            def pull(now, status=200):
                with mock.patch.object(asn.time, "time", return_value=now), \
                        mock.patch.object(asn, "api", return_value=(status, {"ops": []})), \
                        contextlib.redirect_stderr(io.StringIO()):
                    ops.handle_pending(config)

            self.assertFalse(caps(1000))
            pull(1000)
            pull(1004)
            self.assertFalse(caps(1005))
            for status in (404, 500):
                pull(1060, status)
                self.assertFalse(caps(1061))
            for at in (1060, 1180, *range(1190, 1400, 10)):
                pull(at)
                self.assertTrue(caps(at + 1), at)
            self.assertEqual([True, False], [caps(1390 + 130), caps(1390 + 131)])
            pull(3600)
            self.assertFalse(caps(3601))
            with open(asn.ops_pull_path(config), "w", encoding="utf-8") as f:
                f.write("{")
            with contextlib.redirect_stderr(io.StringIO()) as err:
                self.assertFalse(caps(3602))
            self.assertIn("ops-pull.json: ", err.getvalue())

    def test_info_says_quota_out_like_the_roster(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = asn.load_config(env={"ASN_STATE_DIR": tmp})
            asn.write_quota(config, "Usage: 100% of free weekly limit")
            self.assertEqual("quota", ops.info(config)["status"])


if __name__ == "__main__":
    unittest.main()
