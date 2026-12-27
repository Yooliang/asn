import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cleanEnv, install, runNode, sleep, tmp } from './_helpers.mjs'
import { realBackend } from './_real_backend.mjs'
import { linkWorld } from './_link-world.mjs'
import { closeAtEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, U2, get, phone, post, skip } from '../../../supabase/test/_retry_world.mjs'

const NAME = '小雲', MIN = 60_000
const REAL = JSON.parse(fs.readFileSync(new URL('./fixtures/claude-hook-turn-2.1.358.json', import.meta.url), 'utf8'))
const AGENT = REAL.SubagentStart.agent_id
closeAtEnd()
let d, w, url, stop, transcript
before(async () => { if (!skip) ({ w, url, stop } = await realBackend()) })
after(() => stop?.())
beforeEach(async t => {
  d = tmp(); install(d)
  transcript = path.join(d, 'talk.jsonl')
  fs.writeFileSync(transcript, '{"type":"user","message":{"role":"user","content":"做事"}}\n')
  const agents = path.join(d, 'talk', 'subagents')
  fs.mkdirSync(agents, { recursive: true })
  fs.writeFileSync(path.join(agents, `agent-${AGENT}.meta.json`), JSON.stringify(REAL.agentMeta))
  t.after(() => fs.rmSync(d, { recursive: true, force: true }))
  if (!skip) await w.db.exec(`delete from relay.perm_requests where node = '${CLD}'; delete from relay.partner_ops where node = '${CLD}'; delete from relay.partners where node = '${CLD}'; delete from relay.roster where node = '${CLD}'; delete from relay.asn_presence where node = '${CLD}'`)
})

const envOf = extra => cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: NAME, ASN_CLOUD_ENGINE: 'claude', ASN_RELAY_ID: CLD, ASN_RELAY_KEY: 'key-cloud', ASN_RECV_POLL_MS: '200', ASN_RELAY_URL: url, ...extra })
const until = async (what, check) => { for (let i = 0; i < 150; i++) { const got = await check(); if (got) return got; await sleep(100) } assert.fail(`等不到：${what}`) }
function hook(input) {
  const c = spawn(process.execPath, [path.join(d, 'claude-hook.mjs')], { env: envOf(), windowsHide: true })
  let out = ''
  c.stdout.on('data', x => (out += x)); c.stdin.end(JSON.stringify({ ...input, ...(input.transcript_path ? { transcript_path: transcript } : {}) }))
  return { child: c, done: new Promise(ok => c.on('close', () => ok(out ? JSON.parse(out).hookSpecificOutput : null))) }
}
const say = input => hook(input).done
const listed = async () => (await runNode(['--input-type=module', '-e', `const m = await import(${JSON.stringify(path.join(d, 'report-data.mjs'))}); console.log(JSON.stringify(m.rosterFields(${JSON.stringify(NAME)})))`], envOf()))
const row = async () => { const r = await listed(); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout) }
const older = minutes => {
  const at = Date.now() - minutes * MIN
  fs.utimesSync(transcript, at / 1000, at / 1000)
  for (const n of fs.readdirSync(path.join(d, 'talk', 'subagents'))) fs.utimesSync(path.join(d, 'talk', 'subagents', n), at / 1000, at / 1000)
  const file = path.join(d, 'doing', encodeURIComponent(NAME), 'turn.json')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), at }))
  return at
}
const pending = async () => (await w.ok('perm_req_list', get(phone))).requests.find(r => r.node === CLD)
const press = (q, n, who = phone) => w.call('perm_req_decide', post(who, { id: q.id, choice_n: n, hash: q.body_hash }))
const statusOf = async id => (await w.db.query('select status from relay.perm_requests where id = $1', [id])).rows[0].status

test('做事時名單寫忙碌；十分鐘沒有新進度就寫可能停住了並帶時間，一有動靜就收掉；做完、被中斷都不算忙', async () => {
  assert.deepEqual(await row(), {})
  await say(REAL.UserPromptSubmit)
  assert.deepEqual(await row(), { status: 'busy' })
  older(9)
  assert.deepEqual(await row(), { status: 'busy' }, '還沒過十分鐘')
  const at = older(11), stuck = await row()
  assert.deepEqual([stuck.status, stuck.state_source, Math.abs(stuck.progress_at - at) < 1000], ['busy', 'claude-plugin', true])
  assert.match(stuck.detail, /^可能停住了，(\d+\/\d+ )?\d\d:\d\d 之後沒有新進度$/)
  fs.writeFileSync(path.join(d, 'talk', 'subagents', `agent-${AGENT}.jsonl`), '{}\n')
  assert.deepEqual(await row(), { status: 'busy' }, '子代理有動靜也算進度')
  fs.appendFileSync(transcript, '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}\n')
  assert.deepEqual(await row(), {}, '按了中斷，Claude 不會叫 Stop 掛勾')
  await say(REAL.UserPromptSubmit)
  await say({ ...REAL.Stop, prompt_id: '00000000-0000-4000-8000-000000000001' })
  fs.appendFileSync(transcript, '{"type":"assistant","message":{"role":"assistant","content":[]}}\n')
  assert.equal((await row()).status, 'busy', '上一輪收尾慢了，不能把新的一輪收掉')
  await say(REAL.Stop)
  assert.equal((await row()).status, undefined)
})

test('詳情列得出正在跑的子代理：名稱、種類、開始時間；做完就不列，漏收結束也會在下一輪對掉', { skip }, async () => {
  await w.ok('roster', { as: 'key-cloud', body: { agents: [{ name: NAME, status: 'idle', engine: 'claude' }] } })
  const child = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env: envOf({ ASN_RELAY_ANON_KEY: 'fake-anon' }), stdio: 'ignore', windowsHide: true })
  try {
    const partner = await until('上線', async () => (await w.ok('launchers', get(phone))).machines.find(m => m.node === CLD)?.caps?.partner_ops && (await w.ok('list', get(phone))).members.find(m => m.id === CLD)?.agents?.[0]?.partner_id)
    const info = async () => {
      const { body } = await w.call('partner_op', post(phone, { node: CLD, partner_id: partner, op: 'info' }))
      return (await until('詳情回來', async () => { const [op] = (await w.ok('partner_ops', get(phone, { ids: body.id }))).ops; return op.status === 'ok' && op })).result
    }
    await say(REAL.SubagentStart)
    const [one, ...rest] = (await info()).subagents
    assert.deepEqual([rest.length, one.id, one.kind, one.description, Math.abs(Date.now() - one.started_at) < MIN], [0, AGENT, 'general-purpose', '查程式', true])
    await say(REAL.Stop)
    assert.equal((await info()).subagents.length, 1, '背景還在跑')
    await say({ ...REAL.Stop, background_tasks: [] })
    assert.equal((await info()).subagents, undefined)
    await say(REAL.SubagentStart); await say(REAL.SubagentStop)
    assert.equal((await info()).subagents, undefined)
  } finally { child.kill(); await new Promise(r => child.on('close', r)) }
})

test('Claude 要用工具前先問：手機看得到完整內容，同意才放行、拒絕就擋下；等的時候名單寫等你同意', { skip }, async () => {
  await w.ok('roster', { as: 'key-cloud', body: { agents: [{ name: NAME, status: 'idle', engine: 'claude' }] } })
  for (const [n, want] of [[1, { behavior: 'allow' }], [2, { behavior: 'deny', message: '主人在 ASN 按了拒絕。不要換別的方法做同一件事，先問清楚。' }]]) {
    const asked = hook(REAL.PermissionRequest)
    const q = await until('手機看到', pending)
    assert.deepEqual([q.window_name, q.complete, q.prompt_text], [NAME, true, `想用 Bash\ncommand：${REAL.PermissionRequest.tool_input.command}\ndescription：建一個檔`])
    assert.deepEqual(q.options_full.map(o => [o.n, o.kind]), [[1, 'allow_once'], [2, 'deny']])
    assert.deepEqual(q.risk, { codes: [], uncertain: true }, '看不出風險就照實說，畫面會要人按住')
    assert.deepEqual(await row(), { status: 'waiting', detail: '等你同意或回答' })
    assert.notEqual((await press(q, n, { as: 'key-guest', user: U2 })).status, 200, '別人按不到')
    assert.notEqual((await press(q, n, { as: 'key-phone' })).status, 200, '沒有本人簽章按不到')
    assert.equal((await press(q, n)).status, 200)
    assert.deepEqual(await asked.done, { hookEventName: 'PermissionRequest', decision: want })
    assert.equal(await statusOf(q.id), 'done')
    assert.deepEqual(await row(), {})
  }
})

test('沒有人回答就不替主人決定：在那邊先答了、或請求過期，掛勾什麼都不回，手機上的框也收掉', { skip }, async () => {
  const first = hook(REAL.PermissionRequest)
  const q = await until('手機看到', pending)
  first.child.kill('SIGTERM')
  assert.equal(await first.done, null)
  assert.equal(await statusOf(q.id), 'cancelled')
  const second = hook(REAL.PermissionRequest)
  const late = await until('手機看到', pending)
  await w.db.exec(`update relay.perm_requests set expires_at = now() - interval '1 second' where id = '${late.id}'`)
  assert.equal(await second.done, null)
  assert.notEqual((await press(late, 1)).status, 200)
  const third = hook(REAL.PermissionRequest)
  const other = await until('手機看到', pending)
  fs.mkdirSync(path.join(d, 'answers'), { recursive: true })
  fs.writeFileSync(path.join(d, 'answers', `${other.id}.json`), JSON.stringify({ choice: 1, hash: 'f'.repeat(64) }))
  assert.equal(await third.done, null, '回答的不是這一次問的內容，不照做')
})

test('Claude 問選擇題：選項搬到手機，選了就照原題回答；選「自己打字」就留給原本的畫面', { skip }, async () => {
  const input = { questions: [{ question: '要哪一種？', header: '種類', multiSelect: false, options: [{ label: '紅', description: '紅色' }, { label: '藍', description: '藍色' }] }] }
  for (const [n, want] of [[2, { behavior: 'allow', updatedInput: { ...input, answers: { '要哪一種？': '藍' } } }], [3, null]]) {
    const asked = hook({ ...REAL.PermissionRequest, tool_name: 'AskUserQuestion', tool_input: input })
    const q = await until('手機看到', pending)
    assert.deepEqual(q.options.map(o => o.label), ['紅', '藍', '都不是，我自己打字回'])
    await press(q, n)
    assert.deepEqual((await asked.done)?.decision ?? null, want)
  }
  assert.equal(await say({ ...REAL.PermissionRequest, tool_name: 'AskUserQuestion', tool_input: { questions: [{ ...input.questions[0], multiSelect: true }] } }), null, '複選題搬不過去，不亂問')
})

async function rename(from, to) {
  const r = await runNode(['--input-type=module', '-e', `const at = ${JSON.stringify(d)}; const { saveName } = await import(at + '/lib.mjs'); const { moveDoing } = await import(at + '/doing.mjs'); saveName(0, ${JSON.stringify(to)}); moveDoing(${JSON.stringify(from)}, ${JSON.stringify(to)})`], envOf())
  assert.equal(r.status, 0, r.stderr)
}

test('等主人回答時被改名：下一題用新名字問，答完就不再寫等你同意', { skip }, async () => {
  const q = n => ({ question: `第${n}題？`, header: '題', multiSelect: false, options: [{ label: '甲', description: '' }, { label: '乙', description: '' }] })
  const asked = hook({ ...REAL.PermissionRequest, tool_name: 'AskUserQuestion', tool_input: { questions: [q(1), q(2)] } })
  const first = await until('第一題', pending)
  assert.equal(first.window_name, NAME)
  await rename(NAME, '小雲二號')
  assert.equal((await press(first, 1)).status, 200)
  const second = await until('第二題', async () => { const r = await pending(); return r && r.id !== first.id && r })
  assert.equal(second.window_name, '小雲二號')
  await rename('小雲二號', '小雲三號')
  assert.equal((await press(second, 2)).status, 200)
  assert.deepEqual((await asked.done).decision.updatedInput.answers, { '第1題？': '甲', '第2題？': '乙' })
  assert.deepEqual(fs.readdirSync(path.join(d, 'doing', encodeURIComponent('小雲三號'))), [])
})

test('額度用完、還在找重置時間時被改名：記在新名字下', async () => {
  const failed = hook({ ...REAL.UserPromptSubmit, hook_event_name: 'StopFailure', error: 'rate_limit' })
  await sleep(900)
  await rename(NAME, '小雲二號')
  await failed.done
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(d, 'report.json'), 'utf8'))), ['小雲二號'])
})

test('別家用 ask.mjs 問：印出選了哪一項；內容太長標明不完整；沒回答結束碼不是 0', { skip }, async () => {
  const ask = (...args) => runNode([path.join(d, 'ask.mjs'), ...args], envOf())
  const long = ask('--text', '長'.repeat(16_001), '--yes', '可以', '--no', '不要')
  const q = await until('手機看到', pending)
  assert.deepEqual([q.complete, q.prompt_text.length, q.full_len], [false, 16_000, 16_001])
  await press(q, 2)
  const r = await long
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'picked 2 不要'])
  const none = ask('--text', '刪掉嗎', '--yes', '可以', '--no', '不要')
  const late = await until('手機看到', pending)
  await w.db.exec(`update relay.perm_requests set expires_at = now() - interval '1 second' where id = '${late.id}'`)
  assert.deepEqual([(await none).status, (await none).stdout], [3, ''])
  assert.equal((await ask('--text', '只有一個選項', '--yes', '可以')).status, 1)
})

test('額度：狀態列交來的數字記下來，回報到主人的帳號卡', { skip }, async () => {
  const until5 = Math.floor(Date.now() / 1000) + 3600
  await say({ model: { id: 'm' }, rate_limits: { five_hour: { used_percentage: 23.5, resets_at: until5 }, seven_day: { used_percentage: 41, resets_at: until5 + 86_400 } } })
  const child = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env: envOf({ ASN_RELAY_ANON_KEY: 'fake-anon', ASN_CLOUD_VENDOR: 'claude', ASN_CLOUD_ACCOUNT: 'cloud@x.y' }), stdio: 'ignore', windowsHide: true })
  try {
    const saved = await until('帳號卡有數字', async () => (await w.db.query("select windows from relay.asn_user_accounts where account = 'cloud@x.y'")).rows[0]?.windows)
    assert.deepEqual(saved.map(x => [x.name, x.left_pct]).sort(), [['five_hour', 77], ['weekly', 59]])
  } finally { child.kill(); await new Promise(r => child.on('close', r)) }
  const bad = await runNode([path.join(d, 'report.mjs'), 'quota', '--weekly-used', '140'], envOf())
  assert.equal(bad.status, 1)
  const by = await runNode([path.join(d, 'report.mjs'), 'quota', '--weekly-used', '12'], envOf())
  assert.equal(by.status, 0, by.stderr)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'report.json'), 'utf8'))[NAME].quota.map(q => [q.window, q.left_pct]), [['weekly', 88]])
})

test('主人按下去時門鈴一響就去拿，不等下一次輪詢', async () => {
  const world = await linkWorld({ bell: true })
  try {
    await world.until(() => world.bells.length > 0, '門鈴接上')
    await world.quiet()
    const before = world.count('perm_req_take')
    world.ring({ kind: 'perm_req' })
    await world.until(() => world.count('perm_req_take') === before + 1, '去拿回答')
  } finally { await world.close() }
})
