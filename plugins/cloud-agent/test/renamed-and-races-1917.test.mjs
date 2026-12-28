import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { cleanEnv, doc, install, pollSource, runNode, runPython, sleep, tmp } from './_helpers.mjs'

const NODE = 'cloudx', WAS = '小雲', NOW = '小雨'
let d
beforeEach(() => { d = tmp(); install(d) })
afterEach(() => fs.rmSync(d, { recursive: true, force: true }))
const file = name => path.join(d, name)
const read = name => JSON.parse(fs.readFileSync(file(name), 'utf8'))
const lines = name => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8').trim().split('\n').filter(Boolean).map(x => JSON.parse(x)) : [])
const until = async (what, check) => { for (let i = 0; i < 100; i++) { const got = await check(); if (got) return got; await sleep(100) } assert.fail(`等不到：${what}`) }
const renamed = (names, former = {}) => fs.writeFileSync(file('renamed.json'), JSON.stringify({ node: NODE, names, former }))
const envOf = extra => cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: WAS, ASN_CLOUD_ENGINE: 'claude', ASN_RELAY_ID: NODE, ASN_RELAY_KEY: 'key-cloud', ASN_RELAY_ANON_KEY: 'fake-anon', ASN_RECV_POLL_MS: '200', PYTHONIOENCODING: 'utf-8', ...extra })
const script = (code, env = envOf()) => runNode(['--input-type=module', '-e', `const lib = await import(${JSON.stringify(pathToFileURL(file('lib.mjs')).href)}), data = await import(${JSON.stringify(pathToFileURL(file('report-data.mjs')).href)}), doing = await import(${JSON.stringify(pathToFileURL(file('doing.mjs')).href)}), ops = await import(${JSON.stringify(pathToFileURL(file('ops.mjs')).href)});\n${code}`], env)

async function relay(answers = {}) {
  const calls = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', x => (raw += x)); req.on('end', () => {
      const url = new URL(req.url, 'http://x'), action = url.searchParams.get('action') ?? url.pathname.split('/').pop()
      const call = { action, body: raw ? JSON.parse(raw) : null, query: Object.fromEntries(url.searchParams) }
      calls.push(call)
      const [status, body] = answers[action]?.(call, calls) ?? [200, action === 'inbox' ? { messages: [] } : {}]
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const of = action => calls.filter(c => c.action === action)
  return { url: `http://127.0.0.1:${server.address().port}`, of, close: () => { server.closeAllConnections(); server.close() } }
}
async function receiving(env, work, preload = '') {
  if (preload) fs.writeFileSync(file('preload.mjs'), preload)
  const c = spawn(process.execPath, [...(preload ? ['--import', pathToFileURL(file('preload.mjs')).href] : []), file('recv.mjs')], { env: envOf(env), stdio: 'ignore', windowsHide: true })
  try { return await work() } finally { c.kill(); await new Promise(r => c.on('close', r)) }
}
const mail = (id, to_agent, from_node = 'w') => fs.appendFileSync(file('inbox.jsonl'), JSON.stringify({ id, from_node, from_agent: 'a', to_agent, expects_reply: true, body: 'x', received_at: new Date().toISOString() }) + '\n')

const HOOKS = JSON.parse(doc.match(/```json\n(\{\n  "hooks": \{\n    "UserPromptSubmit"[\s\S]*?\n\})\n```/)[1]).hooks
const STATUS_LINE = JSON.parse(doc.match(/```json\n(\{ "statusLine": .*\})\n```/)[1]).statusLine.command
async function asDocSays(command, input) {
  const c = spawn('sh', ['-c', command.replaceAll('$HOME_DIR', d).replaceAll('<名字>', WAS)], { env: cleanEnv({}), windowsHide: true })
  c.stdin.end(JSON.stringify(input))
  await new Promise(r => c.on('close', r))
}

test('照文件裝的掛勾沒帶節點代號：改名後，忙碌、用量、額度都記在新名字下', { skip: process.platform === 'win32' }, async () => {
  fs.writeFileSync(file('relay.env'), `ASN_RELAY_URL='http://127.0.0.1:9'\nASN_RELAY_ID='${NODE}'\nASN_CLOUD_NAMES='${WAS}'\n`)
  renamed({ [WAS]: NOW })
  fs.writeFileSync(file('talk.jsonl'), '{"type":"user","message":{"role":"user","content":"做事"}}\n')
  const at = { transcript_path: file('talk.jsonl'), prompt_id: 'p1', session_id: 'abcdefgh-1' }
  await asDocSays(HOOKS.UserPromptSubmit[0].hooks[0].command, { ...at, hook_event_name: 'UserPromptSubmit' })
  await until('忙碌記在新名字下', () => fs.existsSync(path.join(d, 'doing', encodeURIComponent(NOW), 'turn.json')))
  await asDocSays(HOOKS.StopFailure[0].hooks[0].command, { ...at, hook_event_name: 'StopFailure', error: 'authentication_failed' })
  await asDocSays(STATUS_LINE, { rate_limits: { seven_day: { used_percentage: 41, resets_at: Date.now() / 1000 + 3600 } } })
  await until('兩種都記下', () => fs.existsSync(file('report.json')) && read('report.json')[NOW]?.limit && read('report.json')[NOW].quota)
  assert.deepEqual(Object.keys(read('report.json')), [NOW])
  assert.equal(fs.existsSync(path.join(d, 'doing', encodeURIComponent(NOW), 'turn.json')), false)
})

test('別的節點留下的改名紀錄不採用', async () => {
  fs.writeFileSync(file('relay.env'), "ASN_RELAY_ID='other'\n")
  renamed({ [WAS]: NOW })
  assert.equal((await script('console.log(lib.cfg.names.join())', envOf({ ASN_RELAY_ID: '' }))).stdout.trim(), WAS)
})

test('好幾支掛勾同時記，一筆都不能少；poll.py 改名同時搬也一樣', async () => {
  const writer = k => script(`for (let i = 0; i < 25; i++) data.noteQuota('w${k}-' + i, [{ window: 'weekly', used: i }])`)
  fs.writeFileSync(file('poll.py'), pollSource() + '\n')
  fs.writeFileSync(file('mover.py'), "import poll\nfor i in range(40):\n    poll.keep_name(f'm{i}', f'm{i+1}')\n")
  fs.writeFileSync(file('report.json'), JSON.stringify({ m0: { model: '原本的' } }))
  const done = await Promise.all([...[1, 2, 3, 4].map(writer), runPython([file('mover.py')], envOf({ ASN_RELAY_URL: 'http://127.0.0.1:9' }))])
  for (const r of done) assert.equal(r.status, 0, r.stderr)
  const all = read('report.json')
  assert.equal(Object.keys(all).filter(k => k.startsWith('w')).length, 100)
  assert.deepEqual(all.m40, { model: '原本的' })
  assert.equal(fs.existsSync(file('report.json.lock')), false)
})

test('記到一半被關掉留下的鎖，過幾秒就不再擋', async () => {
  fs.writeFileSync(file('report.json.lock'), '')
  const old = Date.now() / 1000 - 60
  fs.utimesSync(file('report.json.lock'), old, old)
  assert.equal((await runNode([file('report.mjs'), 'usage', '--model', 'm'], envOf())).status, 0)
  assert.equal(read('report.json')[WAS].model, 'm')
})

test('住兩位、其中一位改過名：寄到舊名字的信由那一位說明，不會由別人代說', async () => {
  const two = { ASN_CLOUD_NAMES: `${WAS},小風` }
  renamed({ 小風: NOW }, { 小風: NOW })
  mail('11111111-1111-4111-8111-111111111111', '小風')
  mail('22222222-2222-4222-8222-222222222222', WAS, 'w2')
  assert.equal((await runNode([file('report.mjs'), 'limit', '--as', NOW], envOf(two))).status, 0)
  const world = await relay({ send: () => [200, { id: 'sent' }] })
  try {
    await receiving({ ...two, ASN_RELAY_URL: world.url }, async () => { await until('說明寄出', () => world.of('send').length); await sleep(700) })
    assert.deepEqual(world.of('send').map(c => [c.body.to_node, c.body.from_agent]), [['w', NOW]])
  } finally { world.close() }
})

test('先用箭頭改過名、又在 ASN 改一次：寄到最早那個名字的信還是算給同一位', async () => {
  renamed({ 小風: NOW }, { 小風: NOW })
  fs.writeFileSync(file('partner.json'), JSON.stringify({ node: NODE, ids: {}, former: { 小花: '小風' } }))
  const r = await script("console.log(['小花', '小芳', '小風', '小雨', '小雲', '不認得', undefined].map(to_agent => lib.ownerOf({ to_agent })).join())", envOf({ ASN_CLOUD_NAMES: `${WAS},小芳→小風` }))
  assert.equal(r.stdout.trim(), [NOW, NOW, NOW, NOW, WAS, WAS, WAS].join())
})

const TRY_LATER = [401, 408, 429]
const failing = status => (c, all) => (all.filter(x => x.action === 'send').length === 2 ? [status, { error: 'x' }] : [200, { id: 'sent' }])
const three = async () => {
  for (const [i, node] of ['w1', 'w2', 'w3'].entries()) mail(`${i}1111111-1111-4111-8111-111111111111`, WAS, node)
  assert.equal((await runNode([file('report.mjs'), 'limit'], envOf())).status, 0)
}
for (const status of [...TRY_LATER, 404]) {
  const want = status === 404 ? ['w1', 'w2', 'w3'] : ['w1', 'w2', 'w2', 'w3']
  test(`recv.mjs 寄說明被回 ${status}：${status === 404 ? '再寄也不會成，不重寄' : '下一輪再寄，不當成說過了'}`, async () => {
    await three()
    const world = await relay({ send: failing(status) })
    try {
      await receiving({ ASN_RELAY_URL: world.url }, () => until('三位都處理完', () => lines('limit-told.jsonl').length === 3))
      assert.deepEqual(world.of('send').map(c => c.body.to_node), want)
    } finally { world.close() }
  })
  test(`poll.py 寄說明被回 ${status}：跟 recv.mjs 一樣`, async () => {
    await three()
    const world = await relay({ send: failing(status) })
    try {
      fs.writeFileSync(file('poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
      fs.writeFileSync(file('told.py'), 'import poll\nfor _ in range(3):\n    poll.tell_senders()\n')
      const r = await runPython([file('told.py')], envOf({ ASN_RELAY_URL: world.url }))
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(world.of('send').map(c => c.body.to_node), want)
      assert.equal(lines('limit-told.jsonl').length, 3)
    } finally { world.close() }
  })
}

test('poll.py：信的寄件節點是空的或就是自己，說明寄不出去也不會整支停掉，後面的照寄，也不重撞', async () => {
  mail('11111111-1111-4111-8111-111111111111', WAS, '')
  mail('22222222-2222-4222-8222-222222222222', WAS, NODE)
  mail('33333333-3333-4333-8333-333333333333', WAS, 'w3')
  assert.equal((await runNode([file('report.mjs'), 'limit'], envOf())).status, 0)
  const world = await relay({ send: () => [200, { id: 'sent' }] })
  try {
    fs.writeFileSync(file('poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
    fs.writeFileSync(file('told.py'), 'import poll\nfor _ in range(2):\n    poll.tell_senders()\n')
    const r = await runPython([file('told.py')], envOf({ ASN_RELAY_URL: world.url }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(world.of('send').map(c => c.body.to_node), ['w3'])
    assert.equal(r.stderr.match(/沒有寄出/g).length, 2)
  } finally { world.close() }
})

test('鎖檔一直開不了、又看不到它：等幾秒就講出來，不會空轉', async () => {
  const r = await script(`import fsx from 'node:fs'
let tries = 0
const open = fsx.openSync
fsx.openSync = (p, ...x) => { if (String(p).endsWith('.lock')) { tries++; throw Object.assign(new Error('no'), { code: 'EPERM' }) } return open(p, ...x) }
try { lib.oneAtATime(${JSON.stringify(file('x.json'))}, () => 1) } catch (e) { console.log(e.code, tries < 2000) }`)
  assert.equal(r.stdout.trim(), 'EPERM true', r.stderr)
})

test('額度數字沒變也隔一陣子再送一次，讀到的時間照原本的', async () => {
  assert.equal((await runNode([file('report.mjs'), 'quota', '--weekly-used', '41'], envOf())).status, 0)
  const world = await relay()
  const quick = `const t0 = Date.now(), real = Date.now.bind(Date), every = setInterval
Date.now = () => t0 + (real() - t0) * 600
globalThis.setInterval = (f, ms, ...a) => every(f, ms === 60_000 ? 100 : ms, ...a)
`
  try {
    await receiving({ ASN_RELAY_URL: world.url, ASN_CLOUD_VENDOR: 'claude', ASN_CLOUD_ACCOUNT: 'cloud@x.y' }, async () => { await until('送了三次', () => world.of('acct_report').length >= 3) }, quick)
    const sent = world.of('acct_report').map(c => c.body.accounts[0].windows)
    assert.deepEqual(sent[2], sent[0])
    assert.equal(sent[0][0].read_at, read('report.json')[WAS].quota[0].read_at)
  } finally { world.close() }
})

test('改名後 --as、--from 還寫舊名字：群組發言和寄信都用新名字', async () => {
  renamed({ [WAS]: NOW }, { [WAS]: NOW })
  const world = await relay({ room_post: () => [200, { seq: 1 }], send: () => [200, { id: 'sent' }] })
  try {
    const env = envOf({ ASN_RELAY_URL: world.url })
    const post = await runNode([file('room.mjs'), 'post', '--room', 'r', '--body', '好', '--as', WAS], env)
    assert.equal(post.status, 0, post.stderr)
    const send = await runNode([file('send.mjs'), '--to', 'w', '--body', '好', '--no-reply', '--from', WAS], env)
    assert.equal(send.status, 0, send.stderr)
    assert.deepEqual([world.of('room_post')[0].body.as_agent, world.of('send')[0].body.from_agent], [NOW, NOW])
  } finally { world.close() }
})

test('兩位互換名字：掛勾照當初寫的名字認人', async () => {
  const two = { ASN_CLOUD_NAMES: `${WAS},小風`, ASN_CLOUD_HOOK_NAME: WAS }
  renamed({ [WAS]: '小風', 小風: WAS })
  const c = spawn(process.execPath, [file('claude-hook.mjs')], { env: envOf(two), windowsHide: true })
  c.stdin.end(JSON.stringify({ hook_event_name: 'StopFailure', error: 'authentication_failed' }))
  await new Promise(r => c.on('close', r))
  assert.deepEqual(Object.keys(read('report.json')), ['小風'])
})

test('名字很長、同時問兩件、話裡提到中斷：狀況都不會算錯', async () => {
  const long = '很'.repeat(60)
  fs.writeFileSync(file('said.jsonl'), JSON.stringify({ type: 'user', message: { role: 'user', content: '畫面上寫 [Request interrupted by user]，幫我查' } }) + '\n')
  fs.writeFileSync(file('stopped.jsonl'), JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }) + '\n')
  const r = await script(`const out = []
const [one, two] = [doing.askingStart(${JSON.stringify(long)}), doing.askingStart(${JSON.stringify(long)})]
doing.askingEnd(${JSON.stringify(long)}, one); out.push(doing.isAsking(${JSON.stringify(long)}))
doing.moveDoing(${JSON.stringify(long)}, ${JSON.stringify(long.slice(1))})
doing.askingEnd(${JSON.stringify(long.slice(1))}, two); out.push(doing.isAsking(${JSON.stringify(long.slice(1))}))
for (const f of ['said', 'stopped']) { doing.startTurn(f, { transcript: ${JSON.stringify(d)} + '/' + f + '.jsonl' }); out.push(!!doing.turnOf(f)) }
console.log(JSON.stringify(out))`)
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout), [true, false, true, false])
})

test('子代理很多時詳情裁到後台收得下，不會整份被退回', async () => {
  const dir = file('talk/subagents')
  fs.mkdirSync(dir, { recursive: true })
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(dir, `agent-a${i}.meta.json`), JSON.stringify({ description: '查'.repeat(120) }))
  const world = await relay({ partner_op_pending: (c, all) => [200, { ops: all.filter(x => x.action === 'partner_op_pending').length === 1 ? [{ id: 'o', op: 'info', partner_id: 'p' }] : [] }] })
  try {
    const r = await script(`for (let i = 0; i < 20; i++) doing.startAgent(${JSON.stringify(WAS)}, { id: 'a' + i, kind: 'Explore', transcript: ${JSON.stringify(file('talk.jsonl'))} }, Date.now() + i)
await ops.takeOps({ partners: async () => [{ partner_id: 'p' }], presence: () => ({ status: 'idle' }), renamed: async () => {}, log: console.error })`, envOf({ ASN_RELAY_URL: world.url }))
    assert.equal(r.status, 0, r.stderr)
    const { status, result } = world.of('partner_op_result')[0].body
    assert.equal(status, 'ok')
    assert.ok(result.subagents.length > 5 && Buffer.byteLength(JSON.stringify(result)) < 4096)
  } finally { world.close() }
})

test('詢問剛送出就被停掉：等後台建好再取消，手機不留沒人等的框', { skip: process.platform === 'win32' }, async () => {
  let release
  const slow = http.createServer((req, res) => {
    const action = new URL(req.url, 'http://x').searchParams.get('action') ?? req.url.split('?')[0].split('/').pop()
    let raw = ''
    req.on('data', x => (raw += x)); req.on('end', () => {
      if (action === 'perm_req_create') { release = () => res.writeHead(200).end(JSON.stringify({ id: 'q1' })); return }
      if (action === 'perm_req_result') results.push(JSON.parse(raw))
      res.writeHead(200).end('{}')
    })
  })
  const results = []
  await new Promise(r => slow.listen(0, '127.0.0.1', r))
  try {
    const c = spawn(process.execPath, [file('ask.mjs'), '--text', '可以嗎', '--yes', '好', '--no', '不'], { env: envOf({ ASN_RELAY_URL: `http://127.0.0.1:${slow.address().port}` }), windowsHide: true })
    const closed = new Promise(r => c.on('close', r))
    await until('正在建立', () => release)
    c.kill('SIGTERM')
    await sleep(200)
    release()
    await closed
    assert.deepEqual(results.map(x => [x.id, x.status]), [['q1', 'cancelled']])
  } finally { slow.closeAllConnections(); slow.close() }
})
