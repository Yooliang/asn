import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cleanEnv, install, runNode, sleep, tmp } from './_helpers.mjs'
import { realBackend } from './_real_backend.mjs'
import { closeAtEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, get, phone, post, skip } from '../../../supabase/test/_retry_world.mjs'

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
  if (!skip) await w.db.exec(`delete from relay.partner_ops where node = '${CLD}'; delete from relay.partners where node = '${CLD}'; delete from relay.roster where node = '${CLD}'; delete from relay.asn_presence where node = '${CLD}'`)
})

const envOf = extra => cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: NAME, ASN_CLOUD_ENGINE: 'claude', ASN_RELAY_ID: CLD, ASN_RELAY_KEY: 'key-cloud', ASN_RECV_POLL_MS: '200', ASN_RELAY_URL: url, ...extra })
const until = async (what, check) => { for (let i = 0; i < 150; i++) { const got = await check(); if (got) return got; await sleep(100) } assert.fail(`等不到：${what}`) }
const say = input => new Promise(done => {
  const c = spawn(process.execPath, [path.join(d, 'claude-hook.mjs')], { env: envOf(), windowsHide: true })
  c.on('close', done); c.stdin.end(JSON.stringify({ ...input, ...(input.transcript_path ? { transcript_path: transcript } : {}) }))
})
async function row(said = { status: 'idle' }, name = NAME) {
  const r = await runNode(['--input-type=module', '-e', `const m = await import(${JSON.stringify(path.join(d, 'report-data.mjs'))}); console.log(JSON.stringify(m.rosterFields(${JSON.stringify(name)}, ${JSON.stringify(said)})))`], envOf())
  assert.equal(r.status, 0, r.stderr)
  const { status, detail } = JSON.parse(r.stdout)
  return detail ? [status, detail] : status
}
const turnFile = () => path.join(d, 'doing', encodeURIComponent(NAME), 'turn.json')
const older = minutes => {
  const at = Date.now() - minutes * MIN, dir = path.join(d, 'talk', 'subagents')
  for (const file of [transcript, ...fs.readdirSync(dir).map(n => path.join(dir, n))]) fs.utimesSync(file, at / 1000, at / 1000)
  fs.writeFileSync(turnFile(), JSON.stringify({ ...JSON.parse(fs.readFileSync(turnFile(), 'utf8')), at }))
}

test('做事時名單寫忙碌，做完就收掉；被中斷、六小時沒動靜都不再算忙；不寫可能停住了', async () => {
  assert.equal(await row(), 'idle')
  await say(REAL.UserPromptSubmit)
  assert.equal(await row(), 'busy')
  older(5 * 60)
  assert.equal(await row(), 'busy', '忙很久也只寫忙碌')
  older(6 * 60 + 1)
  assert.equal(await row(), 'idle')
  fs.writeFileSync(path.join(d, 'talk', 'subagents', `agent-${AGENT}.jsonl`), '{}\n')
  assert.equal(await row(), 'busy', '子代理有動靜也算')
  fs.appendFileSync(transcript, '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}\n')
  assert.equal(await row(), 'idle', '按了中斷，Claude 不會叫 Stop 掛勾')
  await say(REAL.UserPromptSubmit)
  await say({ ...REAL.Stop, prompt_id: '00000000-0000-4000-8000-000000000001' })
  fs.appendFileSync(transcript, '{"type":"assistant","message":{"role":"assistant","content":[]}}\n')
  assert.equal(await row(), 'busy', '上一輪收尾慢了，不能把新的一輪收掉')
  await say(REAL.Stop)
  assert.equal(await row(), 'idle')
})

test('自己寫的「等人回答」和說明照舊；額度用完排在忙碌前面；改名後忙碌跟著走', async () => {
  await say(REAL.UserPromptSubmit)
  assert.deepEqual(await row({ status: 'waiting', detail: '等你選' }), ['waiting', '等你選'])
  assert.deepEqual(await row({ status: 'busy', detail: '審查 PR' }), ['busy', '審查 PR'])
  const r = await runNode(['--input-type=module', '-e', `const { moveDoing } = await import(${JSON.stringify(path.join(d, 'doing.mjs'))}); moveDoing(${JSON.stringify(NAME)}, '小雨')`], envOf())
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual([await row(), await row(undefined, '小雨')], ['idle', 'busy'])
  await say(REAL.UserPromptSubmit)
  assert.equal((await runNode([path.join(d, 'report.mjs'), 'limit'], envOf())).status, 0)
  assert.deepEqual(await row(), ['quota', '額度用完'])
})

test('詳情列得出正在跑的子代理：名稱、種類、開始時間；做完就不列，漏收結束也會在下一輪對掉；太多件時裝得下幾件就給幾件', { skip }, async () => {
  const child = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env: envOf({ ASN_RELAY_ANON_KEY: 'fake-anon' }), stdio: 'ignore', windowsHide: true })
  try {
    const partner = await until('上線', async () => (await w.ok('launchers', get(phone))).machines.find(m => m.node === CLD)?.caps?.partner_ops && (await w.ok('list', get(phone))).members.find(m => m.id === CLD)?.agents?.[0]?.partner_id)
    const info = async () => {
      const { body } = await w.call('partner_op', post(phone, { node: CLD, partner_id: partner, op: 'info' }))
      return (await until('詳情回來', async () => { const [op] = (await w.ok('partner_ops', get(phone, { ids: body.id }))).ops; return op.status === 'ok' && op })).result
    }
    await say(REAL.UserPromptSubmit)
    await say(REAL.SubagentStart)
    const { status, subagents: [one, ...rest] } = await info()
    assert.deepEqual([status, rest.length, one.id, one.kind, one.description, Math.abs(Date.now() - one.started_at) < MIN], ['busy', 0, AGENT, 'general-purpose', '查程式', true])
    await say(REAL.Stop)
    assert.equal((await info()).subagents.length, 1, '背景還在跑')
    await say({ ...REAL.Stop, background_tasks: [] })
    assert.equal((await info()).subagents, undefined)
    await say(REAL.SubagentStart); await say(REAL.SubagentStop)
    assert.equal((await info()).subagents, undefined)
    const dir = path.join(d, 'doing', encodeURIComponent(NAME))
    for (let i = 0; i < 30; i++) {
      fs.writeFileSync(path.join(dir, `agent-a${i}.json`), JSON.stringify({ id: `a${i}`, kind: 'general-purpose', transcript, at: Date.now() - 1000 + i }))
      fs.writeFileSync(path.join(d, 'talk', 'subagents', `agent-a${i}.meta.json`), JSON.stringify({ description: '查'.repeat(200) }))
    }
    const many = (await info()).subagents
    assert.ok(many.length > 3 && many.length < 20, String(many.length))
    assert.equal(many[0].id, 'a0')
  } finally { child.kill(); await new Promise(r => child.on('close', r)) }
})
