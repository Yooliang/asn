import copy
import json
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VECTORS = os.path.join(ROOT, "..", "..", "shared", "test-vectors")
sys.path.insert(0, ROOT)
import ledger_rules as rules


def load(name):
    with open(os.path.join(VECTORS, name), encoding="utf-8") as f:
        return json.load(f)


LEDGER = load("inbox-ledger.json")
CURSOR = load("room-cursor.json")
FNS = {
    "hot_row": rules.ledger_hot_row, "scan": rules.ledger_scan,
    "intake": rules.ledger_intake, "fill": rules.ledger_fill,
    "letter_step": rules.ledger_letter_step, "letters": rules.ledger_letters,
    "letter_phase": rules.ledger_letter_phase, "advance": rules.ledger_advance,
    "window": rules.ledger_window, "cut": rules.ledger_cut,
    "old_days": rules.ledger_old_days,
}


class LedgerVectorTest(unittest.TestCase):
    maxDiff = None

    def test_limits_match(self):
        self.assertEqual(LEDGER["limits"], rules.LEDGER_LIMITS)

    def test_every_case_matches(self):
        self.assertGreaterEqual(len(LEDGER["cases"]), 60)
        self.assertEqual(set(FNS), {c["fn"] for c in LEDGER["cases"]})
        for case in LEDGER["cases"]:
            with self.subTest(fn=case["fn"], name=case["name"]):
                self.assertEqual(case["out"], FNS[case["fn"]](**case["in"]))

    def test_every_story_matches(self):
        self.assertTrue(LEDGER["stories"])
        for story in LEDGER["stories"]:
            with self.subTest(name=story["name"]):
                letter = None
                for step in story["steps"]:
                    got = rules.ledger_letter_step(letter, step["event"])
                    self.assertEqual(step["refused"], got.get("refused"))
                    letter = got["letter"]
                    phase = rules.ledger_letter_phase(letter, step["now"])
                    self.assertEqual(step["phase"], phase["phase"])
                self.assertEqual(story["final"], letter)


OUR_OWN_RESULTS = ("letter", "letters")
JUNK = (None, True, -1, 1.5, "", "x", [], {}, [1], [[1]], {"x": 1})


def places(value, path=()):
    if path:
        yield path
    if isinstance(value, dict):
        for key in value:
            yield from places(value[key], path + (key,))
    if isinstance(value, list):
        for index in range(min(len(value), 3)):
            yield from places(value[index], path + (index,))


def put(value, path, junk):
    out = copy.deepcopy(value)
    spot = out
    for key in path[:-1]:
        spot = spot[key]
    spot[path[-1]] = junk
    return out


def view(seq, **extra):
    return {"seq": seq, "at": "2026-12-20T00:00:00Z", "from": "p:x",
            "body": "", **extra}


def message(seq, at_ms=0, **per):
    return {"v": 1, "k": "msg", "seq": seq, "at_ms": at_ms,
            "msg": {"from": "p:x", "body": ""},
            "per": per or {"a": {"for_me": True}}}


def gap(seq, to):
    return {"v": 1, "k": "gap", "seq": seq, "to": to}


def seat_at(read_seq=0, acked_seq=0, acked_ahead=(), **extra):
    return {"read_seq": read_seq, "visible_from_seq": 0, "left_at_seq": None,
            "cursor": {"delivered_seq": acked_seq, "acked_seq": acked_seq,
                       "acked_ahead": [list(r) for r in acked_ahead]}, **extra}


REFUSED = {"error": "bad_request"}
BROKEN_ROWS = {
    "沒有種類": {**message(1), "k": "x"},
    "時間是文字": {**message(1), "at_ms": "0"},
    "訊息不是物件": {**message(1), "msg": []},
    "沒有寄件人": {**message(1), "msg": {"from": "", "body": ""}},
    "內文不是文字": {**message(1), "msg": {"from": "p:x", "body": 5}},
    "格子不是物件": {**message(1), "per": []},
    "某位成員的格子不是物件": {**message(1), "per": {"a": 1}},
    "佔位的尾巴比頭小": gap(3, 2),
    "佔位沒有尾巴": {"v": 1, "k": "gap", "seq": 1},
    "編號是文字": {**message(1), "seq": "1"},
}


class BrokenInputTest(unittest.TestCase):
    def test_nothing_raises_whatever_is_broken(self):
        for case in LEDGER["cases"]:
            if len(json.dumps(case["in"])) > 3000:
                continue
            for path in places(case["in"]):
                if path[0] in OUR_OWN_RESULTS and path != ("letters",):
                    continue
                for junk in JUNK:
                    given = put(case["in"], path, junk)
                    with self.subTest(fn=case["fn"], path=path, junk=junk):
                        self.assertIsInstance(FNS[case["fn"]](**given), dict)
        for case in CURSOR["cases"] + CURSOR["bad"]:
            given = {"cursor": case["cursor"], "room": case["room"],
                     "event": case.get("event") or case["steps"][0]["event"]}
            for path in places(given):
                for junk in JUNK:
                    broken = put(given, path, junk)
                    with self.subTest(name=case["name"], path=path, junk=junk):
                        self.assertIsInstance(
                            rules.room_cursor_step(**broken), dict)

    def test_every_broken_row_is_refused(self):
        seat = seat_at()
        for name, row in BROKEN_ROWS.items():
            with self.subTest(name=name):
                self.assertEqual([1], rules.ledger_scan([json.dumps(row)])["bad"])
                self.assertEqual(REFUSED, rules.ledger_intake(
                    0, 0, 0, [row], 1, False))
                self.assertEqual(REFUSED, rules.ledger_fill(
                    [row], "a", 0, [], 1, False))
                self.assertEqual(REFUSED, rules.ledger_fill(
                    [message(1)], "a", 0, [row], 1, False))
                self.assertEqual(REFUSED, rules.ledger_advance(
                    [row], {}, "a", seat, 1))
                self.assertEqual(REFUSED, rules.ledger_cut([row], {}, None, 0))
        overlapping = [gap(1, 3), message(3)]
        self.assertEqual(REFUSED, rules.ledger_cut(overlapping, {}, None, 0))

    def test_every_required_input_is_checked(self):
        letters = {"letters": {}, "member": "a", "last_seq": 1}
        good = {
            "hot_row": {"views": {"a": view(1)}},
            "intake": {"written_seq": 0, "since": 0, "seen_from": 0,
                       "rows": [message(1)], "last_seq": 1},
            "fill": {"rows": [message(1)], "member": "a", "since": 0,
                     "got": [message(1)], "last_seq": 1},
            "letters": {"events": [], "member": "a"},
            "letter_phase": {"now": 0},
            "advance": {"rows": [message(1)], "seat": seat_at(), **letters},
            "window": {"rows": [message(1)], "seat": seat_at(), "now": 0,
                       **letters},
            "cut": {"rows": [message(1)], "seats": {"a": seat_at()}, "now": 0},
            "old_days": {"days": ["2026-01-01"], "now": 0},
        }
        for fn, given in good.items():
            self.assertTrue(FNS[fn](**given)["ok"], fn)
            for key in given:
                for junk in (None, -1, 1.5, "", True):
                    with self.subTest(fn=fn, key=key, junk=junk):
                        self.assertIn("error", FNS[fn](**{**given, key: junk}))
        for fn, given in good.items():
            for path in places(given.get("seat") or {}):
                if path == ("left_at_seq",) or path == ("cursor", "delivered_seq"):
                    continue
                seat = put(given["seat"], path, "x")
                with self.subTest(fn=fn, path=path):
                    self.assertEqual(REFUSED, FNS[fn](**{**given, "seat": seat}))
        for ahead in ([[1]], [1], [["1", "2"]], [[1, -1]]):
            seat = seat_at()
            seat["cursor"]["acked_ahead"] = ahead
            with self.subTest(ahead=ahead):
                self.assertEqual(REFUSED, rules.ledger_advance(
                    [message(1)], {}, "a", seat, 1))
                self.assertEqual(REFUSED, rules.ledger_cut(
                    [message(1)], {"a": seat}, None, 0))

    def test_broken_views_and_events_are_refused(self):
        for views in ({"": view(1)}, {"a": view(1), "b": 5}, {"a": 5}):
            with self.subTest(views=views):
                self.assertEqual(REFUSED, rules.ledger_hot_row(views))
        claimed = {"v": 1, "e": "claimed", "seq": 1, "m": "a", "at": 0,
                   "by": "w", "until": 1}
        self.assertTrue(rules.ledger_letter_step(None, claimed)["ok"])
        for key in claimed:
            with self.subTest(key=key):
                self.assertEqual(REFUSED, rules.ledger_letter_step(
                    None, {**claimed, key: None}))
        self.assertEqual(REFUSED, rules.ledger_scan([5]))


class EdgeTest(unittest.TestCase):
    def test_empty_attachments_are_not_stored(self):
        row = rules.ledger_hot_row({"a": view(1, attachments=[])})["row"]
        self.assertNotIn("attachments", row["msg"])
        row = rules.ledger_hot_row({"a": view(1, attachments="x")})["row"]
        self.assertNotIn("attachments", row["msg"])

    def test_first_millisecond_is_a_real_time(self):
        got = rules.ledger_hot_row({"a": view(1, at="1970-01-01T00:00:00Z")})
        self.assertEqual(0, got["row"]["at_ms"])

    def test_cloud_may_stand_exactly_at_the_start(self):
        rows = [message(1)]
        self.assertTrue(rules.ledger_fill(rows, "a", 1, [], 1, False)["ok"])
        self.assertEqual({"error": "cloud_behind"},
                         rules.ledger_fill(rows, "a", 2, [], 1, False))
        self.assertEqual(REFUSED, rules.ledger_fill(
            rows, "a", 1, [message(1)], 1, False))

    def test_fill_keeps_what_it_did_not_ask_about(self):
        rows = [message(1, b={}), message(2, b={}), message(3, b={})]
        got = rules.ledger_fill(rows, "a", 1, [], 2, False)["rows"]
        self.assertEqual([False, True, False], ["a" in r["per"] for r in got])

    def test_fill_places_messages_at_both_ends_of_a_gap(self):
        rows = [{**gap(1, 3), "unseen": True}]
        got = rules.ledger_fill(rows, "a", 0, [message(1), message(3)], 3, False)
        self.assertEqual([message(1), gap(2, 2), message(3)], got["rows"])

    def test_final_failure_needs_the_holder_or_a_spent_letter(self):
        failed = {"v": 1, "e": "failed", "seq": 1, "m": "a", "at": 10,
                  "final": True}
        spent = {**rules.new_letter(), "tries": 4}
        self.assertEqual("not_holder", rules.ledger_letter_step(
            None, failed)["refused"])
        self.assertTrue(rules.ledger_letter_step(spent, failed)["ok"])
        self.assertEqual("not_holder", rules.ledger_letter_step(
            spent, {**failed, "final": False})["refused"])

    def test_context_messages_never_come_back_as_work(self):
        rows = [message(1, a={"for_me": False}), message(2)]
        got = rules.ledger_window(rows, {}, "a", seat_at(read_seq=2), 2, 0)
        self.assertEqual(([1], [2]), (got["context"], got["again"]))

    def test_settled_without_a_claim_moves_the_mark(self):
        done = {**rules.new_letter(), "end": "done"}
        rows = [message(1, a={"for_me": False})]
        got = rules.ledger_advance(rows, {"1": done}, "a", seat_at(), 1)
        self.assertEqual([[1, 1]], got["room"]["todo"])

    def test_mark_at_the_last_number_is_not_ahead(self):
        rows = [message(1), message(2)]
        seat = seat_at(acked_ahead=[(2, 2)])
        self.assertTrue(rules.ledger_advance(rows, {}, "a", seat, 2)["ok"])

    def test_more_work_than_one_batch_says_so(self):
        rows = [message(n) for n in range(1, 23)]
        got = rules.ledger_window(rows, {}, "a", seat_at(read_seq=22), 22, 0)
        self.assertEqual((20, True), (len(got["again"]), got["more"]))

    def test_hot_file_keeps_five_thousand(self):
        def cut(count):
            rows = [message(n) for n in range(1, count + 1)]
            return rules.ledger_cut(rows, {"a": seat_at()}, None, 0)["keep_from"]

        self.assertIsNone(cut(5000))
        self.assertEqual(3, cut(5002))

    def test_new_messages_do_not_count_as_lagging(self):
        rows = [message(1, at_ms=0)]
        week = 7 * rules.DAY_MS
        self.assertEqual([], rules.ledger_cut(
            rows, {"a": seat_at()}, None, week - 1)["lagging"])
        self.assertEqual(["a"], rules.ledger_cut(
            rows, {"a": seat_at()}, None, week)["lagging"])

    def test_pushed_again_is_not_written_twice(self):
        got = rules.ledger_intake(1, rows=[message(1)], last_seq=1, push=True)
        self.assertEqual([], got["rows"])

    def test_last_read_message_is_context_not_new(self):
        rows = [message(1, a={}), message(2, a={})]
        got = rules.ledger_window(rows, {}, "a", seat_at(read_seq=1), 2, 0)
        self.assertEqual(([1], [2]), (got["context"], got["fresh"]))

    def test_everything_handled_needs_no_pull(self):
        got = rules.ledger_advance(
            [message(1)], {}, "a", seat_at(read_seq=1, acked_seq=1), 1)
        self.assertEqual(1, got["cursor"]["acked_seq"])

    def test_unknown_rows_before_the_mark_do_not_block(self):
        rows = [message(1, b={}), message(2)]
        got = rules.ledger_advance(
            rows, {}, "a", seat_at(read_seq=1, acked_seq=1), 2)
        self.assertTrue(got["ok"])

    def test_pending_stops_at_the_limit_across_ranges(self):
        room = {"last_seq": 5, "todo": [[1, 2], [4, 5]], "other": []}
        cursor = {"delivered_seq": 0, "acked_seq": 0, "acked_ahead": []}
        self.assertEqual([1, 2], rules.room_cursor_pending(
            cursor, room, 2)["seqs"])


class CursorVectorTest(unittest.TestCase):
    maxDiff = None

    def test_limits_match(self):
        self.assertEqual(CURSOR["limits"], {
            "ack_max": rules.ROOM_ACK_MAX,
            "pending_max": rules.ROOM_PENDING_MAX})

    def test_every_step_matches(self):
        self.assertGreaterEqual(len(CURSOR["cases"]), 20)
        for case in CURSOR["cases"]:
            with self.subTest(name=case["name"]):
                cursor = case["cursor"]
                room = case["room"]
                for step in case["steps"]:
                    room = step.get("room", room)
                    before = json.dumps(cursor)
                    got = rules.room_cursor_step(cursor, room, step["event"])
                    self.assertEqual(step["expect"], got)
                    self.assertEqual(before, json.dumps(cursor))
                    cursor = got.get("cursor", cursor)
                    if step.get("pending"):
                        self.assertEqual(
                            {"ok": True, "seqs": step["pending"]},
                            rules.room_cursor_pending(cursor, room,
                                                      step.get("limit")))

    def test_broken_input_is_refused(self):
        self.assertGreaterEqual(len(CURSOR["bad"]), 10)
        for case in CURSOR["bad"]:
            with self.subTest(name=case["name"]):
                self.assertEqual({"error": "bad_request"}, rules.room_cursor_step(
                    case["cursor"], case["room"], case["event"]))
                if case["pending_bad"]:
                    self.assertEqual(
                        {"error": "bad_request"},
                        rules.room_cursor_pending(case["cursor"], case["room"]))


class PythonOnlyTest(unittest.TestCase):
    def hot(self, at):
        return rules.ledger_hot_row({"p:a": {
            "seq": 1, "at": at, "from": "p:x", "body": ""}})

    def test_time_is_ascii_and_whole_text(self):
        self.assertTrue(self.hot("2026-12-20T00:00:00Z")["ok"])
        for at in ("２０２６-12-20T00:00:00Z", "2026-12-20T00:00:00Z\n",
                   "0000-01-01T00:00:00Z", None, 5):
            with self.subTest(at=at):
                self.assertEqual({"error": "bad_request"}, self.hot(at))

    def test_true_is_not_a_number(self):
        row = {"v": True, "k": "gap", "seq": 1, "to": 1}
        got = rules.ledger_scan([json.dumps(row)])
        self.assertEqual(([], [1]), (got["rows"], got["bad"]))

    def test_unreadable_lines_are_named_not_raised(self):
        lines = ['{"v":NaN}', "[" * 100000, '{"seq":' + "9" * 5000 + "}", "{"]
        self.assertEqual([1, 2, 3, 4], rules.ledger_scan(lines)["bad"])

    def test_far_future_row_does_not_raise(self):
        row = {"v": 1, "k": "msg", "seq": 1, "at_ms": rules.MAX_SAFE,
               "msg": {"from": "p:x", "body": ""}, "per": {}}
        self.assertTrue(rules.ledger_cut([row], {}, None, 0)["ok"])
        self.assertEqual("9999-12-31", rules.day_of(rules.MAX_SAFE))

    def test_no_arguments_are_refused(self):
        for name, fn in FNS.items():
            with self.subTest(fn=name):
                self.assertIn("error", fn())


if __name__ == "__main__":
    unittest.main()
