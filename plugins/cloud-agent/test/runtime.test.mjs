import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startFakeRelay, FAKE_KEY, U } from '../../../supabase/test/_skill_fake_relay.mjs'
import { blocks, cleanEnv, doc, install, pollSource, runNode, runPython, sleep, tmp } from './_helpers.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

test('參考實作：每個 js 區塊語法正確，必要的檔都在', () => {
  const b = blocks()
  for (const n of ['lib.mjs', 'claim.mjs', 'recv.mjs', 'send.mjs', 'inbox.mjs', 'room.mjs', 'watch.mjs', 'attach.mjs', 'check.mjs']) assert.ok(b[n], `文件裡找不到 ${n}`)
  const d = tmp()
  try {
    install(d)
    for (const n of Object.keys(b)) {
      const r = spawnSync(process.execPath, ['--check', path.join(d, n)], { encoding: 'utf8' })
      assert.equal(r.status, 0, `${n}: ${r.stderr}`)
    }
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('參考實作 send.mjs：用 ASN_ 或舊名 IRORI_ 的金鑰都能寄；金鑰不出現在輸出', async () => {
  const st = await startFakeRelay({ node: 'cloudx' })
  const d = tmp()
  try {
    install(d)
    for (const [prefix, to] of [['ASN_', 'W'], ['IRORI_', 'H']]) {
      const env = cleanEnv({ [prefix + 'CLOUD_HOME']: d, [prefix + 'RELAY_URL']: st.url, [prefix + 'RELAY_ID']: 'cloudx', [prefix + 'RELAY_KEY']: FAKE_KEY })
      const r = await runNode([path.join(d, 'send.mjs'), '--to', to, '--body', '你好', '--no-reply'], env)
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /^sent id=/)
      assert.ok(!(r.stdout + r.stderr).includes(FAKE_KEY))
    }
    assert.deepEqual(st.sent.map(s => [s.to_node, s.body, s.expects_reply]), [['W', '你好', false], ['H', '你好', false]])
    assert.ok(st.reqs.filter(q => q.action === 'send').every(q => q.key === FAKE_KEY))
    const before = st.reqs.length
    const none = await runNode([path.join(d, 'send.mjs'), '--to', 'W', '--body', 'x', '--no-reply'], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx' }))
    assert.equal(none.status, 2)
    assert.equal(st.reqs.length, before)
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('參考實作 recv.mjs：信先寫進 inbox.jsonl 才 ack；金鑰被撤銷（401）時停下來並留記號', async () => {
  const st = await startFakeRelay({ node: 'cloudx' })
  st.mails.push({ id: U(7), from_node: 'W', from_agent: 'W-政策', to_node: 'cloudx', to_agent: null, body: '測試信', reply_to: null, created_at: new Date().toISOString(), expects_reply: false, trust: 'member' })
  const d = tmp(), d2 = tmp()
  let child = null
  try {
    install(d); install(d2)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_RELAY_ANON_KEY: 'fake-anon', ASN_RECV_POLL_MS: '300' })
    child = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env, stdio: 'ignore', windowsHide: true })
    const inbox = path.join(d, 'inbox.jsonl')
    for (let i = 0; i < 60 && !(fs.existsSync(inbox) && st.acks.length); i++) await sleep(100)
    const rows = fs.readFileSync(inbox, 'utf8').trim().split('\n').map(JSON.parse)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, U(7))
    assert.equal(rows[0].body, '測試信')
    assert.deepEqual(st.acks[0], [U(7)], '寫進檔案之後才 ack')
    assert.ok(!fs.readFileSync(inbox, 'utf8').includes(FAKE_KEY))
    for (let i = 0; i < 60 && !st.presences.length; i++) await sleep(100)
    assert.equal(st.presences[0]?.kind, 'cloud-agent-node')
    assert.match(st.presences[0]?.version ?? '', /^\d+\.\d+\.\d+$/)
    assert.equal(st.presences[0]?.status, 'online')
    assert.deepEqual(st.presences[0]?.caps, { cloud_presence: 1 })
    assert.equal(st.presences[0]?.update_state, undefined, '不知道最新版就不編造 update_state')
    child.kill()

    const bad = cleanEnv({ ASN_CLOUD_HOME: d2, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: 'revoked-key-value' })
    const code = await new Promise(res => {
      const c = spawn(process.execPath, [path.join(d2, 'recv.mjs')], { env: bad, stdio: 'ignore', windowsHide: true })
      const t = setTimeout(() => { c.kill(); res('逾時') }, 8000)
      c.on('exit', x => { clearTimeout(t); res(x) })
    })
    assert.equal(code, 5)
    assert.ok(fs.existsSync(path.join(d2, 'recv.halt')))
  } finally { try { child?.kill() } catch {} ; await st.close(); fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(d2, { recursive: true, force: true }) }
})

test('參考實作 poll.py：原樣的範本加一個 local_key.py 就收得到信；接點出錯時停下，訊息不含金鑰；沒有接點照原來的提示', async () => {
  const st = await startFakeRelay({ node: 'cloudx' })
  const d = tmp()
  try {
    fs.writeFileSync(path.join(d, 'poll.py'), pollSource() + '\n')
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_CLOUD_NAMES: 'Agent' })
    const run = () => runPython([path.join(d, 'poll.py')], env)
    const none = await run()
    assert.notEqual(none.status, 0)
    assert.match(none.stderr, /wire relay_key\(\)/)
    fs.writeFileSync(path.join(d, 'local_key.py'), `def relay_key():\n    raise ValueError('${FAKE_KEY}')\n`)
    const bad = await run()
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /local_key\.py failed: ValueError/)
    assert.ok(!(bad.stdout + bad.stderr).includes(FAKE_KEY), '接點丟的錯誤原文可能帶金鑰，不能印出來')
    assert.equal(st.reqs.length, 0, '沒有金鑰就不打後台')
    fs.writeFileSync(path.join(d, 'local_key.py'), `def relay_key():\n    return '${FAKE_KEY}'\n`)
    st.mail(21, { to_agent: 'Agent' })
    const good = await run()
    assert.equal(good.status, 0, good.stderr)
    assert.equal(JSON.parse(good.stdout).new_count, 1)
    assert.deepEqual(st.acks, [[U(21)]])
    assert.ok(st.reqs.every(q => q.key === FAKE_KEY))
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('參考實作 poll.py：登記被拒不擋收信；群組成員只有節點本身時不帶 as_agent、是節點~名字時才帶', async () => {
  const src = pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, `return '${FAKE_KEY}'`)
  assert.notEqual(src, pollSource(), '範本的 relay_key() 接點不見了，測試沒真的跑到範本')
  const st = await startFakeRelay({ node: 'cloudx' })
  const d = tmp()
  try {
    fs.writeFileSync(path.join(d, 'poll.py'), src + '\n')
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_CLOUD_NAMES: 'Agent', ASN_CLOUD_ENGINE: 'muse' })
    st.mail(11, { to_agent: 'Agent' })
    st.room('r-node', ['cloudx'])
    st.roomMsg('r-node', { for_me: true, body: '節點身分的群組訊息' })
    fs.writeFileSync(path.join(d, 'rooms.json'), JSON.stringify({ 'r-node|cloudx': 0 }))
    st.partnerSyncOut = { dropped: [{ name: 'Agent' }] }
    const r1 = await runPython([path.join(d, 'poll.py')], env)
    assert.equal(r1.status, 0, r1.stderr)
    const s1 = JSON.parse(r1.stdout)
    assert.equal(s1.registered, false, '登記被後台丟掉要記在摘要裡')
    assert.equal(s1.new_count, 2, '登記失敗不能擋收信與群組訊息')
    assert.ok(!fs.existsSync(path.join(d, 'partner.json')), '登記沒成功不寫 partner.json，下一輪再試')
    assert.deepEqual(st.acks, [[U(11)]])
    const rows1 = fs.readFileSync(path.join(d, 'inbox.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.equal(rows1.find(x => x.room === 'r-node')?.to_agent, null)
    assert.equal(st.reqs.find(q => q.action === 'room_read')?.query.as_agent, undefined, '成員只有節點本身時不帶 as_agent')

    st.partnerSyncOut = null
    st.room('r-agent', ['cloudx~Agent'])
    st.roomMsg('r-agent', { for_me: true, body: '視窗身分的群組訊息' })
    const cursors = JSON.parse(fs.readFileSync(path.join(d, 'rooms.json'), 'utf8'))
    cursors['r-agent|cloudx~Agent'] = 0
    fs.writeFileSync(path.join(d, 'rooms.json'), JSON.stringify(cursors))
    const r2 = await runPython([path.join(d, 'poll.py')], env)
    assert.equal(r2.status, 0, r2.stderr)
    const s2 = JSON.parse(r2.stdout)
    assert.equal(s2.registered, true)
    assert.equal(s2.new_count, 1)
    assert.ok(fs.existsSync(path.join(d, 'partner.json')))
    const rows2 = fs.readFileSync(path.join(d, 'inbox.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.equal(rows2.find(x => x.room === 'r-agent')?.to_agent, 'Agent')
    const reads = st.reqs.filter(q => q.action === 'room_read')
    assert.equal(reads.at(-1)?.query.as_agent, 'Agent', '成員是節點~名字時帶 as_agent')
    assert.ok(st.presences.length >= 2, 'poll 每輪都要送 asn_presence')
    assert.equal(st.presences[0]?.kind, 'cloud-agent-python')
    assert.match(st.presences[0]?.version ?? '', /^\d+\.\d+\.\d+$/)
    assert.equal(st.presences[0]?.window_name, 'Agent')
    st.presenceStatus = 404
    const r3 = await runPython([path.join(d, 'poll.py')], env)
    assert.equal(r3.status, 0, 'asn_presence 被舊後台拒絕不能擋收信：' + r3.stderr)
    assert.ok(!(r1.stdout + r2.stdout + r1.stderr + r2.stderr).includes(FAKE_KEY))
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('參考實作 poll.py：#3493 七點（dropped、plan、parse_reset 跨年、flock、api 例外、權限、壞行）', async () => {
  const src = pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, `return '${FAKE_KEY}'`)
  assert.notEqual(src, pollSource(), '範本的 relay_key() 接點不見了，測試沒真的跑到範本')
  const d = tmp()
  const home = path.join(d, 'home')
  try {
    fs.mkdirSync(home, { mode: 0o755 })
    fs.chmodSync(home, 0o755)
    fs.writeFileSync(path.join(home, 'inbox.jsonl'), Buffer.concat([Buffer.from('{"id":"a"}\nnot json\n123\n{"id":["x"]}\n{"id":{"x":1}}\n\n'), Buffer.from([0xff, 0xfe, 0x0a]), Buffer.from('{"id":"b"}\n')]), { mode: 0o644 })
    fs.chmodSync(path.join(home, 'inbox.jsonl'), 0o644)
    fs.writeFileSync(path.join(d, 'poll.py'), src + '\n')
    fs.writeFileSync(path.join(d, 'driver.py'), String.raw`
import contextlib
import errno
import http.client
import io
import http.server
import json
import os
import stat
import sys
import threading
from datetime import datetime, timezone

import poll

assert poll.seen_ids() == {"a", "b"}, poll.seen_ids()
poll.append_durable(poll.INBOX, {"id": "c"})
with open(poll.INBOX, "ab") as f:
    f.write(b'{"id":"half"')
poll.append_durable(poll.INBOX, {"id": "tail"})
assert "tail" in poll.seen_ids(), "檔尾半行沒補換行，新信會黏在同一行看不到"
if sys.platform != "win32":
    assert stat.S_IMODE(os.stat(poll.HOME).st_mode) == 0o700, oct(os.stat(poll.HOME).st_mode)
    assert stat.S_IMODE(os.stat(poll.INBOX).st_mode) == 0o600, oct(os.stat(poll.INBOX).st_mode)
    state_path = os.path.join(poll.HOME, "state.json")
    with open(f"{state_path}.{os.getpid()}.tmp", "w", encoding="utf-8") as f:
        f.write("old")
    os.chmod(f"{state_path}.{os.getpid()}.tmp", 0o644)
    poll.write_json(state_path, {"ok": True})
    assert stat.S_IMODE(os.stat(state_path).st_mode) == 0o600, oct(os.stat(state_path).st_mode)

saved_fchmod = getattr(os, "fchmod", None)
if saved_fchmod is not None:
    del os.fchmod
try:
    poll.append_durable(os.path.join(poll.HOME, "no-fchmod.jsonl"), {"id": "d"})
    poll.write_json(os.path.join(poll.HOME, "no-fchmod.json"), {"ok": True})
finally:
    if saved_fchmod is not None:
        os.fchmod = saved_fchmod

dec = datetime(2026, 12, 30, tzinfo=timezone.utc)
assert poll.parse_reset("resets Jan 2 at 4:33 AM CST", now=dec).startswith("2027-01-02T04:33"), poll.parse_reset("resets Jan 2 at 4:33 AM CST", now=dec)
assert poll.parse_reset("resets Jan 2 at 4:33 AM CST", year=2026, now=dec).startswith("2027-01-02")
assert poll.parse_reset("resets Dec 18 at 4:33 AM CST", now=datetime(2026, 12, 11, tzinfo=timezone.utc)).startswith("2026-12-18T04:33")
assert poll.parse_reset("12/18 凌晨 4:33 CST", now=dec) is None
assert poll.parse_reset("resets Foo 2 at 4:33 AM CST", now=dec) is None
assert poll.parse_reset("resets Jan 2 at 0:33 AM CST", now=dec) is None
assert poll.parse_reset("resets Jan 2 at 13:33 PM CST", now=dec) is None
assert poll.parse_reset("resets Jan 2 at 25:33 AM CST", now=dec) is None
assert poll.parse_reset(None, now=dec) is None
assert poll.parse_reset(123, now=dec) is None
assert poll.parse_reset("resets Jan 32 at 4:33 AM CST", now=dec) is None
assert poll.parse_reset("resets Jan 2 at 4:99 AM CST", now=dec) is None
assert poll.parse_reset("resets Feb 29 at 4:33 AM CST", now=dec) is None
assert poll.parse_reset("resets Dec 18 at 4:33 AM UTC", now=dec).endswith("+00:00")
assert poll.parse_reset("resets Dec 18 at 4:33 AM CST", now=dec).endswith("+08:00")
for zone in ("PST", "EST", "GMT", "UTC+8", "JST"):
    assert poll.parse_reset(f"resets Dec 18 at 4:33 AM {zone}", now=dec) is None, zone

sent = []
poll.api = lambda action, method="GET", body=None, query="": (sent.append(body), (200, {"ok": True, "count": 0, "dropped": ["agent/x@example.com"], "dropped_reasons": ["bad_vendor"]}))[1]
status, out = poll.acct_report("x@example.com", 40, "2027-01-02T04:33:00+08:00")
assert status == 200 and out["dropped"]
assert "plan" not in sent[-1]["accounts"][0], sent[-1]
assert not os.path.exists(poll.ACCT_STATE), "被 dropped 不能記成已送"
poll.api = lambda action, method="GET", body=None, query="": (sent.append(body), (200, {"ok": True, "count": 1}))[1]
poll.acct_report("x@example.com", 40, "2027-01-02T04:33:00+08:00", plan="pro")
assert sent[-1]["accounts"][0]["plan"] == "pro"
assert os.path.exists(poll.ACCT_STATE)

class TextHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if "action=html_err" in self.path:
            self.send_response(502)
            self.end_headers()
            self.wfile.write(b"<html>bad gateway</html>")
        elif "action=array_err" in self.path:
            self.send_response(500)
            self.end_headers()
            self.wfile.write(b'["x"]')
        elif "action=array" in self.path:
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'["x"]')
        else:
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"not json")
    def log_message(self, *args):
        pass

srv = http.server.HTTPServer(("127.0.0.1", 0), TextHandler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
import importlib
importlib.reload(poll)
poll.BASE = "http://127.0.0.1:%d/relay" % srv.server_address[1]
status, out = poll.api("whoami")
assert status == 0 and out.get("error"), (status, out)
status, out = poll.api("array")
assert status == 0 and isinstance(out, dict) and out.get("error"), (status, out)
status, out = poll.api("array_err")
assert status == 500 and isinstance(out, dict) and out.get("error"), (status, out)
status, out = poll.api("html_err")
assert status == 502 and out.get("error") == "non_json_response", (status, out)
srv.shutdown()
poll.urllib.request.urlopen = lambda req, timeout=0: (_ for _ in ()).throw(TimeoutError("slow"))
status, out = poll.api("whoami")
assert status == 0 and out.get("error") == "TimeoutError", (status, out)
poll.urllib.request.urlopen = lambda req, timeout=0: (_ for _ in ()).throw(http.client.IncompleteRead(b"partial"))
status, out = poll.api("whoami")
assert status == 0 and out.get("error") == "IncompleteRead", (status, out)
poll.urllib.request.urlopen = lambda req, timeout=0: (_ for _ in ()).throw(http.client.BadStatusLine("not http"))
status, out = poll.api("whoami")
assert status == 0 and out.get("error") == "BadStatusLine", (status, out)

class BrokenBody:
    def read(self, *args):
        raise http.client.IncompleteRead(b"partial")
    def close(self):
        pass

def broken_http_error(req, timeout=0):
    raise poll.urllib.error.HTTPError(req.full_url, 502, "Bad Gateway", None, BrokenBody())

poll.urllib.request.urlopen = broken_http_error
status, out = poll.api("whoami")
assert status == 502 and out.get("error") == "IncompleteRead", (status, out)

if poll.fcntl:
    fd1 = poll.acquire_lock()
    assert fd1 is not None
    with open(poll.LOCK, "w", encoding="utf-8") as f:
        f.write("holder")
    os.utime(poll.LOCK, (0, 0))
    assert poll.acquire_lock() is None, "鎖還有人拿著時，鎖檔再舊也不能搶"
    with open(poll.LOCK, encoding="utf-8") as f:
        assert f.read() == "holder", "沒搶到鎖不能改掉持鎖者的 pid"
    os.close(fd1)
    fd2 = poll.acquire_lock()
    assert fd2 is not None, "程序放掉鎖後下一輪要拿得到"
    os.close(fd2)

with open(poll.PARTNER, "w", encoding="utf-8") as f:
    f.write("{}")

def run_poll():
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = poll.poll()
    return rc, json.loads(buf.getvalue())

poll.api = lambda action, method="GET", body=None, query="": (0, {"error": "URLError"})
rc, out = run_poll()
assert rc == 4 and out == {"status": 0, "error": "URLError"}, (rc, out)
poll.api = lambda action, method="GET", body=None, query="": (200, {"node": "other"})
rc, out = run_poll()
assert rc == 4 and out["error"] == "whoami mismatch" and out["node"] == "other", (rc, out)

def inbox_down(action, method="GET", body=None, query=""):
    if action == "whoami":
        return 200, {"node": poll.NODE}
    if action == "inbox":
        return 502, {"error": "non_json_response"}
    return 200, {}

poll.api = inbox_down
rc, out = run_poll()
assert rc == 4 and out["status"] == 502 and out["error"] == "non_json_response", (rc, out)

if poll.fcntl:
    real_flock = poll.fcntl.flock
    def no_locks(fd, op):
        raise OSError(errno.ENOLCK, "no locks available")
    poll.fcntl.flock = no_locks
    try:
        try:
            poll.acquire_lock()
            raise AssertionError("鎖的其他錯誤不能當成有人在跑")
        except OSError as e:
            assert e.errno == errno.ENOLCK, e
        rc, out = run_poll()
        assert rc != 0 and "lock failed" in out["error"] and "skipped" not in out, (rc, out)
    finally:
        poll.fcntl.flock = real_flock
    held = poll.acquire_lock()
    assert held is not None
    try:
        rc, out = run_poll()
        assert rc == 0 and out == {"skipped": "another poll is running"}, (rc, out)
    finally:
        os.close(held)

print("driver ok")
`)
    const env = cleanEnv({ ASN_CLOUD_HOME: home, ASN_RELAY_URL: 'http://127.0.0.1:9/relay', ASN_RELAY_ID: 'cloudx', ASN_CLOUD_ENGINE: 'muse' })
    const r = await runPython([path.join(d, 'driver.py')], env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /driver ok/)
    assert.match(r.stderr, /skipped 5 bad line/)
    assert.ok(!(r.stdout + r.stderr).includes(FAKE_KEY))
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('文件：門鈴 anon 沒設環境變數時現讀官網公開設定，無常駐環境有界聽鈴（#3379）', async () => {
  assert.match(doc, /publicAnonKey\(\)/)
  assert.match(doc, /link\/config\.mjs.*ANON_KEY/s)
  assert.match(doc, /有界聽鈴＋保底輪詢/)
  assert.match(doc, /CONNECT <後端主機>:443/)
  assert.doesNotMatch(doc, /沒有 `ASN_RELAY_ANON_KEY` 就\*\*不連門鈴/)
  assert.match(doc, /no anon key: doorbell off, polling only; retry in \$\{backoff\}ms`\); setTimeout\(\(\) => void connectBell\(topic\), backoff\)/, '無鑰要退避重試，不能直接 return')
  assert.match(doc, /forgetAnonKey\(\); setTimeout\(\(\) => void connectBell/, '斷線重連要清快取重讀官網')
  const d = tmp()
  try {
    install(d)
    const config = fs.readFileSync(path.join(here, '../../../shared/backend-config.mjs'), 'utf8')
    assert.match(config, /export const ANON_KEY = "[^"]+"/, '官網 config 格式要對得上解析正則')
    fs.writeFileSync(path.join(d, 'probe.mjs'), `
      let calls = 0
      globalThis.fetch = async url => {
        if (url !== 'https://relay.myasn.app/link/config.mjs') throw new Error('wrong url')
        calls++
        if (calls === 1) throw new Error('temporary failure')
        return { ok: true, text: async () => 'export const ANON_KEY = "public-test-value"' }
      }
      const { publicAnonKey, forgetAnonKey } = await import('./lib.mjs')
      console.log(JSON.stringify([await publicAnonKey(), await publicAnonKey(), calls]))
      forgetAnonKey()
      console.log(JSON.stringify([await publicAnonKey(), calls]))
    `)
    const r = await runNode([path.join(d, 'probe.mjs')], cleanEnv({ ASN_CLOUD_HOME: d }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(r.stdout.trim().split('\n').map(JSON.parse), [['', 'public-test-value', 2], ['public-test-value', 3]], '失敗不快取、下次重讀；forgetAnonKey 後重讀')
    fs.writeFileSync(path.join(d, 'probe-env.mjs'), `
      globalThis.fetch = async () => { throw new Error('site down') }
      const { publicAnonKey } = await import('./lib.mjs')
      console.log(await publicAnonKey())
    `)
    const r2 = await runNode([path.join(d, 'probe-env.mjs')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_ANON_KEY: 'env-test-value' }))
    assert.equal(r2.status, 0, r2.stderr)
    assert.equal(r2.stdout.trim(), 'env-test-value', '官網讀不到才用環境變數備援')
    fs.writeFileSync(path.join(d, 'probe-stale.mjs'), `
      globalThis.fetch = async () => ({ ok: true, text: async () => 'export const ANON_KEY = "site-test-value"' })
      const { publicAnonKey } = await import('./lib.mjs')
      console.log(await publicAnonKey())
    `)
    const r3 = await runNode([path.join(d, 'probe-stale.mjs')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_ANON_KEY: 'stale-env-value' }))
    assert.equal(r3.status, 0, r3.stderr)
    assert.equal(r3.stdout.trim(), 'site-test-value', '官網新鑰優先，舊 relay.env 值不蓋')
    assert.match(doc, /bellLines\.at\(-1\)/, 'check.mjs 要看最後一行門鈴紀錄，舊 no anon key 不能遮住現況')
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('#5117 附件網址：主機照後端網址分流（relay 只認 relay、Supabase 互認、自訂只認同主機），通訊協定也要一樣', async () => {
  const { officialHosts, onRelayHost } = await import('../node/lib.mjs')
  const RELAY = 'relay.myasn.app', LEGACY = 'etccgmkrosbzpltudlgt.supabase.co'
  assert.deepEqual(officialHosts(RELAY), [RELAY])
  assert.deepEqual(officialHosts(LEGACY), [RELAY, LEGACY])
  assert.deepEqual(officialHosts('relay.example.test'), ['relay.example.test'])
  const official = `https://${RELAY}`
  assert.equal(onRelayHost(`https://${RELAY}/storage/v1/x?token=1`, official), true)
  assert.equal(onRelayHost(`https://${LEGACY}/storage/v1/x`, official), false)
  assert.equal(onRelayHost(`http://${RELAY}/storage/v1/x`, official), false, '正式環境只收 https')
  assert.equal(onRelayHost(`https://${RELAY}:8443/x`, official), false)
  for (const bad of [undefined, null, '', 'not a url']) assert.equal(onRelayHost(bad, official), false)
})

test('參考實作 recv.mjs：門鈴照種類分流，群組鈴只拉群組、名單等無關鈴不拉、沒帶種類照舊全拉、全拉失敗後群組鈴不吞掉 inbox 重試（#4927）', async () => {
  const st = await startFakeRelay({ node: 'cloudx' })
  const d = tmp()
  let child = null
  try {
    install(d)
    st.room('r-bell', ['cloudx'])
    fs.writeFileSync(path.join(d, 'rooms.json'), JSON.stringify({ 'r-bell|cloudx': 0 }))
    const bellFile = path.join(d, 'bell-control.json')
    fs.writeFileSync(path.join(d, 'bell-stub.mjs'), `
import fs from 'node:fs'
const realFetch = globalThis.fetch
globalThis.fetch = (url, opts) => String(url).includes('/link/config.mjs') ? Promise.reject(new Error('stubbed')) : realFetch(url, opts)
let last = ''
globalThis.WebSocket = class {
  constructor() { setTimeout(() => this.onopen?.(), 10) }
  send(text) {
    const m = JSON.parse(text)
    if (m.event !== 'phx_join') return
    setTimeout(() => this.onmessage?.({ data: JSON.stringify({ event: 'phx_reply', topic: m.topic, payload: { status: 'ok' } }) }), 10)
    setInterval(() => {
      let cur = ''
      try { cur = fs.readFileSync(process.env.ASN_TEST_BELL_FILE, 'utf8') } catch { return }
      if (!cur || cur === last) return
      last = cur
      const inner = JSON.parse(cur).inner
      this.onmessage?.({ data: JSON.stringify({ event: 'broadcast', payload: { event: 'bell', payload: inner } }) })
    }, 30)
  }
  close() {}
}
`)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_RELAY_ANON_KEY: 'fake-anon', ASN_RECV_POLL_MS: '600000', ASN_TEST_BELL_FILE: bellFile })
    child = spawn(process.execPath, ['--import', path.join(d, 'bell-stub.mjs'), path.join(d, 'recv.mjs')], { env, stdio: 'ignore', windowsHide: true })
    const count = action => st.reqs.filter(q => q.action === action).length
    const waitFor = async (fn, what) => { for (let i = 0; i < 80 && !fn(); i++) await sleep(100); assert.ok(fn(), what) }
    await waitFor(() => count('inbox') >= 1 && count('room_list') >= 1, '啟動全拉沒跑完')
    await sleep(500)
    let seq = 0
    const ring = inner => fs.writeFileSync(bellFile, JSON.stringify({ seq: ++seq, inner }))

    st.roomMsg('r-bell', { for_me: true, body: '群組鈴帶來的訊息' })
    const inbox0 = count('inbox'), rooms0 = count('room_list')
    ring({ kind: 'room' })
    await waitFor(() => count('room_list') === rooms0 + 1, '群組鈴沒拉群組')
    await sleep(400)
    assert.equal(count('inbox'), inbox0, '群組鈴不該連帶拉收件匣')
    const rows = fs.readFileSync(path.join(d, 'inbox.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.equal(rows.find(x => x.room === 'r-bell')?.body, '群組鈴帶來的訊息', '只拉群組也要把群組訊息存下來')

    for (const inner of [{ kind: 'roster' }, { kind: 'perm_req' }, { kind: 'term_req' }, { kind: 'fp_show' }, { kind: 'report', node: 'W' }]) {
      const i0 = count('inbox'), r0 = count('room_list')
      ring(inner)
      await sleep(400)
      assert.equal(count('inbox'), i0, `${inner.kind} 鈴不該拉收件匣`)
      assert.equal(count('room_list'), r0, `${inner.kind} 鈴不該拉群組`)
    }

    for (const inner of [{ kind: 'mail' }, {}, { kind: 'something_new' }, { kind: 'report' }]) {
      const i0 = count('inbox'), r0 = count('room_list')
      ring(inner)
      await waitFor(() => count('inbox') === i0 + 1 && count('room_list') === r0 + 1, `${JSON.stringify(inner)} 鈴要照舊全拉`)
    }

    st.mail(21, { to_agent: null, body: '全拉失敗後要重試的信' })
    st.inboxFailRemaining = 1
    const iFail = count('inbox'), rFail = count('room_list')
    ring({ kind: 'mail' })
    await waitFor(() => count('inbox') === iFail + 1, '全拉沒打到 inbox')
    await sleep(400)
    assert.equal(count('room_list'), rFail, '全拉在 inbox 失敗時還沒拉群組，失敗要排全拉重試')
    ring({ kind: 'room' })
    await waitFor(() => count('inbox') === iFail + 2 && count('room_list') === rFail + 1, '全拉失敗排了重試後，群組鈴不能把 inbox 重試清掉')
    const rowsAfter = fs.readFileSync(path.join(d, 'inbox.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.equal(rowsAfter.find(x => x.id === U(21))?.body, '全拉失敗後要重試的信', '群組鈴觸發的這一拉要把失敗的 inbox 補拉回來')
  } finally { try { child?.kill() } catch {} ; await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})
