import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { cleanEnv, install, pollSource, runNode, runPython, sleep, tmp } from './_helpers.mjs'
import { fakeRelay } from './_fake-relay.mjs'
import { realBackend } from './_real_backend.mjs'
import { closeAtEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, get, phone, post, skip } from '../../../supabase/test/_retry_world.mjs'

const NAME = '小雲'
const REAL = JSON.parse(fs.readFileSync(new URL('./fixtures/claude-hook-2.1.358.json', import.meta.url), 'utf8'))
closeAtEnd()
let d, w, url, stop
before(async () => { if (!skip) ({ w, url, stop } = await realBackend()) })
after(() => stop?.())
beforeEach(async t => {
  d = tmp()
  install(d)
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
  t.after(() => fs.rmSync(d, { recursive: true, force: true }))
  if (!skip) await w.db.exec(`delete from relay.partner_ops where node = '${CLD}'; delete from relay.partners where node = '${CLD}'; delete from relay.roster where node = '${CLD}'; delete from relay.asn_presence where node = '${CLD}'`)
})

const envOf = extra => cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: NAME, ASN_CLOUD_ENGINE: 'claude', ASN_RELAY_ID: CLD, ASN_RELAY_KEY: 'key-cloud', ASN_RECV_POLL_MS: '200', PYTHONIOENCODING: 'utf-8', ASN_RELAY_URL: url, ...extra })
const saved = () => JSON.parse(fs.readFileSync(path.join(d, 'report.json'), 'utf8'))[NAME]
const report = (...args) => runNode([path.join(d, 'report.mjs'), ...args], envOf())
const until = async (what, check) => { for (let i = 0; i < 150; i++) { const got = await check(); if (got) return got; await sleep(100) } assert.fail(`等不到：${what}`) }
const feed = input => new Promise(done => {
  const c = spawn(process.execPath, [path.join(d, 'claude-hook.mjs')], { env: envOf(), windowsHide: true })
  c.on('close', done); c.stdin.end(JSON.stringify(input))
})
function hook(kind, more = []) {
  const file = path.join(d, 'transcript.jsonl')
  fs.writeFileSync(file, [...REAL[kind].transcript, ...more].map(r => JSON.stringify(r)).join('\n') + '\n')
  return feed({ ...REAL[kind].hook, transcript_path: file })
}
const RUNNERS = {
  'recv.mjs': async (work, extra) => {
    const c = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env: envOf({ ASN_RELAY_ANON_KEY: 'fake-anon', ...extra }), stdio: 'ignore', windowsHide: true })
    try { return await work(async () => {}) } finally { c.kill(); await new Promise(r => c.on('close', r)) }
  },
  'poll.py': (work, extra) => work(async () => { const r = await runPython([path.join(d, 'poll.py')], envOf(extra)); assert.equal(r.status, 0, r.stdout + r.stderr) }),
}
function fastTicks() {
  const fast = path.join(d, 'fast.mjs')
  fs.writeFileSync(fast, 'const real = setInterval\nglobalThis.setInterval = (run, ms, ...more) => real(run, ms === 60_000 ? 200 : ms, ...more)\n')
  return fast
}
const mine = async () => (await w.ok('list', get(phone))).members.find(m => m.id === CLD)?.agents[0]

test('Claude Code 2.1.358 真的交出來的內容：做完一輪記下型號、資料夾、開始時間、上下文與累積用量；失敗的那一輪不洗掉', async () => {
  await hook('ok')
  const { model, context_used, context_limit, cwd, started_at, usage } = saved()
  assert.deepEqual([model, context_used, context_limit], ['claude-opus-5-6', 6500, 1_000_000])
  assert.deepEqual([cwd, started_at], [REAL.ok.hook.cwd, Date.parse(REAL.ok.transcript.find(r => r.timestamp).timestamp)])
  assert.deepEqual({ ...usage, at: 0 }, { session_id: REAL.ok.hook.session_id, new_tokens: 1500, output_tokens: 7, cache_read_tokens: 5000, sub_tokens: 0, compact: 0, at: 0 })
  await hook('limit')
  assert.equal(saved().usage.new_tokens, 1500)
  assert.equal(saved().model, 'claude-opus-5-6')
})

test('累積用量：同一則回覆寫成好幾行只算一次，子代理另外算，收拾過幾次也記', async () => {
  const said = REAL.ok.transcript.findLast(r => r.type === 'assistant' && r.message?.usage)
  const again = { ...said, uuid: 'again' }, side = { ...said, uuid: 'side', isSidechain: true, message: { ...said.message, id: 'msg_side' } }
  const empty = { type: 'assistant', uuid: 'empty', message: { id: 'msg_empty', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }
  const dir = path.join(d, 'transcript', 'subagents')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'agent-a1.jsonl'), JSON.stringify({ type: 'assistant', message: { id: 'msg_sub', usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 999, output_tokens: 3 } } }) + '\n')
  await hook('ok', [again, side, { type: 'system', subtype: 'compact_boundary' }, empty])
  assert.equal(saved().context_used, 6500, 'Claude Code 自己補的那一行沒有用量，不當成 0')
  const { new_tokens, output_tokens, cache_read_tokens, sub_tokens, compact } = saved().usage
  assert.deepEqual([new_tokens, output_tokens, cache_read_tokens, sub_tokens, compact], [1500, 7, 5000, 33, 1])
})

test('report.mjs：別家自己填；參數不對就說清楚、不改檔', async () => {
  assert.equal((await report('usage', '--model', 'gpt-x', '--context-used', '50', '--context-limit', '200', '--session', 'abcdefgh', '--new', '9', '--output', '8', '--cache-read', '7')).status, 0)
  assert.deepEqual({ ...saved().usage, at: 0 }, { session_id: 'abcdefgh', new_tokens: 9, output_tokens: 8, cache_read_tokens: 7, sub_tokens: 0, compact_none: true, at: 0 })
  assert.equal((await report('quota', '--weekly-used', '12')).status, 0)
  assert.deepEqual(saved().quota.map(q => [q.window, q.left_pct]), [['weekly', 88]])
  assert.equal((await report('quota', '--five-hour-used', '30')).status, 0)
  assert.deepEqual(saved().quota.map(q => [q.window, q.left_pct]), [['weekly', 88], ['five_hour', 70]], '只給一個，另一個留著')
  const was = JSON.stringify(saved())
  for (const args of [['usage', '--context-used', '很多'], ['usage', '--session', 'abcdefgh', '--new', '1'], ['usage', '--session', '短', '--new', '1', '--output', '1', '--cache-read', '1'], ['usage', '--started', '昨天'], ['usage', '--new', '5', '--output', '6', '--cache-read', '7'], ['usage'], ['usage', '--as', NAME], ['quota'], ['quota', '--weekly-used', '140'], ['usage', '--as', '別人']]) {
    const r = await report(...args)
    assert.equal(r.status, 1, args.join(' '))
    assert.ok(r.stderr.trim(), args.join(' '))
  }
  assert.equal(JSON.stringify(saved()), was)
})

test('名單：不知道上限就只寫用了多少，不寫百分比', async () => {
  assert.equal((await report('usage', '--context-used', '50')).status, 0)
  const relay = await fakeRelay({ partner_claim: () => [200, { partner_id: 'p_one' }] })
  try {
    await RUNNERS['recv.mjs'](() => until('名單', () => relay.of('roster').length), { ASN_RELAY_URL: relay.url })
    const [row] = relay.of('roster')[0].body.agents
    assert.deepEqual([row.context_used, 'context_limit' in row, 'context_pct' in row], [50, false, false])
  } finally { relay.close() }
})

test('額度：住好幾位時送最新讀到的那份，沒變不會每一輪都送', async () => {
  const env = envOf({ ASN_CLOUD_NAMES: '小雲,小雨' })
  for (const [name, used] of [['小雨', '34'], ['小雲', '12']]) assert.equal((await runNode([path.join(d, 'report.mjs'), 'quota', '--as', name, '--weekly-used', used], env)).status, 0)
  const relay = await fakeRelay({ partner_claim: () => [200, { partner_id: 'p_one' }] })
  try {
    await RUNNERS['recv.mjs'](() => until('名單送了四次', () => relay.of('roster').length >= 4), { ASN_CLOUD_NAMES: '小雲,小雨', ASN_RELAY_URL: relay.url, ASN_CLOUD_VENDOR: 'claude', ASN_CLOUD_ACCOUNT: 'cloud@x.y', NODE_OPTIONS: `--import=${pathToFileURL(fastTicks())}` })
    assert.deepEqual(relay.of('acct_report').map(c => c.body.accounts[0].windows.map(w => w.left_pct)), [[88]])
  } finally { relay.close() }
})

for (const [file, start] of Object.entries(RUNNERS)) {
  test(`${file} 對真後台：名單有型號、上下文與累積用量，詳情再加資料夾和開始時間；改名後都還在，數字沒變不重送`, { skip }, async () => {
    await hook('ok')
    const started = saved().started_at
    const rows = async () => (await w.db.query('select to_jsonb(s) kept from relay.partner_sessions s where partner_id = $1', [(await mine()).partner_id])).rows
    await start(async round => {
      await round(); await round()
      const row = await until('用量進名單', async () => { const m = await mine(); return m?.usage?.here === 1507 && m })
      assert.deepEqual([row.status, row.model, row.context_used, row.context_limit, row.context_pct], ['idle', 'claude-opus-5-6', 6500, 1_000_000, 1])
      assert.deepEqual([row.usage.total, row.usage.cache_read], [1507, 5000])
      const op = async (what, more) => {
        const { status, body } = await w.call('partner_op', post(phone, { node: CLD, partner_id: row.partner_id, op: what, ...more }))
        assert.equal(status, 200, JSON.stringify(body))
        await round()
        return await until(what, async () => { const r = (await w.ok('partner_ops', get(phone, { ids: body.id }))).ops[0]; return !['pending', 'taken'].includes(r.status) && r })
      }
      assert.deepEqual((await op('info')).result, { kind: 'cloud', engine: 'claude', status: 'idle', model: 'claude-opus-5-6', cwd: REAL.ok.hook.cwd, started_at: started, context: { used: 6500, limit: 1_000_000 } })
      const sent = await rows()
      assert.equal((await op('rename', { new_name: '小雨' })).status, 'ok')
      await round(); await sleep(600)
      const after = await mine()
      assert.deepEqual([after.name, after.model, after.context_used, after.usage.total, after.partner_id], ['小雨', 'claude-opus-5-6', 6500, 1507, row.partner_id])
      assert.deepEqual(await rows(), sent, '數字沒變')
    })
  })
}

test('額度：狀態列交來的數字記下來，回報到主人的帳號卡', { skip }, async () => {
  const soon = Math.floor(Date.now() / 1000) + 3600
  await feed({ model: { id: 'm' }, rate_limits: { five_hour: { used_percentage: 23.5, resets_at: soon }, seven_day: { used_percentage: 41, resets_at: soon + 86_400 } } })
  const card = async () => (await w.db.query("select windows from relay.asn_user_accounts where account = 'cloud@x.y'")).rows[0]?.windows
  await RUNNERS['recv.mjs'](async () => {
    const windows = await until('帳號卡有數字', card)
    assert.deepEqual(windows.map(x => [x.name, x.left_pct]).sort(), [['five_hour', 77], ['weekly', 59]])
  }, { ASN_CLOUD_VENDOR: 'claude', ASN_CLOUD_ACCOUNT: 'cloud@x.y' })
})

test('recv.mjs：名單每一輪都送，累積用量沒變就不重送；沒寫是哪個帳號，額度就不送', async () => {
  await hook('ok')
  await report('quota', '--weekly-used', '12')
  const relay = await fakeRelay({ partner_claim: () => [200, { partner_id: 'p_one' }] })
  try {
    await RUNNERS['recv.mjs'](() => until('名單送了四次', () => relay.of('roster').length >= 4), { ASN_RELAY_URL: relay.url, ASN_CLOUD_VENDOR: 'claude', NODE_OPTIONS: `--import=${pathToFileURL(fastTicks())}` })
    assert.equal(relay.of('partner_sync').filter(c => c.body.usage).length, 1)
    assert.equal(relay.of('acct_report').length, 0)
  } finally { relay.close() }
})

test('recv.mjs：上一輪的用量還沒送完，下一輪不再送同一份；沒送成的下一輪再送', async () => {
  await hook('ok')
  let tries = 0
  const slowThenFail = async ({ body }) => {
    if (!body.usage) return [200, {}]
    const first = ++tries === 1
    await sleep(900)
    return first ? [500, { error: 'server_error' }] : [200, {}]
  }
  const relay = await fakeRelay({ partner_claim: () => [200, { partner_id: 'p_one' }], partner_sync: slowThenFail })
  const rounds = () => relay.of('roster').length
  try {
    await RUNNERS['recv.mjs'](async () => {
      await until('第一次送出', () => tries === 1)
      const before = rounds()
      await until('還沒送完就又過了兩輪', () => rounds() >= before + 2)
      assert.equal(tries, 1, '同一份還在路上，不重送')
      await until('失敗後再送一次', () => tries === 2)
      const again = rounds()
      await until('又過了六輪', () => rounds() >= again + 6)
      assert.equal(tries, 2, '送成了就不再送')
    }, { ASN_RELAY_URL: relay.url, NODE_OPTIONS: `--import=${pathToFileURL(fastTicks())}` })
  } finally { relay.close() }
})

test('poll.py：累積用量沒變，下一輪不重送；變了才再送', async () => {
  await hook('ok')
  const relay = await fakeRelay({ whoami: () => [200, { node: CLD }], room_list: () => [200, { rooms: [] }], partner_claim: () => [200, { partner_id: 'p_one' }] })
  const sent = () => relay.of('partner_sync').filter(c => c.body.usage).length
  try {
    await RUNNERS['poll.py'](async round => {
      await round(); await round()
      assert.equal(sent(), 1)
      await hook('ok')
      await round()
      assert.equal(sent(), 1, '同樣的數字再記一次，不算變了')
      await report('usage', '--session', 'abcdefgh', '--new', '9', '--output', '8', '--cache-read', '7')
      await round()
      assert.equal(sent(), 2)
    }, { ASN_RELAY_URL: relay.url })
  } finally { relay.close() }
})
