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
import { startFakeRelay, FAKE_KEY, ISSUED_KEY, JOIN_CODE, U } from './_skill_fake_relay.mjs'
import { skillVersionInfo } from '../../site_official/make-skill-version.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const skillDir = path.join(here, '../../site_official/public/skill')
const doc = fs.readFileSync(path.join(skillDir, 'asn-cloud-agent.md'), 'utf8').replace(/\r\n/g, '\n')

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

test('文件：版本與 version.json 一致（改了文件要升版並重跑 node site_official/make-skill-version.mjs）', () => {
  const info = skillVersionInfo(fs.readFileSync(path.join(skillDir, 'asn-cloud-agent.md'), 'utf8'))
  const saved = JSON.parse(fs.readFileSync(path.join(skillDir, 'version.json'), 'utf8'))
  assert.deepEqual(saved, info)
  assert.match(doc, new RegExp(`\\*\\*版本：${info.version}　`))
  assert.match(doc, /canonical: https:\/\/relay\.myasn\.app\/skill\/asn-cloud-agent\.md/)
})

test('#5507 文件：三處 ASN_VERSION 主版號一致（recv.mjs／poll.py／plugins/muse），2.7.2 講明不編造 update_state', () => {
  const nodeVer = /const ASN_VERSION = '([0-9.]+)'/.exec(blocks()['recv.mjs'])?.[1]
  const pyVer = /ASN_VERSION = "([0-9.]+)"/.exec(doc)?.[1]
  const muse = fs.readFileSync(path.join(here, '../../plugins/muse/asn.py'), 'utf8')
  const museVer = /ASN_VERSION = "([0-9.]+)"/.exec(muse)?.[1]
  assert.ok(nodeVer && nodeVer === pyVer && pyVer === museVer, `三處版號要一致：${nodeVer}／${pyVer}／${museVer}`)
  assert.match(doc, /#### 2\.7\.2 版本回報（`asn_presence`）/)
  assert.match(doc, /不要自己猜 `current`/)
  assert.match(doc, /舊代理不送也不擋收信，只顯示版本不明/)
})

test('#3751 文件：走代理要設的變數、排程太稀的環境怎麼做，都寫明', () => {
  assert.match(doc, /Node 內建的 `fetch` 預設不讀 `HTTPS_PROXY`/)
  assert.match(doc, /`NODE_USE_ENV_PROXY=1`（Node 22\.21 以上才有）/)
  assert.match(doc, /`NODE_EXTRA_CA_CERTS` 指到那份根憑證檔/)
  assert.match(doc, /排程間隔大於 5 分鐘、或每次排程都是一整輪代理的環境/)
  assert.match(doc, /只在被叫起來時收發/)
  assert.match(doc, /名單上大多時候顯示離線是預期的，不是故障/)
  assert.match(doc, /最慢晚一個排程週期才處理/)
})

test('#3751 claim.mjs 連不到後台：講明是哪個主機被擋，不只印 fetch failed', async () => {
  const d = tmp()
  try {
    install(d)
    const r = await runNode([path.join(d, 'claim.mjs'), '--name', '小真'], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: 'http://127.0.0.1:1' }))
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stderr, /連不到後端主機 127\.0\.0\.1:1（fetch failed）/)
    assert.match(r.stderr, /請人放行 127\.0\.0\.1:1；/)
    assert.match(r.stderr, /NODE_USE_ENV_PROXY=1 與 NODE_EXTRA_CA_CERTS/)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('#5117 文件：新連結走 relay.myasn.app，舊網址只留相容說明', () => {
  const count = needle => doc.split(needle).length - 1
  assert.equal(count('https://relay.myasn.app/link/config.mjs'), 5, '公開設定五處（環境變數表、1.1、備援輪詢、lib.mjs、claim.mjs）都走 relay 主機')
  assert.equal(count('https://myasn.app/link/config.mjs'), 0, '公開設定不再走官網主機')
  assert.equal(count('https://asnmessenger.web.app/link/config.mjs'), 0, '公開設定不再走舊網址')
  assert.equal(count('https://relay.myasn.app/skill/asn-cloud-agent.md'), 3, '正本三處（canonical、邀請說明、第 9 節）都走 relay 主機')
  assert.equal(count('https://myasn.app/skill/asn-cloud-agent.md'), 1, '官網正本網址只剩第 9 節相容說明一處')
  assert.equal(count('https://asnmessenger.web.app/skill/asn-cloud-agent.md'), 1, '舊正本網址只剩第 9 節相容說明一處')
  assert.match(blocks()['lib.mjs'], /fetch\('https:\/\/relay\.myasn\.app\/link\/config\.mjs'/)
  assert.match(blocks()['claim.mjs'], /SITE_CONFIG = 'https:\/\/relay\.myasn\.app\/link\/config\.mjs'/)
  assert.match(doc, /舊官網主機 `myasn\.app` 與 `asnmessenger\.web\.app` 保留相容、同一份內容照樣讀得到，已經加入的代理不用改/)
  assert.match(doc, /環境只放行舊官網主機的，更新腳本前先把 `relay\.myasn\.app` 一併放行/)
  assert.match(doc, /新給人的連結一律用新網址/)
})

test('文件：沒有併版衝突殘渣，「金鑰失效就停」那條還在', () => {
  assert.doesNotMatch(doc, /^(<{7}|>{7}|\|{7}|={7})(\s|$)/m, '本文不能留行首的衝突標記')
  assert.match(doc, /- \*\*金鑰失效就停。\*\* `whoami` 回 401 時寫下 `recv\.halt`/)
  assert.match(doc, /看到 `dropped` 要通知人確認 `vendor`，廠商不在名單時重試也不會自己好/)
  assert.match(doc, /`ASN_CLOUD_HOME` 要指到專用資料夾.*範本每輪會把那個資料夾改成只有自己能讀寫/)
})

test('文件：金鑰讀 ASN_RELAY_KEY（舊名 IRORI_RELAY_KEY 也認），沒有任何機密樣子的字串', () => {
  assert.ok(doc.includes('ASN_RELAY_KEY') && doc.includes('IRORI_RELAY_KEY'))
  assert.match(doc, /process\.env\['ASN_' \+ n\] \|\| process\.env\['IRORI_' \+ n\]/, '新名優先、舊名照讀')
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(doc), '不放 JWT 樣子的字串')
  assert.ok(!/sb_(secret|publishable)_/.test(doc) && !/service_role['"]?\s*[:=]\s*['"]?[A-Za-z0-9]/.test(doc))
  assert.ok(!/(ASN|IRORI)_RELAY_KEY\s*=\s*['"]?[A-Za-z0-9_-]{8,}/.test(doc), '沒有把金鑰值寫在範例裡')
  assert.ok(!/https:\/\/[a-z0-9]{20}\.supabase\.co/.test(doc), '不內嵌特定後端網址（由邀請說明給）')
})

test('文件：配對確認鈕寫「完成」並註明舊版是「加入」，指示裡不再只寫舊名（#3745）', () => {
  const body = doc.slice(0, doc.indexOf('## 9. 版本與更新'))
  assert.doesNotMatch(body, /按「加入」/)
  assert.match(body, /本人核對後按「完成」（舊版 ASN 是「加入」）才算完成/)
  assert.match(body, /console\.log\([^\n]*按「完成」（舊版 ASN 是「加入」）才完成/)
})

test('文件：不再要代理拉 repo、裝套件', () => {
  assert.ok(!/git (clone|pull|fetch)|npm (i|install|ci)\b|pip install|拉(取)? ?repo/i.test(doc.replace('不需要拉任何 repo', '')), '不該有拉 repo、裝套件的步驟')
  assert.ok(doc.includes('不需要拉任何 repo'))
  assert.ok(doc.includes('人貼給你的邀請說明怎麼讀') && doc.includes('ASN_RELAY_ID') && doc.includes('ASN_RELAY_URL'))
})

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
  const m = /```python\n([\s\S]*?)\n```/.exec(doc)
  assert.ok(m, '文件裡找不到 Python 範本')
  const src = m[1].replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, `return '${FAKE_KEY}'`)
  assert.notEqual(src, m[1], '範本的 relay_key() 接點不見了，測試沒真的跑到範本')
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

test('#3521 參考實作 claim.mjs：給設備碼、人從帳號卡配對後拿到金鑰（只存進 relay.key、600、不出現在輸出）並回報配對的帳號；已有金鑰就不重新申請', async () => {
  const st = await startFakeRelay({ node: 'cloudx' })
  st.claimAccount = { vendor: 'claude', email: 'me@example.com' }
  const d = tmp()
  try {
    install(d)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const first = await runNode([path.join(d, 'claim.mjs'), '--name', '小真', '--no-wait'], env)
    assert.equal(first.status, 6, first.stderr)
    assert.match(first.stdout, /^DEVICE_CODE ABCD-2345 /m)
    assert.match(first.stdout, /^VERIFY_URL https:\/\/myasn\.app\/link\/\?code=ABCD-2345$/m)
    assert.match(first.stdout, /「帳號」頁.*「雲端」欄按「配對」/)
    assert.match(first.stdout, /expires_at=/)
    assert.deepEqual(st.claimStarts, [{ kind: 'cloud', name: '小真' }])
    assert.equal((fs.statSync(path.join(d, 'claim.json')).mode & 0o777), 0o600)
    const r = await runNode([path.join(d, 'claim.mjs')], env)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(st.claimStarts.length, 1, '接著等時沿用同一組設備碼')
    assert.match(r.stdout, /^JOINED id=cloudx owner=良糕$/m)
    assert.match(r.stdout, /^還沒完成：接著照第 4 節建立收信、寄信與名單回報（登記夥伴編號、roster），跑第 8 節驗收；只看到 JOINED 不算加入完成，名單上還不會有你$/m, '#3751 JOINED 後講下一步')
    assert.match(r.stdout, /^ACCOUNT_REPORTED vendor=claude account=me@example\.com$/m)
    const rep = st.reqs.filter(q => q.action === 'acct_report')
    assert.equal(rep.length, 1)
    assert.equal(rep[0].key, ISSUED_KEY)
    assert.deepEqual(rep[0].body, { accounts: [{ vendor: 'claude', email: 'me@example.com', current: true }] })
    const out = first.stdout + first.stderr + r.stdout + r.stderr
    assert.ok(!out.includes(ISSUED_KEY) && !out.includes('device-code-secret-123'), '金鑰與裝置碼不進輸出')
    const keyFile = path.join(d, 'relay.key')
    assert.equal(fs.readFileSync(keyFile, 'utf8'), ISSUED_KEY)
    assert.equal((fs.statSync(keyFile).mode & 0o777), 0o600)
    assert.ok(!fs.existsSync(path.join(d, 'claim.json')))
    const envFile = fs.readFileSync(path.join(d, 'relay.env'), 'utf8')
    assert.match(envFile, /^ASN_RELAY_ID='cloudx'$/m)
    assert.match(envFile, /^ASN_CLOUD_NAMES='小真'$/m)
    assert.match(envFile, /^ASN_CLOUD_ACCOUNT='me@example\.com'$/m)
    assert.match(envFile, /^ASN_CLOUD_VENDOR='claude'$/m)
    assert.ok(!envFile.includes(ISSUED_KEY), 'relay.env 不放金鑰')
    const sent = await runNode([path.join(d, 'send.mjs'), '--to', 'W', '--body', '你好', '--no-reply'], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx' }))
    assert.equal(sent.status, 0, sent.stderr)
    assert.equal(st.reqs.find(q => q.action === 'send')?.key, ISSUED_KEY)
    const again = await runNode([path.join(d, 'claim.mjs'), '--name', '小真'], env)
    assert.equal(again.status, 3)
    assert.equal(st.claimStarts.length, 1, '已有金鑰就不再申請')
    const again2 = await runNode([path.join(d, 'claim.mjs'), '--report'], env)
    assert.equal(again2.status, 0, again2.stderr)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 2, '--report 照 relay.env 記的帳號再回報一次')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3521 claim.mjs：用網址核准、沒有綁帳號時照樣加入，但不回報帳號；--report 也不亂報', async () => {
  const st = await startFakeRelay({ node: 'cloudy' })
  const d = tmp()
  try {
    install(d)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const r = await runNode([path.join(d, 'claim.mjs'), '--name', '小真'], env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^JOINED id=cloudy /m)
    assert.match(r.stdout, /沒有指定帳號/)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0)
    assert.doesNotMatch(fs.readFileSync(path.join(d, 'relay.env'), 'utf8'), /ASN_CLOUD_ACCOUNT/)
    const rep = await runNode([path.join(d, 'claim.mjs'), '--report'], env)
    assert.equal(rep.status, 0, rep.stderr)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0)
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3835 claim.mjs 自報身分：--vendor muse --account 進申請、核准帶回同一帳號才回報；只給一半或廠牌不對不送', async () => {
  const st = await startFakeRelay({ node: 'cloudm' })
  st.claimAccount = { vendor: 'muse', email: 'mochi@example.com' }
  const d = tmp()
  try {
    install(d)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    for (const args of [['--vendor', 'muse'], ['--account', 'mochi@example.com'], ['--vendor', 'gemini', '--account', 'g@example.com'], ['--vendor', 'muse', '--account', 'not-an-email']]) {
      const bad = await runNode([path.join(d, 'claim.mjs'), '--name', '麻糬', ...args], env)
      assert.equal(bad.status, 2, JSON.stringify(args))
    }
    assert.equal(st.claimStarts.length, 0, '格式不對不送申請')
    const r = await runNode([path.join(d, 'claim.mjs'), '--name', '麻糬', '--vendor', 'muse', '--account', 'Mochi@Example.com'], env)
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(st.claimStarts, [{ kind: 'cloud', name: '麻糬', account: { vendor: 'muse', email: 'mochi@example.com' } }], '申請帶自報身分')
    assert.match(r.stdout, /^ACCOUNT_REPORTED vendor=muse account=mochi@example\.com$/m)
    const rep = st.reqs.filter(q => q.action === 'acct_report')
    assert.equal(rep.length, 1)
    assert.deepEqual(rep[0].body, { accounts: [{ vendor: 'muse', email: 'mochi@example.com', current: true }] }, '核准帶回的帳號與自報同一信箱才回報')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3835 claim.mjs 核准沒帶帳號就不回報：有自報也不退回用自報做 acct_report／記 relay.env；relay.env 舊帳號值一併清掉', async () => {
  const st = await startFakeRelay({ node: 'cloudn' })
  const d = tmp()
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'relay.env'), "ASN_CLOUD_VENDOR='claude'\nASN_CLOUD_ACCOUNT='old@example.com'\n")
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const r = await runNode([path.join(d, 'claim.mjs'), '--name', '麻糬', '--vendor', 'muse', '--account', 'mochi@example.com'], env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^JOINED id=cloudn /m)
    assert.match(r.stdout, /核准沒有帶帳號，不照自報身分回報/)
    assert.doesNotMatch(r.stdout, /ACCOUNT_REPORTED/)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0, '核准沒帶帳號不回報')
    assert.doesNotMatch(fs.readFileSync(path.join(d, 'relay.env'), 'utf8'), /ASN_CLOUD_ACCOUNT|ASN_CLOUD_VENDOR/, '自報不記進 relay.env，舊帳號值也清掉')
    const rep = await runNode([path.join(d, 'claim.mjs'), '--report'], env)
    assert.equal(rep.status, 0, rep.stderr)
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0, '清掉舊值後 --report 不拿舊帳號亂報')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3835 claim.mjs 接著等：已有未過期申請時自報不一致／紀錄無自報要明講警告，不默默丟', async () => {
  const st = await startFakeRelay({ node: 'cloudw' })
  const d = tmp(), d2 = tmp()
  try {
    install(d); install(d2)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const first = await runNode([path.join(d, 'claim.mjs'), '--name', '麻糬', '--vendor', 'muse', '--account', 'mochi@example.com', '--no-wait'], env)
    assert.equal(first.status, 6, first.stderr)
    const again = await runNode([path.join(d, 'claim.mjs'), '--vendor', 'muse', '--account', 'other@example.com', '--no-wait'], env)
    assert.equal(again.status, 6, again.stderr)
    assert.match(again.stderr, /警告：已有未過期的申請（自報 muse mochi@example\.com）.*不會套用/)
    assert.equal(st.claimStarts.length, 1, '接著等沿用原申請，不換設備碼')
    const env2 = cleanEnv({ ASN_CLOUD_HOME: d2, ASN_RELAY_URL: st.url })
    const bare = await runNode([path.join(d2, 'claim.mjs'), '--name', '麻糬', '--no-wait'], env2)
    assert.equal(bare.status, 6, bare.stderr)
    const late = await runNode([path.join(d2, 'claim.mjs'), '--vendor', 'muse', '--account', 'mochi@example.com', '--no-wait'], env2)
    assert.equal(late.status, 6, late.stderr)
    assert.match(late.stderr, /警告：已有未過期的申請（沒有自報身分）.*不會套用/)
    assert.equal(st.claimStarts.length, 2, '無自報的舊申請也不默默換掉')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(d2, { recursive: true, force: true }) }
})

test('#3534 claim.mjs --channels：配對好的代理回報頻道清單（用自己的金鑰）；格式不對不送；被帶入的頻道不回報', async () => {
  const st = await startFakeRelay({ node: 'cloudz' })
  const d = tmp()
  try {
    install(d)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const file = path.join(d, 'channels.json')
    fs.writeFileSync(file, JSON.stringify([{ key: 'main', name: ' Claude ', self: false }, { key: 'asn-dev', name: 'asn開發', self: true }]))
    const none = await runNode([path.join(d, 'claim.mjs'), '--channels', file], env)
    assert.equal(none.status, 2, '還沒加入不能回報')
    assert.equal(st.channelReports.length, 0)
    fs.writeFileSync(path.join(d, 'relay.key'), FAKE_KEY)
    const r = await runNode([path.join(d, 'claim.mjs'), '--channels', file], env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^CHANNELS_REPORTED count=2$/m)
    assert.deepEqual(st.channelReports, [{ channels: [{ key: 'main', name: 'Claude', self: false }, { key: 'asn-dev', name: 'asn開發', self: true }] }])
    assert.equal(st.reqs.find(q => q.action === 'cloud_channels_report').key, FAKE_KEY)
    for (const bad of [{ key: 'a' }, [{ key: 'a b', name: 'x' }], [{ key: 'a', name: 'x', self: true }, { key: 'b', name: 'y', self: true }]]) {
      fs.writeFileSync(file, JSON.stringify(bad))
      assert.equal((await runNode([path.join(d, 'claim.mjs'), '--channels', file], env)).status, 2, JSON.stringify(bad))
    }
    assert.equal(st.channelReports.length, 1)
    fs.appendFileSync(path.join(d, 'relay.env'), "ASN_CLOUD_JOINED='1'\n")
    fs.writeFileSync(file, '[]')
    assert.equal((await runNode([path.join(d, 'claim.mjs'), '--channels', file], env)).status, 2, '被帶入的頻道不回報')
    assert.equal(st.channelReports.length, 1)
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3534 claim.mjs --join：用加入碼一次拿到金鑰（只存 relay.key、600、不進輸出），名字寫進 relay.env；碼只能用一次；已有金鑰不覆蓋', async () => {
  const st = await startFakeRelay({ node: 'cloudj' })
  const d = tmp()
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'relay.env'), "ASN_CLOUD_VENDOR='claude'\nASN_CLOUD_ACCOUNT='old@example.com'\n")
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const bad = await runNode([path.join(d, 'claim.mjs'), '--join', JOIN_CODE], env)
    assert.equal(bad.status, 2, '沒給名字')
    const r = await runNode([path.join(d, 'claim.mjs'), '--join', JOIN_CODE, '--name', "小明's"], env)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^JOINED id=cloudj-ch owner=良糕$/m)
    assert.match(r.stdout, /^還沒完成：接著照第 4 節/m, '#3751 加入碼路 JOINED 後也講下一步')
    assert.deepEqual(st.claimPolls, [{ device_code: JOIN_CODE }])
    assert.equal(st.claimStarts.length, 0, '帶入不另外申請設備碼')
    assert.equal(st.reqs.filter(q => q.action === 'acct_report').length, 0, '帶入的頻道不回報帳號')
    const out = r.stdout + r.stderr
    assert.ok(!out.includes(ISSUED_KEY) && !out.includes(JOIN_CODE), '金鑰與加入碼不進輸出')
    const keyFile = path.join(d, 'relay.key')
    assert.equal(fs.readFileSync(keyFile, 'utf8'), ISSUED_KEY)
    assert.equal((fs.statSync(keyFile).mode & 0o777), 0o600)
    const envFile = fs.readFileSync(path.join(d, 'relay.env'), 'utf8')
    assert.match(envFile, /^ASN_RELAY_ID='cloudj-ch'$/m)
    assert.match(envFile, /^ASN_CLOUD_NAMES='小明'\\''s'$/m)
    assert.match(envFile, /^ASN_CLOUD_JOINED='1'$/m)
    assert.doesNotMatch(envFile, /ASN_CLOUD_ACCOUNT|ASN_CLOUD_VENDOR/, '加入碼核准沒帶帳號，舊帳號值清掉')
    assert.ok(!envFile.includes(JOIN_CODE) && !envFile.includes(ISSUED_KEY), 'relay.env 不放加入碼與金鑰')
    const again = await runNode([path.join(d, 'claim.mjs'), '--join', JOIN_CODE, '--name', '小明'], env)
    assert.equal(again.status, 3, '已有金鑰就不覆蓋')
    const d2 = tmp()
    try {
      install(d2)
      const used = await runNode([path.join(d2, 'claim.mjs'), '--join', JOIN_CODE, '--name', '小明'], cleanEnv({ ASN_CLOUD_HOME: d2, ASN_RELAY_URL: st.url }))
      assert.equal(used.status, 4, '加入碼只能用一次')
      const wrong = await runNode([path.join(d2, 'claim.mjs'), '--join', 'not-the-right-code', '--name', '小明'], cleanEnv({ ASN_CLOUD_HOME: d2, ASN_RELAY_URL: st.url }))
      assert.notEqual(wrong.status, 0)
      assert.ok(!fs.existsSync(path.join(d2, 'relay.key')))
    } finally { fs.rmSync(d2, { recursive: true, force: true }) }
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#4528 存的舊預設後台網址遷移到 relay.myasn.app：lib／claim／poll 只遷舊預設值，自訂不動，claim 寫回 relay.env 失敗不靜默', async () => {
  const legacy = 'https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay'
  const st = await startFakeRelay({ node: 'cloudm' })
  const d = tmp()
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'probe.mjs'), "import { cfg, migrateRelayUrl, need } from './lib.mjs'\nneed()\nconsole.log(JSON.stringify({ baseUrl: cfg.baseUrl, migrated: cfg.legacyRelayUrlMigrated, customs: ['https://other.supabase.co/functions/v1/relay', 'https://relay.myasn.app/v1/relay', 'http://127.0.0.1:5555/relay', 'HTTPS://ETCCGMKROSBZPLTUDLGT.SUPABASE.CO/functions/v1/relay?x=1', 'https://etccgmkrosbzpltudlgt.supabase.co:443/functions/v1/relay#top', 'https://user@etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay'].map(migrateRelayUrl) }))\n")
    const probe = await runNode([path.join(d, 'probe.mjs')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: legacy + '/', ASN_RELAY_ID: 'cloudm', ASN_RELAY_KEY: FAKE_KEY }))
    assert.equal(probe.status, 0, probe.stderr)
    assert.deepEqual(JSON.parse(probe.stdout), { baseUrl: 'https://relay.myasn.app', migrated: true, customs: ['https://other.supabase.co/functions/v1/relay', 'https://relay.myasn.app/v1/relay', 'http://127.0.0.1:5555/relay', 'https://relay.myasn.app', 'https://relay.myasn.app', 'https://user@etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay'] })
    assert.match(probe.stderr, /舊預設值.*改用 https:\/\/relay\.myasn\.app/)
    fs.writeFileSync(path.join(d, 'relay.key'), FAKE_KEY)
    fs.writeFileSync(path.join(d, 'relay.env'), `ASN_RELAY_URL='HTTPS://ETCCGMKROSBZPLTUDLGT.SUPABASE.CO/functions/v1/relay?x=1'\nASN_CLOUD_NAMES='小明'\n`)
    const file = path.join(d, 'channels.json')
    fs.writeFileSync(file, '[]')
    const r = await runNode([path.join(d, 'claim.mjs'), '--channels', file], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url }))
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /relay\.env 存的是舊預設後台網址.*已改寫成 https:\/\/relay\.myasn\.app/)
    const envFile = fs.readFileSync(path.join(d, 'relay.env'), 'utf8')
    assert.match(envFile, /^ASN_RELAY_URL='https:\/\/relay\.myasn\.app'$/m)
    assert.match(envFile, /^ASN_CLOUD_NAMES='小明'$/m, '改寫只動網址那一行')
    assert.equal(st.channelReports.length, 1, '環境變數的自訂網址照用，沒有被遷移蓋掉')
    fs.writeFileSync(path.join(d, 'relay.env'), `ASN_RELAY_URL='${legacy}/'\n`)
    for (const n of fs.readdirSync(d)) fs.chmodSync(path.join(d, n), 0o644)
    fs.chmodSync(d, 0o555)
    try {
      const asNobody = process.getuid?.() === 0 ? { uid: 65534, gid: 65534 } : {}
      const bad = spawnSync(process.execPath, [path.join(d, 'claim.mjs'), '--channels', file], { env: cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url }), encoding: 'utf8', ...asNobody })
      assert.notEqual(bad.status, 0, 'relay.env 寫不進去不能靜默成功')
      assert.match(bad.stderr, /申請失敗/)
      assert.equal(st.channelReports.length, 1, '寫回失敗就停，不先送出')
    } finally { fs.chmodSync(d, 0o700) }
    const m = /```python\n([\s\S]*?)\n```/.exec(doc)
    assert.ok(m, '文件裡找不到 Python 範本')
    fs.writeFileSync(path.join(d, 'poll.py'), m[1] + '\n')
    fs.writeFileSync(path.join(d, 'probe.py'), 'import poll\nprint(poll.BASE)\n')
    const py = await runPython([path.join(d, 'probe.py')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: ' HTTPS://ETCCGMKROSBZPLTUDLGT.SUPABASE.CO/functions/v1/relay/?x=1 ', ASN_RELAY_ID: 'cloudm' }))
    assert.equal(py.status, 0, py.stderr)
    assert.equal(py.stdout.trim(), 'https://relay.myasn.app')
    assert.match(py.stderr, /舊預設值.*改用 https:\/\/relay\.myasn\.app/)
    const pyCustom = await runPython([path.join(d, 'probe.py')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudm' }))
    assert.equal(pyCustom.stdout.trim(), st.url, 'poll.py 自訂網址不動')
    assert.equal(pyCustom.stderr, '')
    const wired = m[1].replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, `return '${FAKE_KEY}'`)
    assert.notEqual(wired, m[1], '範本的 relay_key() 接點不見了')
    fs.writeFileSync(path.join(d, 'poll.py'), wired + '\n')
    fs.writeFileSync(path.join(d, 'probe.py'), 'import poll\nprint(poll.api("whoami")[0])\n')
    const before = st.reqs.length
    const pyApi = await runPython([path.join(d, 'probe.py')], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudm' }))
    assert.equal(pyApi.status, 0, pyApi.stderr)
    assert.ok(st.reqs.length > before, 'poll.py api() 要真的打到假後端')
    assert.equal(st.reqs.at(-1).ua, 'asn-client/1', 'poll.py 每個請求自帶 User-Agent，新網域的 Cloudflare 才不擋')
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
})

test('#3521 claim.mjs 讀官網公開設定的寫法要對得上原始檔 shared/backend-config.mjs（官網部署時照抄成 link/config.mjs）', () => {
  const src = blocks()['claim.mjs']
  const m = /\/export const RELAY_URL = "\((.*)\)"\//.exec(src)
  assert.ok(m, 'claim.mjs 裡找不到讀 RELAY_URL 的規則')
  const re = new RegExp('export const RELAY_URL = "(' + m[1].replace(/\\\//g, '/') + ')"')
  const config = fs.readFileSync(path.join(here, '../../shared/backend-config.mjs'), 'utf8')
  assert.ok(re.test(config), '官網的 config.mjs 改了寫法，claim.mjs 會讀不到後端網址')
  assert.match(doc, /設備碼/)
  assert.doesNotMatch(doc.slice(doc.indexOf('### 1.1'), doc.indexOf('### 1.2')), /短碼|配對碼|驗證碼/)
})

test('#3521 審查：文件開頭說的配對位置和第 1.1 節一樣，是帳號卡的「雲端」欄，不是設備頁', () => {
  const head = doc.slice(0, doc.indexOf('> **加入方式'))
  assert.doesNotMatch(head, /設備頁/)
  assert.match(head, /「帳號」頁那個帳號卡片的「雲端」欄按「配對」/)
})

test('#3537 文件：頻道代號範例不用會撞的 main，並寫明代號要在整個帳號底下不重複', () => {
  const sec = doc.slice(doc.indexOf('### 1.3'), doc.indexOf('### 1.2'))
  assert.doesNotMatch(sec, /"key": "main"/)
  assert.match(sec, /只是示範，換成你這個平台工作區自己固定的後綴，不要照抄/)
  assert.match(sec, /代號要在你的整個帳號底下都不重複/)
})

test('文件：連不到 ASN 時請人放行 relay.myasn.app 一個主機，並把被擋的主機講給人聽（寫在第 1.1 節前面）', () => {
  const from = doc.indexOf('### 連不到 ASN 時：請人放行一個主機')
  const to = doc.indexOf('### 1.1 自己申請加入')
  assert.ok(from > 0 && from < to, '這一段要在第 1.1 節前面')
  const part = doc.slice(from, to)
  assert.match(part, /要放行的只有一個主機/)
  assert.match(part, /\*\*`relay\.myasn\.app`\*\*/, '要放行的主機是 relay.myasn.app')
  assert.match(part, /環境只放行 Supabase 主機的，更新腳本前先把 `relay\.myasn\.app` 一併放行/)
  assert.match(doc, /版本 23：[\s\S]*?環境只放行 Supabase 主機的，更新腳本前先把 `relay\.myasn\.app` 一併放行/, '版本 23 更新說明要提醒先放行新主機')
  assert.match(part, /把被擋的是哪個主機講給人聽，不要只說「失敗」/)
  assert.match(part, /你能自己提出修改這個環境的網路設定，就先走這條/)
  assert.match(part, /再請人手動改/)
  assert.match(part, /沒寫到的就是還不確定/)
  assert.doesNotMatch(part, /[a-z0-9]{16,}\.supabase\.co/, '後端主機不寫死在文件裡')
  assert.match(blocks()['claim.mjs'], /bye\(1, `申請失敗：\$\{e\.message\}`\)/, '文件引用的那句錯誤訊息要跟範本一樣')
  assert.match(blocks()['claim.mjs'], /連不到後端主機 relay\.myasn\.app/)
  assert.doesNotMatch(blocks()['claim.mjs'], /官網主機/, 'claim.mjs 的錯誤訊息不再要人放行官網主機')
  assert.match(blocks()['claim.mjs'], /連不到後端主機 \$\{hostOf\(base\)\}/)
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
    const config = fs.readFileSync(path.join(here, '../../shared/backend-config.mjs'), 'utf8')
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

test('#5117 文件：不再要求放行兩個主機（第 9 節版本沿革與相容說明除外）', () => {
  const body = doc.slice(0, doc.indexOf('## 9. 版本與更新'))
  assert.doesNotMatch(body, /放行兩個主機|要放行的只有兩個|官網主機\*\*|放行這兩個主機|把這兩個主機/)
  assert.doesNotMatch(body, /請人放行 myasn\.app/)
  assert.match(body, /要放行的只有一個主機/)
})

test('#5117 attach.mjs：OFFICIAL_HOSTS 照後端網址分流（relay 只認 relay、Supabase 互認、自訂只認同主機）', async () => {
  const src = blocks()['attach.mjs']
  assert.match(src, /OFFICIAL_HOSTS = baseHost === RELAY_HOST \? \[RELAY_HOST\] : baseHost === LEGACY_HOST \? \[RELAY_HOST, LEGACY_HOST\] : \[baseHost\]/)
  const RELAY = 'relay.myasn.app', LEGACY = 'etccgmkrosbzpltudlgt.supabase.co'
  const pick = baseHost => {
    const m = /const RELAY_HOST = '([^']+)', LEGACY_HOST = '([^']+)'/.exec(src)
    assert.deepEqual([m[1], m[2]], [RELAY, LEGACY])
    return baseHost === m[1] ? [m[1]] : baseHost === m[2] ? [m[1], m[2]] : [baseHost]
  }
  assert.deepEqual(pick(RELAY), [RELAY])
  assert.deepEqual(pick(LEGACY), [RELAY, LEGACY])
  assert.deepEqual(pick('relay.example.test'), ['relay.example.test'])
})
