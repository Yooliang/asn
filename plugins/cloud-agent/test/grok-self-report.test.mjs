import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cleanEnv, install, sleep, tmp } from './_helpers.mjs'

const NAME = '小格'
const REAL = JSON.parse(fs.readFileSync(new URL('./fixtures/grok-hook-1.0.116.json', import.meta.url), 'utf8'))
const real = kind => structuredClone(REAL[kind])
let d
const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(d, 'report.json'), 'utf8'))[NAME] } catch { return undefined } }
const logged = () => { try { return fs.readFileSync(path.join(d, 'hook.log'), 'utf8') } catch { return '' } }
const put = (file, body) => { fs.mkdirSync(path.join(d, 'chat'), { recursive: true }); fs.writeFileSync(path.join(d, 'chat', file), JSON.stringify(body)) }

function run(hook) {
  const c = spawn(process.execPath, [path.join(d, 'grok-hook.mjs')], { env: cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: NAME }), windowsHide: true })
  const done = new Promise(ok => c.on('close', ok))
  c.stdin.end(JSON.stringify({ ...hook, transcriptPath: path.join(d, 'chat', 'updates.jsonl') }))
  return done
}
const lay = ({ usage, signals }) => { put('usage.json', usage); put('signals.json', signals) }

beforeEach(t => { d = tmp(); install(d); t.after(() => fs.rmSync(d, { recursive: true, force: true })) })

test('#1917 Grok 1.0.116 真的交出來的內容：做完一輪記下型號、上下文與累積用量；快取的不重複算', async () => {
  const ok = real('ok')
  lay(ok)
  await run(ok.hook)
  const { model, cwd, context_used, context_limit, usage } = saved()
  assert.deepEqual([model, cwd, context_used, context_limit], ['grok-4.6', '/home/me/work', 1273, 200_000])
  assert.deepEqual({ ...usage, at: 0 }, { session_id: ok.hook.sessionId, new_tokens: 1000, output_tokens: 7, cache_read_tokens: 500, sub_tokens: 0, compact: 0, at: 0 })
  assert.equal(logged(), '')
})

test('#1917 額度用完、登入失效各記對；下一輪成功就解除；用量不被失敗的那一輪洗掉', async () => {
  const ok = real('ok')
  lay(ok)
  await run(ok.hook)
  for (const kind of ['credits', 'free', 'pay', 'login']) {
    await run(real(kind).hook)
    assert.deepEqual([saved().limit.login, saved().limit.known, !!saved().limit.cleared, saved().usage.new_tokens], [kind === 'login', false, false, 1000], kind)
    await run(ok.hook)
    assert.ok(saved().limit.cleared, kind)
  }
})

test('#1917 忙不過來的 429、子代理失敗、關掉程式，都不算額度用完，也不算做完一輪', async () => {
  const busy = real('credits').hook
  busy.errorDetails = 'API error (status 429 Too Many Requests): The model is at capacity'
  await run(busy)
  await run({ ...real('credits').hook, subagentType: 'explore' })
  await run(real('ok').shutdown)
  assert.equal(saved(), undefined)
})

test('#1917 掛勾比用量檔早跑：等新的寫好才記，不記到上一輪的數字；一直沒寫就只解除、不亂填', async () => {
  const ok = real('ok'), old = real('ok')
  old.usage.updatedAt = '2026-12-27T06:00:00+00:00'
  old.usage.session.inputTokens = 900
  lay(old)
  const done = run(ok.hook)
  await sleep(900)
  assert.equal(saved(), undefined)
  lay(ok)
  await done
  assert.equal(saved().usage.new_tokens, 1000)
  fs.rmSync(path.join(d, 'report.json'))
  lay(old)
  await run(ok.hook)
  assert.deepEqual([saved().usage, saved().context_used], [undefined, undefined])
  assert.match(logged(), /usage not written in time/)
})
