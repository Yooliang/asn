import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import fs from 'node:fs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { partnerOpBody } from '../../ui/lib/web/web-remote-ops.mjs'
import { setHost } from '../../ui/lib/core/host.mjs'
import { DEFAULT_IMPLS, transportsFor } from '../../ui/shells/transports.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { REASON, menuItems, opErrorText } from '../../ui/lib/partner/partner-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { runArchive } from '../../ui/lib/partner/archive.mjs'
import { runSince } from '../../ui/lib/usage/usage-since.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'

globalThis.crypto ??= webcrypto
const BASE = 'https://relay.example.test'
const OP_ID = '11111111-1111-4111-8111-111111111111'
const VECTORS = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/partner-op-body.json', import.meta.url), 'utf8'))
const noKey = ({ client_id, ...rest }) => rest
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }
const friend = { id: 'n_abc123/claude', partnerId: 'p_0123456789abcdef0123', node: 'n_abc123', agent: '夥伴-1', nick: '夥伴-1', status: 'idle', engine: 'claude', kind: 'claude' }

function webRig(reply = () => ({ json: {} })) {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    const action = new URL(url).searchParams.get('action')
    calls.push({ action, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    const r = reply(action, calls.length)
    const status = r.status ?? 200
    return { ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => r.json ?? {}, text: async () => JSON.stringify(r.json ?? {}) }
  }
  const session = createWebSession({ storage: memory() })
  session.setToken('header.payload.signature')
  setHost(createWebHost({ storage: memory(), backend: createBackend({ base: BASE, session, fetchFn, log: () => {} }), base: BASE, fetchFn }))
  return { calls, api: transportsFor(capsWeb).partnerOps }
}

test('#6863 網頁的管理夥伴、換模型用的就是手機那一套出口', () => {
  assert.equal(DEFAULT_IMPLS.web.partnerOps, DEFAULT_IMPLS.phone.partnerOps)
  assert.equal(DEFAULT_IMPLS.web.models, DEFAULT_IMPLS.phone.models)
})

test('#6863 送給後台的內容和手機相同：跟 Rust 讀同一份向量；改名網頁另外擋下，格式不對都不打後台', async () => {
  const groups = [['op', 'partnerOp', 'partner_op', c => c.in], ['archive', 'partnerArchive', 'partner_archive', c => c.in], ['usage_since', 'partnerUsageSince', 'partner_usage_since', c => c.in], ['ops', 'partnerOps', 'partner_ops', c => c.ids]]
  for (const [key, method, action, arg] of groups) {
    for (const c of VECTORS[key]) {
      const r = webRig(() => ({ json: { ok: true } }))
      const run = r.api[method](arg(c))
      const why = c.web_error ?? (c.out ? '' : c.error)
      if (why) {
        await assert.rejects(run, e => e.message === why, JSON.stringify(c))
        assert.equal(r.calls.length, 0)
      } else {
        await run
        assert.deepEqual([r.calls[0].action, r.calls[0].method, noKey(r.calls[0].body)], [action, 'POST', noKey(c.out)], JSON.stringify(c))
        if (key === 'op') assert.deepEqual(partnerOpBody({ body: c.in }), c.out)
        assert.equal(r.calls[0].headers['x-asn-user'], 'Bearer header.payload.signature')
      }
    }
  }
})

test('#6863 關閉、換模型：網頁送出、查進度一路走到完成', async () => {
  for (const [op, input, want] of [['close', {}, { op: 'close' }], ['model', { model: 'claude-opus-5-5' }, { op: 'model', model: 'claude-opus-5-5' }]]) {
    const r = webRig(action => (action === 'partner_op' ? { json: { id: OP_ID } } : { json: { ops: [{ id: OP_ID, op, status: 'ok' }] } }))
    const views = []
    const last = await runPartnerOp(r.api, friend, op, input, { onUpdate: v => views.push(v), sleep: async () => {} })
    assert.equal(last.phase, 'done', op)
    assert.deepEqual(r.calls.map(c => c.action), ['partner_op', 'partner_ops'])
    assert.deepEqual(noKey(r.calls[0].body), { node: friend.node, partner_id: friend.partnerId, ...want })
    assert.deepEqual(r.calls[1].body, { ids: [OP_ID] })
  }
})

test('#6863 封存與重新起算：網頁送出後回白話結果', async () => {
  const r = webRig(() => ({ json: { ok: true, archived: true } }))
  const a = await runArchive(r.api, friend, true)
  assert.equal(a.ok, true)
  assert.deepEqual(r.calls[0].body, { node: friend.node, partner_id: friend.partnerId, archived: true })
  const s = webRig(() => ({ json: { ok: true, since_at: '2026-12-24T01:00:00.000Z', since_total: 0 } }))
  const out = await runSince({ api: s.api, friend, log: () => {} })
  assert.equal(out.ok, true)
  assert.deepEqual([s.calls[0].action, s.calls[0].body], ['partner_usage_since', { node: friend.node, partner_id: friend.partnerId }])
})

test('#6863 失敗講白話：網頁回的錯跟手機同一句', async () => {
  for (const [status, code] of [[409, 'busy'], [429, 'rate_limited'], [403, 'forbidden'], [404, 'not_found']]) {
    const r = webRig(() => ({ status, json: { error: code } }))
    const v = await runPartnerOp(r.api, friend, 'close', {}, { sleep: async () => {} })
    assert.equal(v.phase, 'failed')
    assert.equal(v.text, `沒有成功：${opErrorText(`partner_op HTTP ${status} ${code}`)}`, `${status} ${code}`)
    assert.doesNotMatch(v.text, /HTTP|partner_op/)
  }
  const r = webRig(() => ({ status: 429, json: { error: 'rate_limited' } }))
  const a = await runArchive(r.api, friend, true)
  assert.deepEqual([a.ok, a.text], [false, opErrorText('partner_archive HTTP 429 rate_limited')])
})

test('#6863 網頁不能改視窗的名字：選單那一項反灰並說原因，手機、電腦照舊', () => {
  const ctx = { machines: machinesByNode({ machines: [{ node: friend.node, online: true, launcher: { profiles: [{ id: 'claude' }] } }] }), loaded: true, signedIn: true }
  const rename = c => menuItems(friend, c).find(i => i.key === 'rename')
  assert.deepEqual([rename({ ...ctx, webShell: true }).ok, rename({ ...ctx, webShell: true }).reason], [false, REASON.webRename])
  assert.equal(rename({ ...ctx, webShell: false }).ok, true)
  for (const key of ['info', 'model', 'close', 'handover']) assert.equal(menuItems(friend, { ...ctx, webShell: true }).find(i => i.key === key).ok, true, key)
  assert.ok([...REASON.webRename].length <= 20, '選單上的原因 20 字內')
})

test('#6863 網頁的用量「重新起算」接上手機那一支；電腦照舊走自己的', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/ops-transport.mjs', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export const /gm, 'const ')
  const load = caps => new Function('caps', 'transportsFor', 'authApi', `${src}\nreturn { phoneUsageApi }`)(caps, transportsFor, {})
  for (const caps of [capsWeb, capsAndroid]) assert.equal(typeof load(caps).phoneUsageApi?.partnerUsageSince, 'function')
  assert.equal(load(capsDesktop).phoneUsageApi, null)
})
