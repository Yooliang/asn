import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cleanEnv, install, sleep, tmp } from './_helpers.mjs'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, skip, world } from '../../../supabase/test/_retry_world.mjs'

const NAME = '小寇'
const REAL = JSON.parse(fs.readFileSync(new URL('./fixtures/codex-hook-0.180.0.json', import.meta.url), 'utf8'))
const EMAIL = 'codex@example.com'
closeAtEnd()
let d, w, server, asked

const envOf = extra => cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: NAME, ASN_RELAY_ID: CLD, ASN_RELAY_KEY: 'key-cloud', ASN_CLOUD_VENDOR: 'codex', ASN_CLOUD_ACCOUNT: EMAIL, ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ...extra })
const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(d, 'report.json'), 'utf8'))[NAME] } catch { return undefined } }
const logged = () => { try { return fs.readFileSync(path.join(d, 'hook.log'), 'utf8') } catch { return '' } }
const put = rows => fs.appendFileSync(path.join(d, 'rollout.jsonl'), rows.map(r => JSON.stringify(r) + '\n').join(''))
const real = kind => structuredClone(REAL[kind])

function start(hook, extra) {
  const c = spawn(process.execPath, [path.join(d, 'codex-hook.mjs')], { env: envOf(extra), windowsHide: true })
  const done = new Promise(ok => c.on('close', ok))
  c.stdin.end(JSON.stringify({ ...hook, transcript_path: path.join(d, 'rollout.jsonl') }))
  return done
}
async function turn(kind, edit = () => {}, extra) {
  const { hook, rollout } = real(kind)
  edit(rollout)
  fs.rmSync(path.join(d, 'rollout.jsonl'), { force: true })
  put(rollout)
  await start(hook, extra)
}
const limitsOf = rows => rows.find(r => r.payload.rate_limits).payload.rate_limits
const soon = () => Math.floor(Date.now() / 1000) + 7200

before(async () => {
  if (!skip) { w = await world(); keepUntilEnd(w.db) }
  server = http.createServer(async (req, res) => {
    const parts = []
    for await (const p of req) parts.push(p)
    const body = Buffer.concat(parts).toString('utf8')
    asked.push(JSON.parse(body))
    const r = w ? await w.handle(new Request('http://relay.test/relay' + new URL(req.url, 'http://x').search, { method: req.method, headers: { 'x-relay-key': req.headers['x-relay-key'], 'content-type': 'application/json' }, body })) : new Response('{"ok":true}')
    res.writeHead(r.status, { 'content-type': 'application/json', connection: 'close' })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
})
after(() => { server.closeAllConnections(); server.close() })
beforeEach(t => {
  d = tmp(); asked = []
  install(d)
  t.after(() => fs.rmSync(d, { recursive: true, force: true }))
})

test('#1917 Codex 0.180.0 真的對話檔：做完一輪記下型號、上下文與累積用量；額度用完、登入失效各記對；下一輪成功就解除', async () => {
  await turn('ok')
  const { model, context_used, context_limit, usage } = saved()
  assert.deepEqual([model, context_used, context_limit], ['gpt-6-luna', 100, 258_400])
  assert.deepEqual({ ...usage, at: 0 }, { session_id: REAL.ok.hook.session_id, new_tokens: 100, output_tokens: 5, cache_read_tokens: 0, sub_tokens: 0, compact: 0, at: 0 })
  const at = soon()
  await turn('limit', rows => { limitsOf(rows).primary.resets_at = at; limitsOf(rows).secondary.resets_at = at + 86_400 })
  assert.deepEqual([saved().limit.until, saved().limit.known, saved().limit.login], [at * 1000, true, false], '只看用完的那一窗')
  assert.equal(saved().usage.new_tokens, 100, '失敗的那一輪不把用量洗掉')
  await turn('login')
  assert.equal(saved().limit.login, true)
  await turn('ok')
  assert.ok(saved().limit.cleared)
})

test('#1917 送出時就開始等，這一輪結束才記；別的一輪結束不算', async () => {
  const { hook, rollout } = real('ok')
  const end = rollout.pop()
  put([...rollout, { ...end, payload: { ...end.payload, turn_id: 'other-turn' } }])
  const done = start(hook)
  await sleep(1500)
  assert.equal(saved(), undefined, '還在做就不記')
  put([end])
  await done
  assert.equal(saved().usage.new_tokens, 100)
})

test('#1917 這一輪做到一半主人替它改名：用量記在新名字下；掛勾寫死舊名字也一樣', async () => {
  const { hook, rollout } = real('ok')
  const end = rollout.pop()
  const all = () => JSON.parse(fs.readFileSync(path.join(d, 'report.json'), 'utf8'))
  put(rollout)
  const done = start(hook)
  await sleep(1500)
  fs.writeFileSync(path.join(d, 'renamed.json'), JSON.stringify({ node: CLD, names: { [NAME]: '小寇二號' }, former: {} }))
  put([end])
  await done
  assert.deepEqual(Object.keys(all()), ['小寇二號'])
  fs.rmSync(path.join(d, 'report.json'))
  await turn('ok', undefined, { ASN_CLOUD_HOOK_NAME: NAME })
  assert.deepEqual(Object.keys(all()), ['小寇二號'])
})

test('#1917 Codex 中途被關掉就不再等，記得到的先記；伺服器忙、送太快（429）都不算額度用完', async () => {
  const gone = spawn(process.execPath, ['-e', ''])
  await new Promise(ok => gone.on('close', ok))
  await turn('ok', rows => rows.pop(), { ASN_CLOUD_HOOK_PID: String(gone.pid) })
  assert.equal(saved().usage.new_tokens, 100)
  assert.match(logged(), /did not finish/)
  for (const info of ['server_overloaded', { response_too_many_failed_attempts: { http_status_code: 429 } }]) {
    await turn('limit', rows => { rows.at(-1).payload.error.codex_error_info = info })
    assert.equal(saved().limit, undefined)
  }
})

test('#1917 分出來的對話扣掉原本那段的用量，壓縮次數照數；子代理的那幾輪不記', async () => {
  await turn('ok', rows => {
    rows[0].payload.forked_from_id = 'parent'
    const use = (input, cached, output) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output })
    const at = rows.findIndex(r => r.payload.info)
    const row = (total, last) => { const r = structuredClone(rows[at]); Object.assign(r.payload.info, { total_token_usage: total, last_token_usage: last }); return r }
    rows.splice(at, 1, row(use(1000, 400, 50), use(200, 100, 10)), { type: 'compacted', payload: {} }, row(use(1500, 700, 80), use(500, 300, 30)))
  })
  const { new_tokens, output_tokens, cache_read_tokens, compact } = saved().usage
  assert.deepEqual([new_tokens, output_tokens, cache_read_tokens, compact], [300, 40, 400, 1])
  fs.rmSync(path.join(d, 'report.json'))
  await turn('ok', rows => { rows[0].payload.source = { subagent: 'review' } })
  assert.equal(saved(), undefined)
})

test('#1917 額度用真後台收得下的樣子送：兩窗的剩餘與重置時間；五分鐘內不重送，用完那次照送；沒自報帳號就不送', { skip }, async () => {
  const at = soon()
  await turn('ok', rows => { limitsOf(rows).primary.resets_at = at })
  assert.equal(asked.length, 1)
  const [sent] = asked[0].accounts
  assert.deepEqual([sent.vendor, sent.email, sent.windows.map(x => [x.name, x.left_pct])], ['codex', EMAIL, [['five_hour', 88], ['weekly', 66]]])
  assert.equal(sent.windows[0].resets_at, new Date(at * 1000).toISOString())
  assert.equal(logged(), '')
  await turn('ok')
  assert.equal(asked.length, 1)
  await turn('limit')
  assert.deepEqual(asked[1].accounts[0].windows.map(x => x.left_pct), [0, 60])
  fs.rmSync(path.join(d, 'codex-quota.json'))
  await turn('ok', undefined, { ASN_CLOUD_ACCOUNT: '' })
  assert.equal(asked.length, 2)
})
