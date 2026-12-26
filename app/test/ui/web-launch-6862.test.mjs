import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import fs from 'node:fs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { setHost } from '../../ui/lib/core/host.mjs'
import { DEFAULT_IMPLS, transportsFor } from '../../ui/shells/transports.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { CODE_TEXT, FAIL_PREFIX, launchCancelErrorText, launchErrorText } from '../../ui/lib/mobile/mobile-launch.mjs'
import { trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { OFFLINE_TEXT } from '../../ui/lib/notice/plain-errors.mjs'

globalThis.crypto ??= webcrypto
const BASE = 'https://relay.example.test'
const UUID1 = '11111111-1111-4111-8111-111111111111'
const VECTORS = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/launch-body.json', import.meta.url), 'utf8'))
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }

function webRig(reply = () => ({ json: {} })) {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    const action = new URL(url).searchParams.get('action')
    calls.push({ action, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    const r = reply(action, calls.length)
    if (r.throws) throw r.throws
    const status = r.status ?? 200
    return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => r.json ?? {}, text: async () => JSON.stringify(r.json ?? {}) }
  }
  const session = createWebSession({ storage: memory() })
  session.setToken('header.payload.signature')
  const backend = createBackend({ base: BASE, session, fetchFn, log: () => {} })
  setHost(createWebHost({ storage: memory(), backend, base: BASE, fetchFn }))
  return { calls, api: transportsFor(capsWeb).launch }
}

test('#6862 網頁的開新夥伴用的就是手機那一套出口，不是「網頁版還沒有這個功能」', async () => {
  assert.equal(DEFAULT_IMPLS.web.launch, DEFAULT_IMPLS.phone.launch)
  const r = webRig(() => ({ json: { machines: [], launches: [] } }))
  assert.deepEqual(await r.api.launchers(), { machines: [], launches: [] })
  assert.deepEqual(r.calls.map(c => [c.action, c.method]), [['launchers', 'POST']])
  assert.equal(r.calls[0].headers['x-asn-user'], 'Bearer header.payload.signature')
  assert.ok(!('x-relay-key' in r.calls[0].headers))
})

test('#6862 送給後台的內容和手機相同：跟 Rust 讀同一份向量，格式不對在打後台之前就擋下', async () => {
  for (const c of VECTORS.launch) {
    const r = webRig(() => ({ json: { id: UUID1 } }))
    if (c.out) {
      assert.deepEqual(await r.api.launch(c.in), { id: UUID1 }, JSON.stringify(c.in))
      assert.deepEqual([r.calls[0].action, r.calls[0].body], ['launch', c.out], JSON.stringify(c.in))
    } else {
      await assert.rejects(r.api.launch(c.in), e => e.message === c.error, JSON.stringify(c.in))
      assert.equal(r.calls.length, 0)
    }
  }
  for (const c of VECTORS.launchers) {
    const r = webRig(() => ({ json: {} }))
    const run = c.ids === null ? r.api.launchers() : r.api.launchers(c.ids)
    if (c.out) { await run; assert.deepEqual([r.calls[0].action, r.calls[0].body], ['launchers', c.out]) } else { await assert.rejects(run, e => e.message === c.error); assert.equal(r.calls.length, 0) }
  }
  for (const c of VECTORS.cancel) {
    const r = webRig(() => ({ json: { ok: true } }))
    if (c.out) { await r.api.launchCancel(c.id); assert.deepEqual([r.calls[0].action, r.calls[0].body], ['launch_cancel', c.out]) } else { await assert.rejects(r.api.launchCancel(c.id), e => e.message === c.error); assert.equal(r.calls.length, 0) }
  }
})

test('#6721 AI 夥伴已達上限：手機與網頁寫目前幾位、上限幾位，跟電腦版同一句；沒帶數字的照後台那句', async () => {
  const src = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')
  const rust = src('app/src-tauri/src/launch/mod.rs').match(/"(AI 夥伴已達上限：目前 \{used\}[^"]+)"/)[1].replace('{used}', '12').replace('{cap}', '10')
  assert.match(rust, /目前 12 位、上限 10 位/)
  const full = webRig(() => ({ status: 409, json: { error: 'partner_cap', used: 12, cap: 10, scope: '12/10' } }))
  assert.equal(launchErrorText(await full.api.launch(BODY).catch(e => e)), rust)
  assert.equal(launchErrorText('launch HTTP 409 partner_cap:12/10'), rust)
  assert.ok(src('supabase/functions/_shared/launch.ts').includes(`partner_cap: "${CODE_TEXT.partner_cap}"`))
  assert.equal(launchErrorText('launch HTTP 409 partner_cap'), CODE_TEXT.partner_cap)
})

const BODY = { node: 'n_abc123', profile: 'claude', name: '夥伴-1', cwd: 'D:\\Work', first_message: null }

test('#6862 名字重複、開太多、逾時：網頁跟手機一樣講白話', async () => {
  const taken = webRig(() => ({ status: 409, json: { error: 'name_taken' } }))
  const e1 = await taken.api.launch(BODY).catch(e => e)
  assert.equal(launchErrorText(e1), CODE_TEXT.name_taken)
  const busy = webRig(() => ({ status: 429, json: { error: 'rate_limited' } }))
  assert.equal(launchErrorText(await busy.api.launch(BODY).catch(e => e)), CODE_TEXT.rate_limited)
  assert.equal(launchCancelErrorText(await busy.api.launchCancel(UUID1).catch(e => e)), launchCancelErrorText('launch_cancel HTTP 429 rate_limited'))
  assert.match(launchCancelErrorText('launch_cancel HTTP 429 rate_limited'), /太多次/)
  const slow = webRig(() => ({ throws: Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }) }))
  assert.equal(launchErrorText(await slow.api.launch(BODY).catch(e => e)), OFFLINE_TEXT)
  for (const t of [CODE_TEXT.name_taken, OFFLINE_TEXT]) assert.doesNotMatch(t, /HTTP|name_taken|launch/)
})

test('#6862 對方離線：後台把沒被取走的那次標失敗，網頁追進度講白話', async () => {
  const detail = '機器橋 2 分鐘內沒有取走（電腦可能沒開或橋沒在跑）'
  const r = webRig(() => ({ json: { machines: [], launches: [{ id: UUID1, node: 'n_abc123', status: 'failed', detail }] } }))
  const seen = []
  let clock = 0
  const out = await trackLaunch({ id: UUID1, node: 'n_abc123', name: '夥伴-1', canCancel: true }, { api: r.api, friends: () => [], launcherOf: () => null, refreshRoster: async () => {}, onUpdate: v => seen.push(v), alive: () => true, now: () => (clock += 1000), sleep: async () => {} })
  assert.equal(out, false)
  assert.deepEqual([seen.at(-1).vphase, seen.at(-1).text], ['failed', `${FAIL_PREFIX}${detail}`])
  assert.deepEqual(r.calls[0].body, { ids: [UUID1] })
})

test('#6862 替別台開送出失敗時畫面用白話，不把後台代碼原樣貼出來', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/ads-terms.mjs', import.meta.url), 'utf8')
  assert.match(src, /await launchApi\.launch\(body\)\.catch\(e => \{ throw new Error\(launchErrorText\(e\)\) \}\)/)
})
