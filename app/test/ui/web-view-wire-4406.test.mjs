import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import * as c from '../../ui/lib/web/web-view-crypto.mjs'
import { createWebView, webMineView } from '../../ui/lib/web/web-view.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createWebSession, loginOfToken } from '../../ui/lib/web/web-session.mjs'
import { endText } from '../../ui/lib/web/web-view-session.mjs'
import { WEB_UNSUPPORTED_CODE } from '../../ui/lib/web/web-errors.mjs'
import { END_EVENT, FRAME_EVENT } from '../../ui/lib/term/term-remote.mjs'
import { DEFAULT_IMPLS } from '../../ui/shells/transports.mjs'
import { remoteInputApi, remoteViewApi } from '../../ui/lib/core/tauri.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { openInput, tick, until } from '../helpers/web-view-rig.mjs'

const subtle = globalThis.crypto.subtle
const te = new TextEncoder()
const zh = key => CATALOG[key]['zh-Hant']
const open = []
afterEach(() => { for (const one of open.splice(0)) { one.over = true; one.session.clearToken() } })

const memory = () => {
  const m = new Map()
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }
}

async function rig({ on = {}, view = {} } = {}) {
  const session = createWebSession({ storage: memory() })
  session.setToken('login-1')
  const mine = { session, over: false }
  open.push(mine)
  const nap = view.viewDeps?.sleep ?? tick
  const target = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign'])
  const nodeNow = () => `web-${loginOfToken(session.token()) || session.token()}`
  const calls = [], events = [], logs = [], keys = [], sent = [], pings = []
  const peer = { onEvent: null, key: null, s: null, accept: true, ended: '' }
  const answers = {
    whoami: () => ({ node: nodeNow(), bell_topic: 'x' }),
    web_key_publish: () => ({ ok: true }),
    term_view_start: async body => {
      peer.s = { id: body.id, dNode: nodeNow(), tNode: body.to_node, window: body.window_name, scope: body.scope, expiresS: Math.floor(Date.parse(body.expires_at) / 1000) }
      const pub = calls.filter(([a]) => a === 'web_key_publish').at(-1)[1].sign_pub
      assert.equal(await c.verifySig(pub, c.dMessage(peer.s, body.d_eph_pub), body.d_sig), true, '簽章要對得上剛交出去的公鑰與這個網頁的節點')
      const e = await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])
      const tEph = c.b64url(new Uint8Array(await subtle.exportKey('raw', e.publicKey)))
      const tSig = c.b64url(new Uint8Array(await subtle.sign({ name: 'Ed25519' }, target.privateKey, c.tMessage(peer.s, body.d_eph_pub, tEph))))
      const other = await subtle.importKey('raw', c.unb64url(body.d_eph_pub), { name: 'X25519' }, false, [])
      peer.key = await c.deriveFromShared(new Uint8Array(await subtle.deriveBits({ name: 'X25519', public: other }, e.privateKey, 256)), peer.s, body.d_eph_pub, tEph)
      peer.report = { status: 'watching', t_eph_pub: tEph, t_sig: tSig }
      return { topic: 'tv_1', to_pub: await c.publicB64(target.publicKey), to_signed: true }
    },
    term_view_report: () => (peer.ended ? { status: 'ended', end_reason: peer.ended } : peer.accept ? peer.report : { status: 'requested' }),
    ...on,
  }
  const backend = {
    ping: async (...a) => { pings.push(a) },
    call: async (action, opts) => {
      if (!session.signedIn()) throw Object.assign(new Error('尚未登入，請先登入'), { code: 'auth:signed_out' })
      calls.push([action, opts?.body])
      return answers[action](opts?.body, session)
    },
  }
  const log = (...a) => logs.push(a.join(' '))
  const made = createWebView({
    backend, session, base: 'https://x.test', anon: 'a', log,
    emit: (name, payload) => host.emit(name, payload),
    newKey: async () => { const k = await c.newDeviceKey(); keys.push(k); return k },
    openChannel: ({ onEvent }) => { peer.onEvent = onEvent; return { send: (...a) => { sent.push(a); return true }, close() {} } },
    ...view,
    viewDeps: { ...view.viewDeps, sleep: ms => (mine.over ? new Promise(() => {}) : nap(ms)) },
  })
  const host = createWebHost({ storage: memory(), view: made })
  for (const name of [FRAME_EVENT, END_EVENT]) await host.listen(name, p => events.push([name, p]))
  const start = (partner = '小乙', scope) => host.invoke('term_view_remote_start', { toNode: 'pc-1', partner, machine: '工作機', ...(scope ? { scope } : {}) })
  const frame = async (seq, text) => c.sealWire(peer.key, te.encode(`asn-view-frame-v1|${peer.s.id}|t2d|${seq}`), seq, te.encode(JSON.stringify({ text, cursor_x: 0, cursor_y: 0, cols: 80, rows: 24 })))
  return { session, sent, pings, calls, events, logs, keys, peer, host, start, frame, names: () => calls.map(([a]) => a).filter(a => a !== 'term_view_report') }
}
const ended = r => r.events.filter(([n]) => n === END_EVENT).map(([, p]) => p.text)

test('#4406 網頁登入後按終端就看得到：交公鑰、發起、收畫面，中間沒有任何確認', async () => {
  assert.equal(DEFAULT_IMPLS.web.remoteView, remoteViewApi, '網頁走跟電腦同一組指令，由網頁主機接')
  const r = await rig()
  assert.equal(await r.host.invoke('term_view_remote_available', { node: 'pc-1' }), true)
  const got = await r.start()
  assert.deepEqual(r.names(), ['whoami', 'web_key_publish', 'term_view_start'])
  assert.equal(got.node, 'pc-1')
  await until('開了頻道', () => r.peer.onEvent !== null)
  r.peer.onEvent('frame', { w: await r.frame(1, '看得到') })
  await until('畫面到了', () => r.events.length === 1)
  assert.deepEqual([r.events[0][0], r.events[0][1].id, r.events[0][1].text], [FRAME_EVENT, got.id, '看得到'])
  await r.host.invoke('term_view_remote_set', { id: got.id, paused: true })
  await until('回報暫停', () => r.calls.some(([a, b]) => a === 'term_view_report' && b.state === 'paused'))
  await r.host.invoke('term_view_remote_stop', { id: got.id })
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0], endText('viewer_ended'))
})

test('#4406 同一次登入都用同一把金鑰，私鑰拿不出來；每次看之前都交一次公鑰', async () => {
  const r = await rig({ view: { viewDeps: { sleep: () => new Promise(() => {}) } } })
  await Promise.all([r.start('小乙'), r.start('小丙')])
  await r.start('小丁')
  assert.equal(r.keys.length, 1)
  const pubs = r.calls.filter(([a]) => a === 'web_key_publish').map(([, b]) => b.sign_pub)
  assert.equal(pubs.length, 3)
  assert.deepEqual([...new Set(pubs)], [await c.publicB64(r.keys[0].publicKey)])
  await assert.rejects(subtle.exportKey('pkcs8', r.keys[0].privateKey))
  await assert.rejects(subtle.exportKey('jwk', r.keys[0].privateKey))
})

test('#4406 登出就丟掉金鑰、正在看的一起結束並講原因；再登入產新的一把', async () => {
  const r = await rig()
  await r.start()
  await until('開了頻道', () => r.peer.onEvent !== null)
  r.session.clearToken()
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0], zh('view_end.web_ended'))
  await assert.rejects(r.start(), { message: '尚未登入，請先登入' })
  r.session.setToken('login-2')
  await r.start()
  assert.equal(r.keys.length, 2)
  const pubs = r.calls.filter(([a]) => a === 'web_key_publish').map(([, b]) => b.sign_pub)
  assert.notEqual(pubs[0], pubs[1])
  assert.equal(r.calls.filter(([a]) => a === 'whoami').length, 2, '換了登入，節點重問')
})

test('#4406 交公鑰的途中登出：不發起；登入憑證只是續期就不換金鑰', async () => {
  const r = await rig({ on: { web_key_publish: (_b, s) => { s.clearToken(); s.setToken('login-9'); return { ok: true } } } })
  await assert.rejects(r.start(), { code: 'auth:signed_out' })
  assert.deepEqual(r.names(), ['whoami', 'web_key_publish'])
  const same = await rig()
  await same.start('小乙')
  same.session.setToken('login-1')
  await same.start('小丙')
  assert.equal(same.keys.length, 1)
})

const jwt = (sub, session_id, n = 0) => `h.${Buffer.from(JSON.stringify({ sub, session_id, n })).toString('base64url')}.s`

test('#4406 憑證換成另一次登入（沒先登出）：節點重問、金鑰換新、正在看的結束；同一次登入續期都不變', async () => {
  const r = await rig()
  r.session.setToken(jwt('u', 's1'))
  await r.start()
  r.session.setToken(jwt('u', 's1', 2))
  await r.start('小丙')
  assert.equal(r.keys.length, 1)
  assert.equal(r.names().filter(a => a === 'whoami').length, 1)
  assert.equal(ended(r).length, 0)
  r.session.setToken(jwt('u', 's2'))
  await until('兩個都結束', () => ended(r).length === 2)
  assert.equal(ended(r)[0], zh('view_end.web_ended'))
  await r.start()
  assert.equal(r.keys.length, 2)
  assert.equal(r.names().filter(a => a === 'whoami').length, 2)
})

test('#4406 被看的那台說這個網頁登出或鎖住了、網路斷太久：各講各的白話', async () => {
  const r = await rig()
  await r.start()
  r.peer.ended = 'web_ended'
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0], zh('view_end.web_ended'))
  let time = 0
  const lost = await rig({ on: { term_view_report: () => { throw new Error('連線失敗：網路好像斷了') } }, view: { viewDeps: { now: () => time, sleep: async ms => { time += ms; await tick() } } } })
  time = Date.now()
  await lost.start()
  await until('結束', () => ended(lost).length === 1)
  assert.equal(ended(lost)[0], zh('view_end.lost'))
  assert.ok(lost.logs.some(l => l.includes('reason=lost')))
})

test('#4406 瀏覽器沒有需要的加密：看不了，按了講要更新；金鑰沒產成下次再產', async () => {
  const bad = { works: async () => false, newKey: async () => { throw new Error('unsupported') } }
  const r = await rig({ view: bad })
  assert.equal(await r.host.invoke('term_view_remote_available', { node: 'pc-1' }), false)
  await assert.rejects(r.start(), { message: zh('view_start.unsupported') })
  assert.ok(!r.names().includes('term_view_start'))
  let n = 0
  const again = await rig({ view: { newKey: () => (n++ ? c.newDeviceKey() : Promise.reject(new Error('unsupported'))) } })
  await assert.rejects(again.start())
  await again.start()
  assert.equal(n, 2)
  assert.equal(await c.viewCryptoWorks(), true)
})

test('#4406 交公鑰失敗講白話、原文進 log；已經是白話的照原樣', async () => {
  const cases = [
    [Object.assign(new Error('web_key_publish HTTP 500 internal'), { status: 500, backendCode: 'internal' }), zh('view_start.failed')],
    [Object.assign(new Error('操作太頻繁，請稍後再試'), { status: 429, backendCode: 'rate_limited' }), zh('view_start.rate_limited')],
    [new Error('連線失敗：網路好像斷了'), '連線失敗：網路好像斷了'],
    [Object.assign(new Error('要先輸入 PIN'), { code: 'web:pin' }), '要先輸入 PIN'],
    [new TypeError('x is undefined'), zh('view_start.failed')],
  ]
  for (const [err, text] of cases) {
    const r = await rig({ on: { web_key_publish: () => { throw err } } })
    await assert.rejects(r.start(), { message: text })
    assert.ok(r.logs.some(l => l.includes(err.message)), err.message)
  }
  const none = await rig({ on: { whoami: () => ({}) } })
  await assert.rejects(none.start(), { message: zh('view_start.failed') })
})

test('#4406 網頁打字走跟電腦同一組指令：講明是打字，字經即時頻道送到那台，那台解得開', async () => {
  assert.equal(DEFAULT_IMPLS.web.remoteInput, remoteInputApi)
  const r = await rig()
  const got = await r.start('小乙', 'input')
  assert.equal(r.peer.s.scope, 'input')
  assert.deepEqual(r.names(), ['whoami', 'web_key_publish', 'term_view_start'], '中間沒有任何確認')
  await until('開了頻道', () => r.peer.onEvent !== null)
  await r.host.invoke('term_view_remote_input', { id: got.id, data: 'ls\r', paste: false })
  await r.host.invoke('term_view_remote_input', { id: got.id, data: '貼上的字', paste: true })
  const ik = await c.subKey(r.peer.key, c.INPUT_KEY_LABEL)
  assert.deepEqual(await Promise.all(r.sent.map(async ([e, p]) => [e, (await openInput(ik, got.id, p.w)).keys])), [['input', { d: 'ls\r' }], ['input', { d: '貼上的字', p: true }]])
  r.session.clearToken()
  await assert.rejects(r.host.invoke('term_view_remote_input', { id: got.id, data: 'x', paste: false }), e => e.message.includes(zh('view_input.not_open')), '登出當下就不收字')
})

test('#4406 關掉或重新整理網頁：當下就跟後台說結束，那台不用等，字也不再送', async () => {
  const win = new EventTarget()
  const r = await rig({ view: { win } })
  const got = await r.start('小乙', 'input')
  await until('開了頻道', () => r.peer.onEvent !== null)
  win.dispatchEvent(new Event('pagehide'))
  assert.deepEqual(r.pings, [['term_view_report', { body: { id: got.id, state: 'ended' }, keepalive: true }]])
  await assert.rejects(r.host.invoke('term_view_remote_input', { id: got.id, data: 'x', paste: false }), e => e.message.includes(zh('view_input.not_open')))
  await until('結束', () => ended(r).length === 1)
  win.dispatchEvent(new Event('pagehide'))
  assert.equal(r.pings.length, 1, '沒有開著的就不打後台')
})

test('#4406 網頁主機沒有看畫面的能力時，看和打字都說不支援', async () => {
  const bare = createWebHost({ storage: memory() })
  for (const [cmd, args] of [['term_view_remote_start', { toNode: 'pc-1', partner: 'a' }], ['term_view_remote_input', { id: 'v', data: 'a' }]]) await assert.rejects(bare.invoke(cmd, args), e => e.message.includes(WEB_UNSUPPORTED_CODE), cmd)
})

test('#4406 網頁只對開著 ASN 的電腦給看；瀏覽器不行才給變灰的原因', async () => {
  const mine = works => webMineView({ api: { available: async () => works, start: () => 'go' }, seen: n => n === 'pc-1' })
  assert.deepEqual([await mine(true).available('pc-1'), await mine(true).available('cloud'), await mine(false).available('pc-1')], [true, false, false])
  assert.deepEqual([await mine(true).blockedWhy('pc-1'), await mine(false).blockedWhy('cloud'), await mine(false).blockedWhy('pc-1')], ['', '', zh('view_start.unsupported')])
  assert.equal(mine(true).start(), 'go')
})

test('#4406 瀏覽器缺 Ed25519、缺 X25519、或整個沒有加密功能：真的偵測回不支援', async () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  const without = names => ({ getRandomValues: a => a, subtle: { ...Object.fromEntries(['importKey', 'exportKey', 'deriveBits', 'sign'].map(k => [k, subtle[k].bind(subtle)])), generateKey: (alg, ...rest) => (names.includes(alg.name) ? Promise.reject(new DOMException('Unrecognized name.', 'NotSupportedError')) : subtle.generateKey(alg, ...rest)) } })
  try {
    for (const [fake, want] of [[without([]), true], [without(['Ed25519']), false], [without(['X25519']), false], [{ getRandomValues: a => a }, false]]) {
      Object.defineProperty(globalThis, 'crypto', { value: fake, configurable: true, writable: true })
      assert.equal(await c.viewCryptoWorks(), want)
    }
  } finally { Object.defineProperty(globalThis, 'crypto', real) }
})

test('#4406 金鑰只留在記憶體：看一次之後，瀏覽器的兩種儲存與資料庫都沒有寫過東西', async () => {
  const wrote = [], real = {}
  const store = name => ({ getItem: () => null, removeItem() {}, setItem: k => wrote.push(`${name}:${k}`) })
  const fakes = { localStorage: store('local'), sessionStorage: store('session'), indexedDB: { open: n => { wrote.push(`db:${n}`); throw new Error('no db') } } }
  for (const [k, value] of Object.entries(fakes)) { real[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }) }
  try {
    const r = await rig()
    await r.start()
    r.session.clearToken()
    await until('結束', () => ended(r).length === 1)
    assert.deepEqual(wrote, [])
  } finally { for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k] }
})
