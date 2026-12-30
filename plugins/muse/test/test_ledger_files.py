import errno
import json
import os
import signal
import subprocess
import sys
import tempfile
import types
import unittest
from contextlib import redirect_stderr
from io import StringIO
from unittest import mock

try:
    import fcntl
except ImportError:
    fcntl = None

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
sys.path.insert(0, PLUGIN)
import ledger_files as files

VECTORS = os.path.join(HERE, "..", "..", "..", "shared", "test-vectors",
                       "ledger-files.json")
with open(VECTORS, encoding="utf-8") as f:
    CASES = json.load(f)["cases"]

OPS = {
    "sync": lambda l, room, cloud, now: files.ledger_sync(
        l, room, now, **cloud),
    "accept": files.ledger_accept, "report": files.ledger_report,
    "reported": files.ledger_reported, "mailbox": files.ledger_mailbox,
    "take": files.ledger_take, "mark": files.ledger_mark,
    "trim": files.ledger_trim, "purge": files.ledger_purge,
    "sweep": files.ledger_sweep, "boot": files.ledger_boot,
    "wipe": files.ledger_wipe, "seats": files.ledger_seats,
}

WORK = """
import os, signal, sys
sys.path.insert(0, sys.argv[1])
import ledger_files as B
home, kill_at, now = sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
step = [0]
def tick(point):
    step[0] += 1
    if step[0] == kill_at:
        os.kill(os.getpid(), signal.SIGKILL)
l = B.Ledger(home, step=tick)
assert l.open_writer()
def ok(got):
    assert "error" not in got, got
    return got
me = "p:a"
all_mail = [{"seq": i, "at": "2026-12-%02dT00:00:00Z" % i, "from": "n:W/x",
             "body": "b", "for_me": i % 3 != 0} for i in range(1, 13)]
zero = {"read_seq": 0, "delivered_seq": 0, "acked_seq": 0, "acked_ahead": []}
ok(B.ledger_boot(l))
got = ok(B.ledger_sync(l, "dm-1", now, kind="pair", cursors={me: zero},
                       members=[{"id": me, "visible_from_seq": 0}]))
while got["written_seq"] < 12:
    since = got["written_seq"]
    page = [m for m in all_mail if m["seq"] > since][:5]
    got = ok(B.ledger_accept(l, "dm-1", {
        "since": since, "seen_from": 0, "last_seq": 12,
        "full": page[-1]["seq"] < 12, "views": {me: page}}))
for letter in ok(B.ledger_mailbox(l, now))["letters"]:
    seq = letter["seq"]
    ok(B.ledger_take(l, "dm-1", me, seq, "w%d" % now, now))
    ok(B.ledger_mark(l, "dm-1", me, {"step": "done", "seqs": [seq]}, now))
    if seq % 4 == 0:
        ok(B.ledger_trim(l, "dm-1", now))
ok(B.ledger_trim(l, "dm-1", now))
ok(B.ledger_purge(l, now))
print(step[0])
"""

RACE = """
import sys
sys.path.insert(0, sys.argv[1])
import time
import ledger_files as B
step = B.rules.ledger_letter_step
def slow(*args):
    time.sleep(0.4)
    return step(*args)
B.rules.ledger_letter_step = slow
got = B.ledger_take(B.Ledger(sys.argv[2]), "dm-1", "p:a", 1, sys.argv[3], 5)
print("ok" if got.get("ok") else got["error"])
"""


def disk_of(root):
    found = {}
    for folder, _, names in os.walk(root):
        for name in names:
            path = os.path.join(folder, name)
            key = os.path.relpath(path, root).replace(os.sep, "/")
            with open(path, encoding="utf-8") as f:
                if name.endswith(".json"):
                    found[key] = json.load(f)
                elif name.endswith(".jsonl"):
                    found[key] = [json.loads(line) for line in f]
    return found


class LedgerFilesTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = self.temp.name

    def one_letter(self):
        ledger = files.Ledger(self.home)
        self.assertTrue(ledger.open_writer())
        self.addCleanup(ledger.close_writer)
        for name, args in [("sync", ["dm-1", {
                "kind": "pair", "members": [
                    {"id": "p:a", "visible_from_seq": 0}]}, 1]),
                ("accept", ["dm-1", {
                    "since": 0, "seen_from": 0, "last_seq": 1, "full": False,
                    "views": {"p:a": [{
                        "seq": 1, "at": "2026-12-20T00:00:00Z", "from": "x",
                        "body": "b", "for_me": True}]}}])]:
            self.assertTrue(OPS[name](ledger, *args).get("ok"))
        return ledger

    def test_same_answers_and_files_as_node(self):
        for index, case in enumerate(CASES):
            with self.subTest(case["name"]):
                ledger = files.Ledger(os.path.join(self.home, str(index)))
                os.mkdir(os.path.join(self.home, str(index)))
                self.assertTrue(ledger.open_writer())
                self.addCleanup(ledger.close_writer)
                for step in case["steps"]:
                    name, *args = step["op"]
                    self.assertEqual(OPS[name](ledger, *args), step["got"],
                                     step["op"])
                self.assertEqual(disk_of(ledger.root), case["disk"])
                ledger.close_writer()

    def test_only_one_writer(self):
        ledger = self.one_letter()
        other = files.Ledger(self.home)
        self.assertFalse(other.open_writer())
        self.assertEqual(files.ledger_sync(other, "dm-1", 1, members=[]),
                         {"error": "not_writer"})
        ledger.close_writer()
        self.assertTrue(other.open_writer())
        other.close_writer()

    def test_live_node_writer_blocks(self):
        os.mkdir(os.path.join(self.home, "ledger"))
        path = os.path.join(self.home, "ledger", "node.writer.pid")
        ledger = files.Ledger(self.home)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"pid": os.getpid(),
                       "start": files.started_at(os.getpid())}, f)
        self.assertFalse(ledger.open_writer())
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"pid": os.getpid(), "start": "1"}, f)
        self.assertTrue(ledger.open_writer())
        ledger.close_writer()

    def test_two_programs_claim_the_same_letter(self):
        self.one_letter()
        runs = [subprocess.Popen(
            [sys.executable, "-c", RACE, PLUGIN, self.home, f"by{i}"],
            stdout=subprocess.PIPE, text=True) for i in range(6)]
        said = [run.communicate()[0].strip() for run in runs]
        self.assertEqual(sorted(said), ["ok"] + ["taken"] * 5)

    def test_killed_at_every_write(self):
        def work(home, kill_at, now):
            return subprocess.run(
                [sys.executable, "-c", WORK, PLUGIN, home, str(kill_at),
                 str(now)], capture_output=True, text=True)

        now = 1797724800000
        steps = int(work(self.home, 0, now).stdout)
        self.assertGreater(steps, 30)
        for point in range(1, steps + 1):
            with self.subTest(point), tempfile.TemporaryDirectory() as home:
                self.assertEqual(work(home, point, now).returncode, -9)
                again = work(home, 0, now + 660000)
                self.assertEqual(again.returncode, 0, again.stderr)
                disk = disk_of(os.path.join(home, "ledger"))
                seqs = [row["seq"] for name, rows in sorted(disk.items())
                        if name.endswith(".jsonl") and ".ledger." not in name
                        for row in rows]
                self.assertEqual(seqs, list(range(1, 13)))
                state = disk["rooms/dm-1.state.json"]
                cursor = state["seats"]["p:a"]["cursor"]
                self.assertEqual((cursor["acked_seq"], cursor["acked_ahead"]),
                                 (12, []))

    def test_full_disk_leaves_files_as_they_were(self):
        ledger = self.one_letter()
        hot, state = (ledger.file("dm-1", k) for k in ("jsonl", "state.json"))
        before = files.read_text(hot), files.read_text(state)
        whole = os.write

        def full(fd, data):
            if len(data) < 20:
                return whole(fd, data)
            whole(fd, data[:20])
            raise OSError(errno.ENOSPC, "full")

        page = {"since": 1, "seen_from": 0, "last_seq": 2, "full": False,
                "views": {"p:a": [{"seq": 2, "at": "2026-12-20T00:00:01Z",
                                   "from": "x", "body": "b", "for_me": True}]}}
        with mock.patch.object(files.os, "write", side_effect=full):
            self.assertEqual(files.ledger_accept(ledger, "dm-1", page),
                             {"error": "io"})
            with self.assertRaises(OSError):
                files.replace_file(state, "x" * 40)
        self.assertEqual((files.read_text(hot), files.read_text(state)), before)
        self.assertEqual([n for n in os.listdir(os.path.dirname(hot))
                          if n.endswith(".tmp")], [])
        self.assertTrue(files.ledger_accept(ledger, "dm-1", page).get("ok"))
        self.assertEqual(len(files.read_text(hot).splitlines()), 2)

    def test_half_written_files_are_dropped_at_start(self):
        ledger = self.one_letter()
        left = ledger.file("dm-1", "jsonl") + ".123.tmp"
        with open(left, "w", encoding="utf-8") as f:
            f.write("half")
        self.assertTrue(files.ledger_boot(ledger).get("ok"))
        self.assertFalse(os.path.exists(left))

    def test_private_modes(self):
        self.one_letter()
        rooms = os.path.join(self.home, "ledger", "rooms")
        self.assertEqual(os.stat(rooms).st_mode & 0o777, 0o700)
        for name in os.listdir(rooms):
            self.assertEqual(
                os.stat(os.path.join(rooms, name)).st_mode & 0o777, 0o600)


def lock_byte(fd, kind, size):
    assert (kind, size, os.lseek(fd, 0, os.SEEK_CUR)) == (2, 1, 0)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as exc:
        raise OSError(errno.EACCES, "locked") from exc


AS_IS = 1 << 30


def windows_open(path, flags, *args, whole=os.open):
    if os.path.isdir(path):
        raise PermissionError(errno.EACCES, "folder")
    if not path.endswith(".lock"):
        assert flags & AS_IS, f"{path} 的換行會被改掉"
    return whole(path, flags & ~AS_IS, *args)


def windows_remove(path, whole=os.unlink):
    for fd in os.listdir("/proc/self/fd"):
        try:
            busy = os.path.samefile(f"/proc/self/fd/{fd}", path)
        except OSError:
            continue
        if busy:
            raise PermissionError(errno.EACCES, "in use")
    whole(path)


class FakeKernel:
    def __init__(self, handle, code=0):
        self.handle, self.code, self.closed = handle, code, []
        self.OpenProcess = mock.Mock(return_value=handle)
        self.GetExitCodeProcess = mock.Mock(side_effect=self.answer)
        self.CloseHandle = mock.Mock(side_effect=self.closed.append)

    def answer(self, handle, place):
        if self.code is None:
            return 0
        place._obj.value = self.code
        return 1


@unittest.skipIf(fcntl is None, "這幾支在 Linux 上假裝 Windows")
class LikeWindowsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = temp.name
        files.told.clear()
        for target, name, value in (
                (files, "WINDOWS", True), (files, "fcntl", None),
                (files, "AS_IS", AS_IS),
                (files, "msvcrt", types.SimpleNamespace(
                    LK_NBLCK=2, locking=lock_byte)),
                (files.os, "open", windows_open)):
            patch = mock.patch.object(target, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def test_same_answers_and_files_as_linux(self):
        signal.alarm(60)
        self.addCleanup(signal.alarm, 0)
        said = StringIO()
        with redirect_stderr(said):
            for index, case in enumerate(CASES):
                home = os.path.join(self.home, str(index))
                os.mkdir(home)
                ledger = files.Ledger(home)
                with self.subTest(case["name"]):
                    self.assertTrue(ledger.open_writer())
                    self.addCleanup(ledger.close_writer)
                    for step in case["steps"]:
                        name, *args = step["op"]
                        self.assertEqual(OPS[name](ledger, *args), step["got"])
                    self.assertEqual(disk_of(ledger.root), case["disk"])
                    ledger.close_writer()
        self.assertEqual(said.getvalue().count("略過這一步"), 1)

    def test_only_one_writer(self):
        one, two = files.Ledger(self.home), files.Ledger(self.home)
        self.assertTrue(one.open_writer())
        self.assertFalse(two.open_writer())
        one.close_writer()
        self.assertTrue(two.open_writer())
        two.close_writer()

    def test_waits_for_the_lock(self):
        path = os.path.join(self.home, "a.lock")
        held = files.lock_file(path)
        with mock.patch.object(files.time, "sleep",
                               side_effect=lambda s: os.close(held)) as slept:
            os.close(files.lock_file(path, shared=True))
        self.assertEqual(slept.call_count, 1)

    def test_other_errors_still_come_out(self):
        with mock.patch.object(files.os, "open",
                               side_effect=OSError(errno.EIO, "disk")):
            with self.assertRaises(OSError):
                files.sync_dir(self.home)
        with mock.patch.object(files, "WINDOWS", False):
            with self.assertRaises(PermissionError):
                files.sync_dir(self.home)

    def test_full_disk_drops_the_half_written_file(self):
        path = os.path.join(self.home, "a.json")
        with mock.patch.object(files.os, "write",
                               side_effect=OSError(errno.ENOSPC, "full")), \
                mock.patch.object(files.os, "unlink", windows_remove):
            with self.assertRaises(OSError) as got:
                files.replace_file(path, "x")
        self.assertEqual(got.exception.errno, errno.ENOSPC)
        self.assertEqual(os.listdir(self.home), [])

    def test_what_windows_says_about_a_program(self):
        for handle, said, code, runs in ((0, 5, 0, True), (0, 87, 0, False),
                                         (9, 0, 259, True), (9, 0, 1, False),
                                         (9, 0, None, True)):
            kernel = FakeKernel(handle, code)
            with self.subTest(said=said, code=code), \
                    mock.patch("ctypes.WinDLL", create=True,
                               return_value=kernel), \
                    mock.patch("ctypes.get_last_error", create=True,
                               return_value=said):
                self.assertEqual(files.runs_on_windows(4242), runs)
                self.assertEqual(kernel.closed, [handle] if handle else [])

    def test_looking_for_the_node_writer_sends_no_signal(self):
        os.mkdir(os.path.join(self.home, "ledger"))
        with open(os.path.join(self.home, "ledger", "node.writer.pid"), "w",
                  encoding="utf-8") as f:
            json.dump({"pid": 4242, "start": None}, f)
        for lives in (True, False):
            with mock.patch.object(files.os, "kill") as kill, \
                    mock.patch.object(files, "runs_on_windows",
                                      return_value=lives) as asked:
                ledger = files.Ledger(self.home)
                self.assertEqual(ledger.open_writer(), not lives)
                asked.assert_called_once_with(4242)
                kill.assert_not_called()
                ledger.close_writer()


@unittest.skipUnless(os.name == "nt", "只在真的 Windows 上跑")
class RealWindowsTest(unittest.TestCase):
    def test_this_program_runs_and_a_made_up_one_does_not(self):
        self.assertTrue(files.runs_on_windows(os.getpid()))
        self.assertFalse(files.runs_on_windows(4_000_000_000))


if __name__ == "__main__":
    unittest.main()
