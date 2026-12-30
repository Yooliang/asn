import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { cleanEnv, install, pollSource, runNode, runPython, sleep, tmp } from './_helpers.mjs'
import { realBackend } from './_real_backend.mjs'
import { closeAtEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, get, phone, post, skip } from '../../../supabase/test/_retry_world.mjs'

const NAME = '小雲'
const REAL = JSON.parse(fs.readFileSync(new URL('./fixtures/claude-hook-2.1.358.json', import.meta.url), 'utf8'))
const inTaipei = ms => new Date(ms + 8 * 3_600_000).toISOString()
const taipei = (ms, now) => (inTaipei(ms).slice(0, 10) === inTaipei(now).slice(0, 10) ? '' : `${Number(inTaipei(ms).slice(5, 7))}/${Number(inTaipei(ms).slice(8, 10))} `) + inTaipei(ms).slice(11, 16)
const soon = () => { const at = Math.floor(Date.now() / 1000) + 60; return new Date((at + 8 * 3600) * 1000).getUTCDate() === new Date(Date.now() + 8 * 3_600_000).getUTCDate() ? at : Math.floor(Date.now() / 1000) + 3600 }
closeAtEnd()
let d, w, server

const envOf = extra => cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: NAME, ASN_CLOUD_ENGINE: 'claude', ASN_RELAY_ID: CLD, ASN_RELAY_KEY: 'key-cloud', ASN_RECV_POLL_MS: '200', PYTHONIOENCODING: 'utf-8',
  ...(server ? { ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}` } : {}), ...extra })
const saved = () => JSON.parse(fs.readFileSync(path.join(d, 'report.json'), 'utf8'))[NAME]
const report = (...args) => runNode([path.join(d, 'report.mjs'), ...args], envOf())
const lines = file => (fs.existsSync(path.join(d, file)) ? fs.readFileSync(path.join(d, file), 'utf8').trim().split('\n').filter(Boolean).map(x => JSON.parse(x)) : [])
const until = async (what, check) => { for (let i = 0; i < 150; i++) { const got = await check(); if (got) return got; await sleep(100) } assert.fail(`等不到：${what}`) }

function hook(kind, resetsAt, extra) {
  const { hook: h, transcript } = structuredClone(REAL[kind])
  for (const row of transcript) if (row.quotaLimits) row.quotaLimits.resetsAt = resetsAt
  const file = path.join(d, 'transcript.jsonl')
  fs.writeFileSync(file, transcript.map(r => JSON.stringify(r)).join('\n') + '\n')
  return new Promise(done => {
    const c = spawn(process.execPath, [path.join(d, 'claude-hook.mjs')], { env: envOf(extra), windowsHide: true })
    c.on('close', done); c.stdin.end(JSON.stringify({ ...h, transcript_path: file }))
  })
}

before(async () => { if (!skip) ({ w, server } = await realBackend()) })
after(() => { server?.closeAllConnections(); server?.close() })
beforeEach(t => {
  d = tmp()
  install(d)
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
  t.after(() => fs.rmSync(d, { recursive: true, force: true }))
})

test('#8767 Claude Code 2.1.358 真的交出來的內容：額度用完、登入失效、餘額不足各記對，下一輪成功就解除', async () => {
  await hook('ok')
  assert.equal(fs.existsSync(path.join(d, 'report.json')), false, '沒事就不記')
  const at = soon()
  await hook('limit', at)
  assert.deepEqual([saved().limit.known, saved().limit.until, saved().limit.login], [true, at * 1000, false])
  await hook('login')
  assert.equal(saved().limit.login, true)
  await hook('ok')
  assert.ok(saved().limit.cleared)
  await hook('credit')
  assert.deepEqual([saved().limit.known, saved().limit.login, !!saved().limit.cleared], [false, false, false])
})

test('#8767 只是送太快被擋（真的錄下來的 429）不算額度用完：名單照舊、不標額度用完；停五分鐘後把沒做完的信再叫一次，成功就提早叫', async () => {
  await hook('throttled')
  assert.equal(saved().limit, undefined)
  assert.ok(Math.abs(saved().retry.until - Date.now() - 300_000) < 20_000)
  const { at } = saved().retry
  await hook('throttled')
  assert.equal(saved().retry.at, at, '連著被擋算同一次')
  fs.appendFileSync(path.join(d, 'inbox.jsonl'), JSON.stringify({ id: 'fast-one', from_node: 'w', to_agent: NAME, expects_reply: true, body: 'x', received_at: new Date(Date.now() - 1000).toISOString() }) + '\n')
  fs.appendFileSync(path.join(d, 'announced.jsonl'), JSON.stringify({ id: 'fast-one' }) + '\n')
  const watched = async () => {
    let out = ''
    const c = spawn(process.execPath, [path.join(d, 'watch.mjs')], { env: envOf(), windowsHide: true })
    c.stdout.on('data', x => (out += x))
    await sleep(1500)
    c.kill(); await new Promise(r => c.on('close', r))
    return [...out.matchAll(/id=(\S+)/g)].map(m => m[1])
  }
  assert.deepEqual(await watched(), [])
  await hook('ok')
  assert.deepEqual(await watched(), ['fast-one'])
  assert.deepEqual(await watched(), [], '同一次只再叫一次')
})

test('#8767 掛勾帶的名字不在 ASN_CLOUD_NAMES 裡：不記到沒人看的名字下，hook.log 講得出是哪個名字', async () => {
  await hook('limit', soon(), { ASN_CLOUD_HOOK_NAME: '寫錯的名字' })
  assert.equal(fs.existsSync(path.join(d, 'report.json')), false)
  assert.match(fs.readFileSync(path.join(d, 'hook.log'), 'utf8'), /寫錯的名字/)
  await hook('limit', soon(), { ASN_CLOUD_HOOK_NAME: NAME })
  assert.equal(saved().limit.known, true)
})

test('#8767 對話紀錄還沒寫到時，照掛勾帶的那句話分：額度用完照記，送太快不記', async () => {
  const bare = kind => new Promise(done => {
    const c = spawn(process.execPath, [path.join(d, 'claude-hook.mjs')], { env: envOf(), windowsHide: true })
    c.on('close', done); c.stdin.end(JSON.stringify({ ...REAL[kind].hook, transcript_path: path.join(d, 'none.jsonl') }))
  })
  await bare('throttled')
  assert.equal(saved().limit, undefined)
  await bare('limit')
  assert.deepEqual([saved().limit.known, saved().limit.login], [false, false])
})

test('#8767 poll.py：記下真的收到的時間；早就寄出、額度用完後才收到的信也會說明', async () => {
  const script = `import json, poll, time
sent = []
old = '2026-01-01T00:00:00.123456+00:00'
def api(action, method='GET', body=None, query=''):
    return 200, {'messages': [{'id': 'm1', 'from_node': 'w', 'from_agent': 'a', 'created_at': old, 'expects_reply': True, 'body': 'x'}]} if action == 'inbox' else {}
poll.api = api
poll.send = lambda *a: (sent.append(a[0]), (200, {'id': 's'}))[1]
poll.pull_mail(set(), [])
poll.tell_senders()
row = poll.read_lines(poll.INBOX)[0]
keys = [t['key'] for t in poll.read_lines(poll.TOLD)]
print(json.dumps([keys, abs(poll.received_ms(row) - time.time() * 1000) < 20000, sent, poll.received_ms({'created_at': '2026-01-01T00:00:00.5Z'})]))
`
  assert.equal((await report('limit')).status, 0)
  fs.writeFileSync(path.join(d, 'probe.py'), script)
  const r = await runPython([path.join(d, 'probe.py')], envOf({ ASN_RELAY_URL: 'http://127.0.0.1:9' }))
  assert.equal(r.status, 0, r.stderr)
  const [keys, ...rest] = JSON.parse(r.stdout)
  assert.deepEqual(keys, [JSON.stringify([NAME, saved().limit.at, 'w', 'a'])], '記「說過了」的寫法要跟 recv.mjs 一樣，換執行方式才不會再寄一次')
  assert.deepEqual(rest, [true, ['w'], Date.parse('2026-01-01T00:00:00.500Z')])
})

test('#8767 重置時間過去或超過八天不採信，一小時後再試；同一次額度用完再失敗，不算新的一次', async () => {
  for (const bad of [Math.floor(Date.now() / 1000) - 5, Math.floor(Date.now() / 1000) + 9 * 86_400]) {
    await hook('limit', bad)
    assert.equal(saved().limit.known, false)
    assert.ok(Math.abs(saved().limit.until - Date.now() - 3_600_000) < 20_000)
  }
  const { at } = saved().limit
  await hook('limit', soon())
  assert.equal(saved().limit.at, at)
})

test('#8767 report.mjs：別家或別的平台自己記；參數不對就說清楚、不改檔', async () => {
  assert.equal((await report('limit', '--login')).status, 0)
  const was = JSON.stringify(saved())
  for (const args of [['limit', '--until', '明天'], ['limit', '--as', '別人'], ['limit', '--until'], ['別的']]) {
    const r = await report(...args)
    assert.equal(r.status, 1, args.join(' '))
    assert.ok(r.stderr.trim(), args.join(' '))
  }
  assert.equal(JSON.stringify(saved()), was)
})

const RUNNERS = {
  'recv.mjs': async work => {
    const c = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env: envOf({ ASN_RELAY_ANON_KEY: 'fake-anon' }), stdio: 'ignore', windowsHide: true })
    try { return await work(async () => {}) } finally { c.kill(); await new Promise(r => c.on('close', r)) }
  },
  'poll.py': work => work(async () => { const r = await runPython([path.join(d, 'poll.py')], envOf()); assert.equal(r.status, 0, r.stdout + r.stderr) }),
}
const mine = async () => (await w.ok('list', get(phone))).members.find(m => m.id === CLD)?.agents[0]
const notices = async () => (await w.db.query('select to_agent, body, expects_reply from relay.messages where from_node = $1 and reply_to is not null order by created_at', [CLD])).rows

test('#8767 測試算重置時間的規則跟產品一樣：同一天只給時分，跨過台北午夜才加月日', () => {
  const noon = Date.UTC(2026, 11, 29, 4, 0)
  const lateNight = Date.UTC(2026, 11, 29, 15, 58)
  assert.equal(taipei(noon + 3_600_000, noon), '13:00')
  assert.equal(taipei(lateNight + 3_600_000, lateNight), '12/30 00:58')
  assert.equal(taipei(Date.UTC(2027, 0, 31, 16, 5), Date.UTC(2027, 0, 31, 15, 0)), '2/1 00:05')
})

for (const [file, start] of Object.entries(RUNNERS)) {
  test(`#8767 ${file} 對真後台：額度用完時名單標出來、寄件人只收到一次說明、主人收到通知；恢復後清掉`, { skip }, async () => {
    await w.db.exec(`delete from relay.messages where from_node = '${CLD}' or to_node = '${CLD}' or body like '%Claude 額度用完%'; update relay.nodes set inbox_hold_until = null where id = '${CLD}'; delete from relay.partners where node = '${CLD}'; delete from relay.roster where node = '${CLD}'`)
    const at = soon()
    const t0 = Date.now()
    await hook('limit', at)
    await start(async round => {
      await round()
      for (const body of ['第一件', '第二件']) await w.ok('send', post(phone, { to_node: CLD, to_agent: NAME, body, expects_reply: true }))
      await w.ok('send', post(phone, { to_node: CLD, to_agent: NAME, body: '只是告知', expects_reply: false }))
      await round(); await round()
      await until('三封都收下', () => lines('inbox.jsonl').length === 3)
      await until('說明寄出', async () => (await notices()).length)
      await sleep(600)
    })
    const told = [...new Set([taipei(at * 1000, t0), taipei(at * 1000, Date.now())])]
    const got = (await notices()).map(n => [n.body, n.expects_reply])
    assert.ok(told.some(t => JSON.stringify(got) === JSON.stringify([[`${NAME} 額度用完，約 ${t}（台北）重置；信已收到，重置後會處理。`, false]])), JSON.stringify({ got, told }))
    const paused = await mine()
    assert.equal(paused.status, 'quota')
    assert.ok(told.some(t => paused.detail === `額度用完，台北時間 ${t} 重置`), JSON.stringify({ detail: paused.detail, told }))
    const hold = (await w.db.query('select extract(epoch from inbox_hold_until)::int at from relay.nodes where id = $1', [CLD])).rows[0].at
    assert.equal(hold, at)
    assert.equal((await w.db.query("select count(*)::int n from relay.messages where body like '%：Claude 額度用完' || chr(10) || '%' and body like '%' || $1 || '（台北）重置%'", [inTaipei(at * 1000).slice(11, 16)])).rows[0].n, 1, '主人的通知')

    await hook('ok')
    const cleared = async () => (await w.db.query('select inbox_hold_until u from relay.nodes where id = $1', [CLD])).rows[0].u === null
    await start(async round => {
      await round()
      await until('後台的標記清掉', cleared)
    })
    assert.equal((await mine()).status, 'idle')
    assert.equal((await notices()).length, 1)
  })
}

test('#8767 watch.mjs：額度用完時不叫醒，恢復後把沒做完的再叫一次，做完的不叫', async () => {
  const mail = (id, ago) => fs.appendFileSync(path.join(d, 'inbox.jsonl'), JSON.stringify({ id, from_node: 'w', to_agent: NAME, expects_reply: true, body: 'x', received_at: new Date(Date.now() - ago).toISOString() }) + '\n')
  let out = ''
  const c = spawn(process.execPath, [path.join(d, 'watch.mjs')], { env: envOf(), windowsHide: true })
  c.stdout.on('data', x => (out += x))
  const heard = () => [...out.matchAll(/id=(\S+)/g)].map(m => m[1])
  try {
    mail('old-mail', 3_600_000); mail('mid-mail', 0); mail('fin-mail', 0)
    await until('先叫三封', () => heard().length === 3)
    fs.appendFileSync(path.join(d, 'done.jsonl'), JSON.stringify({ id: 'fin-mail' }) + '\n')
    await report('limit')
    mail('new-mail', 0)
    await sleep(1500)
    assert.equal(heard().length, 3, '額度用完時不叫醒')
    await report('ok')
    mail('last-mail', -1000)
    await until('恢復後再叫', () => heard().length >= 6)
    await sleep(800)
    assert.deepEqual(heard().slice(3).sort(), ['last-mai', 'mid-mail', 'new-mail'])
  } finally { c.kill() }
})

const at = name => path.join(d, name)
const script = code => runNode(['--input-type=module', '-e', `const lib = await import(${JSON.stringify(pathToFileURL(at('lib.mjs')).href)});\n${code}`], envOf())
async function fakeRelay(answers = {}) {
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
async function receiving(env, work) {
  const c = spawn(process.execPath, [at('recv.mjs')], { env: envOf({ ASN_RELAY_ANON_KEY: 'fake-anon', ...env }), stdio: 'ignore', windowsHide: true })
  try { return await work() } finally { c.kill(); await new Promise(r => c.on('close', r)) }
}
const mail = (id, to_agent, from_node = 'w') => fs.appendFileSync(at('inbox.jsonl'), JSON.stringify({ id, from_node, from_agent: 'a', to_agent, expects_reply: true, body: 'x', received_at: new Date().toISOString() }) + '\n')

const TRY_LATER = [401, 408, 429]
const failing = status => (c, all) => (all.filter(x => x.action === 'send').length === 2 ? [status, { error: 'x' }] : [200, { id: 'sent' }])
const three = async () => {
  for (const [i, node] of ['w1', 'w2', 'w3'].entries()) mail(`${i}1111111-1111-4111-8111-111111111111`, NAME, node)
  assert.equal((await runNode([at('report.mjs'), 'limit'], envOf())).status, 0)
}
for (const status of [...TRY_LATER, 404]) {
  const want = status === 404 ? ['w1', 'w2', 'w3'] : ['w1', 'w2', 'w2', 'w3']
  test(`#8767 recv.mjs 寄說明被回 ${status}：${status === 404 ? '再寄也不會成，不重寄' : '下一輪再寄，不當成說過了'}`, async () => {
    await three()
    const world = await fakeRelay({ send: failing(status) })
    try {
      await receiving({ ASN_RELAY_URL: world.url }, () => until('三位都處理完', () => lines('limit-told.jsonl').length === 3))
      assert.deepEqual(world.of('send').map(c => c.body.to_node), want)
    } finally { world.close() }
  })
  test(`#8767 poll.py 寄說明被回 ${status}：跟 recv.mjs 一樣`, async () => {
    await three()
    const world = await fakeRelay({ send: failing(status) })
    try {
      fs.writeFileSync(at('told.py'), 'import poll\nfor _ in range(3):\n    poll.tell_senders()\n')
      const r = await runPython([at('told.py')], envOf({ ASN_RELAY_URL: world.url }))
      assert.equal(r.status, 0, r.stderr)
      assert.deepEqual(world.of('send').map(c => c.body.to_node), want)
      assert.equal(lines('limit-told.jsonl').length, 3)
    } finally { world.close() }
  })
}

test('#8767 poll.py：信的寄件節點是空的或就是自己，說明寄不出去也不會整支停掉，後面的照寄，也不重撞', async () => {
  mail('11111111-1111-4111-8111-111111111111', NAME, '')
  mail('22222222-2222-4222-8222-222222222222', NAME, CLD)
  mail('33333333-3333-4333-8333-333333333333', NAME, 'w3')
  assert.equal((await runNode([at('report.mjs'), 'limit'], envOf())).status, 0)
  const world = await fakeRelay({ send: () => [200, { id: 'sent' }] })
  try {
    fs.writeFileSync(at('told.py'), 'import poll\nfor _ in range(2):\n    poll.tell_senders()\n')
    const r = await runPython([at('told.py')], envOf({ ASN_RELAY_URL: world.url }))
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(world.of('send').map(c => c.body.to_node), ['w3'])
    assert.equal(r.stderr.match(/沒有寄出/g).length, 2)
  } finally { world.close() }
})

test('#8767 鎖檔一直開不了、又看不到它：等幾秒就講出來，不會空轉', async () => {
  const r = await script(`import fsx from 'node:fs'
let tries = 0
const open = fsx.openSync
fsx.openSync = (p, ...x) => { if (String(p).endsWith('.lock')) { tries++; throw Object.assign(new Error('no'), { code: 'EPERM' }) } return open(p, ...x) }
try { lib.oneAtATime(${JSON.stringify(at('x.json'))}, () => 1) } catch (e) { console.log(e.code, tries < 2000) }`)
  assert.equal(r.stdout.trim(), 'EPERM true', r.stderr)
})
