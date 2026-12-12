// 官網技能說明（site/public/skill/asn-cloud-agent.md）的守門測試：文件不會腐爛、不含機密、不要代理拉 repo。
// 從文件抽出參考實作，寫進暫存資料夾，對本機假後端（127.0.0.1）真的跑一遍：寄信、收信後才 ack、金鑰失效時停下來。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

// 非同步執行（假後端跑在同一個程序，不能用 spawnSync 卡住事件迴圈）
const runNode = (args, env) => new Promise(res => {
  const c = spawn(process.execPath, args, { env, windowsHide: true })
  let stdout = '', stderr = ''
  c.stdout.on('data', x => (stdout += x)); c.stderr.on('data', x => (stderr += x))
  c.on('close', status => res({ status, stdout, stderr }))
})
import { fileURLToPath } from 'node:url'
import { startFakeRelay, FAKE_KEY, U } from './_skill_fake_relay.mjs'
import { skillVersionInfo } from '../../site/make-skill-version.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const skillDir = path.join(here, '../../site/public/skill')
const doc = fs.readFileSync(path.join(skillDir, 'asn-cloud-agent.md'), 'utf8').replace(/\r\n/g, '\n')

// 抽出所有 ```js 區塊；第一行註解的檔名（// lib.mjs：…）就是它要存成的檔
function blocks() {
  const out = {}
  for (const m of doc.matchAll(/```js\n([\s\S]*?)\n```/g)) {
    const name = /^\/\/ (\w+\.mjs)/.exec(m[1])?.[1]
    if (name) out[name] = m[1] + '\n'
  }
  return out
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-doc-test-'))
const install = dir => { for (const [n, src] of Object.entries(blocks())) fs.writeFileSync(path.join(dir, n), src) }
const cleanEnv = extra => {
  const e = { ...process.env, ...extra }
  for (const k of Object.keys(e)) if (/^(ASN|IRORI)_/.test(k) && !(k in extra)) delete e[k]
  return e
}

test('文件：版本與 version.json 一致（改了文件要升版並重跑 node site/make-skill-version.mjs）', () => {
  const info = skillVersionInfo(fs.readFileSync(path.join(skillDir, 'asn-cloud-agent.md'), 'utf8'))
  const saved = JSON.parse(fs.readFileSync(path.join(skillDir, 'version.json'), 'utf8'))
  assert.deepEqual(saved, info)
  assert.match(doc, new RegExp(`\\*\\*版本：${info.version}　`))
  assert.match(doc, /canonical: https:\/\/asnmessenger\.web\.app\/skill\/asn-cloud-agent\.md/)
})

test('文件：金鑰讀 ASN_RELAY_KEY（舊名 IRORI_RELAY_KEY 也認），沒有任何機密樣子的字串', () => {
  assert.ok(doc.includes('ASN_RELAY_KEY') && doc.includes('IRORI_RELAY_KEY'))
  assert.match(doc, /process\.env\['ASN_' \+ n\] \|\| process\.env\['IRORI_' \+ n\]/, '新名優先、舊名照讀')
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(doc), '不放 JWT 樣子的字串')
  assert.ok(!/sb_(secret|publishable)_/.test(doc) && !/service_role['"]?\s*[:=]\s*['"]?[A-Za-z0-9]/.test(doc))
  assert.ok(!/(ASN|IRORI)_RELAY_KEY\s*=\s*['"]?[A-Za-z0-9_-]{8,}/.test(doc), '沒有把金鑰值寫在範例裡')
  assert.ok(!/https:\/\/[a-z0-9]{20}\.supabase\.co/.test(doc), '不內嵌特定後端網址（由邀請說明給）')
})

test('文件：不再要代理拉 repo、裝套件', () => {
  assert.ok(!/git (clone|pull|fetch)|npm (i|install|ci)\b|pip install|拉(取)? ?repo/i.test(doc.replace('不需要拉任何 repo', '')), '不該有拉 repo、裝套件的步驟')
  assert.ok(doc.includes('不需要拉任何 repo'))
  assert.ok(doc.includes('人貼給你的邀請說明怎麼讀') && doc.includes('ASN_RELAY_ID') && doc.includes('ASN_RELAY_URL'))
})

test('參考實作：每個 js 區塊語法正確，必要的檔都在', () => {
  const b = blocks()
  for (const n of ['lib.mjs', 'recv.mjs', 'send.mjs', 'inbox.mjs', 'room.mjs', 'watch.mjs', 'attach.mjs', 'check.mjs']) assert.ok(b[n], `文件裡找不到 ${n}`)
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
    // 沒有金鑰：停下來（exit 2）、不連線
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
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_RECV_POLL_MS: '300' })
    child = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env, stdio: 'ignore', windowsHide: true })
    const inbox = path.join(d, 'inbox.jsonl')
    for (let i = 0; i < 60 && !(fs.existsSync(inbox) && st.acks.length); i++) await sleep(100)
    const rows = fs.readFileSync(inbox, 'utf8').trim().split('\n').map(JSON.parse)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, U(7))
    assert.equal(rows[0].body, '測試信')
    assert.deepEqual(st.acks[0], [U(7)], '寫進檔案之後才 ack')
    assert.ok(!fs.readFileSync(inbox, 'utf8').includes(FAKE_KEY))
    child.kill()

    // 金鑰錯（例如被撤銷）：whoami 401 → 立刻停下來（exit 5）並留下 recv.halt，不狂打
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

const runPython = (args, env) => new Promise(res => {
  const c = spawn('python3', args, { env, windowsHide: true })
  let stdout = '', stderr = ''
  c.stdout.on('data', x => (stdout += x)); c.stderr.on('data', x => (stderr += x))
  c.on('error', e => res({ status: -1, stdout, stderr: String(e) }))
  c.on('close', status => res({ status, stdout, stderr }))
})

test('參考實作 poll.py：登記被拒不擋收信；群組成員只有節點本身時不帶 as_agent、是節點~名字時才帶', async () => {
  const m = /```python\n([\s\S]*?)\n```/.exec(doc)
  assert.ok(m, '文件裡找不到 Python 範本')
  const src = m[1].replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, `return '${FAKE_KEY}'`)
  assert.notEqual(src, m[1], '範本的 relay_key() 接點不見了，測試沒真的跑到範本')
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
    assert.ok(!(r1.stdout + r2.stdout + r1.stderr + r2.stderr).includes(FAKE_KEY))
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('參考實作 poll.py：#3493 七點（dropped、plan、parse_reset 跨年、flock、api 例外、權限、壞行）', async () => {
  const m = /```python\n([\s\S]*?)\n```/.exec(doc)
  assert.ok(m, '文件裡找不到 Python 範本')
  const src = m[1].replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, `return '${FAKE_KEY}'`)
  assert.notEqual(src, m[1], '範本的 relay_key() 接點不見了，測試沒真的跑到範本')
  const d = tmp()
  const home = path.join(d, 'home')
  try {
    fs.mkdirSync(home, { mode: 0o755 })
    fs.chmodSync(home, 0o755)
    fs.writeFileSync(path.join(home, 'inbox.jsonl'), Buffer.concat([Buffer.from('{"id":"a"}\nnot json\n123\n\n'), Buffer.from([0xff, 0xfe, 0x0a]), Buffer.from('{"id":"b"}\n')]), { mode: 0o644 })
    fs.chmodSync(path.join(home, 'inbox.jsonl'), 0o644)
    fs.writeFileSync(path.join(d, 'poll.py'), src + '\n')
    fs.writeFileSync(path.join(d, 'driver.py'), String.raw`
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
        if "action=array_err" in self.path:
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
srv.shutdown()
poll.urllib.request.urlopen = lambda req, timeout=0: (_ for _ in ()).throw(TimeoutError("slow"))
status, out = poll.api("whoami")
assert status == 0 and out.get("error") == "TimeoutError", (status, out)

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

print("driver ok")
`)
    const env = cleanEnv({ ASN_CLOUD_HOME: home, ASN_RELAY_URL: 'http://127.0.0.1:9/relay', ASN_RELAY_ID: 'cloudx', ASN_CLOUD_ENGINE: 'muse' })
    const r = await runPython([path.join(d, 'driver.py')], env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /driver ok/)
    assert.match(r.stderr, /skipped 3 bad line/)
    assert.ok(!(r.stdout + r.stderr).includes(FAKE_KEY))
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})
