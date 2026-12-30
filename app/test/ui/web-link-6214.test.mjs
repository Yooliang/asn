import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AccountLink } from '../../../cloudflare/relay-proxy/worker.js'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { bellJobs } from '../../ui/lib/rooms/bell-rooms.mjs'
import { LINK_MAX_FAILURES, LINK_PROTOCOL, LINK_RENEW_MS, LINK_RENEW_RETRY_MS, LINK_REST_MS, linkUrl } from '../../ui/lib/link/link-line.mjs'
import { LINK_CURSOR_KEY, LINK_HIDDEN_MS, createCursorStore, seatName } from '../../ui/lib/web/web-link.mjs'
import { memStore } from '../helpers.mjs'
import { INTERNAL_ENV, linkWorld, ME, memory, SECRET, settle, until } from '../helpers/web-link-rig.mjs'

const MAIL = {
  id: '6d0c5a0e-3b0f-4a52-9c1d-2f7f6b0a9e11', from_node: 'W', from_agent: '政策', to_node: ME.id, to_agent: '網頁', body: '測試都過了，可以看 PR 了',
  to_partner_id: null, from_partner_id: 'p_0123456789abcdef0123', about_partner_id: null, reply_to: null, created_at: '2026-12-24T02:11:09.482113+00:00',
  expects_reply: false, fanout_id: null, voice: false, kind: null, from_owner: true, sender_display: null, sender_device: '工作機', sender_engine: 'claude', trust: 'member',
}
const FIRST_SEQ = 1_766_542_269
const msg = (seq, extra = {}) => ({ v: 1, t: 'msg', seq, ...extra })
const mailFrame = seq => msg(seq, { kind: 'mail', fmt: 1, a: 'inbox', b: { messages: [MAIL] } })
const hush = world => { for (const t of world.tabs) t.rings.length = 0 }
const linked = async (options, tabs = 1) => {
  const world = linkWorld(options)
  for (let i = 0; i < tabs; i += 1) { world.tab(); await settle() }
  if (world.sockets[0]) await world.sockets[0].accept()
  await settle()
  hush(world)
  return world
}
const run = (name, fn) => test(name, async () => {
  const worlds = []
  try { await fn(async (...a) => { const w = await linked(...a); worlds.push(w); return w }) } finally { for (const w of worlds) w.end() }
})

run('#6214 旗標關（沒設機密、沒開網頁旗標、沒設推下行的機密與網址、舊後台）：不領憑證、不開常駐連線，門鈴照連照響', async make => {
  for (const env of [{}, { ASN_LINK_WEB: '1', ...INTERNAL_ENV }, { ASN_LINK_TOKEN_SECRET: SECRET, ...INTERNAL_ENV }, { ASN_LINK_TOKEN_SECRET: SECRET, ASN_LINK_WEB: 'true', ...INTERNAL_ENV }, { ASN_LINK_TOKEN_SECRET: SECRET, ASN_LINK_WEB: '1' }]) {
    const w = await make({ env })
    assert.deepEqual([w.sockets.length, w.locks.held.size, w.calls.filter(a => a === 'link_token').length], [0, 0, 0], JSON.stringify(Object.keys(env)))
    assert.equal(w.tabs[0].services.link.state(), 'off')
    assert.deepEqual(w.calls.filter(a => a !== 'asn_presence'), ['whoami'])
    assert.equal(w.bells.length, 1)
    w.bells[0].push({ event: 'broadcast', payload: { event: 'bell', payload: { kind: 'mail' } } })
    assert.deepEqual(w.tabs[0].rings, [{ kind: 'mail' }])
  }
})

run('#6214 旗標開：拿網頁節點自己的憑證連 /link，憑證只放子協定標頭、不進網址與記錄，Worker 驗過才開；舊門鈴照連', async make => {
  const w = await make()
  const [s] = w.sockets
  assert.equal(s.url, 'wss://relay.example.test/link')
  assert.equal(linkUrl('https://relay.example.test/'), s.url)
  assert.deepEqual(s.protocols, [LINK_PROTOCOL, w.issued[0]])
  const claims = JSON.parse(Buffer.from(w.issued[0].split('.')[1], 'base64url'))
  assert.deepEqual([claims.asn_tenant, claims.asn_node], [ME.tenant_id, ME.id])
  assert.deepEqual(w.tenants, [ME.tenant_id])
  assert.equal(w.tabs[0].services.link.state(), 'connected')
  assert.deepEqual(s.sent, [{ v: 1, t: 'hello', kind: 'web', ver: '0.4.1', news: 1 }, { v: 1, t: 'resume', cursor: 0 }])
  assert.equal(w.bells.length, 1)
  assert.ok(!w.bells[0].closed)
  s.push('不是 JSON ' + w.issued[0])
  assert.ok(w.logs.length > 0)
  assert.ok(w.logs.every(l => !l.includes(w.issued[0])))
})

run('#6214 兩個分頁只有一條常駐連線，收到訊息兩個分頁都被叫醒一次', async make => {
  const w = await make({}, 2)
  assert.equal(w.sockets.length, 1)
  assert.equal(w.issued.length, 1)
  assert.deepEqual(w.tabs.map(t => t.services.link.state()), ['connected', 'waiting'])
  w.sockets[0].push(msg(1, { kind: 'mail' }))
  await until(() => w.tabs[1].rings.length > 0)
  await settle()
  assert.deepEqual(w.tabs.map(t => t.rings), [[{ kind: 'mail' }], [{ kind: 'mail' }]])
})

run('#6214 連線的分頁關掉或當掉，另一個分頁接手開新連線；登出收掉連線與名額', async make => {
  const w = await make({}, 2)
  w.tabs[0].crash()
  await settle()
  assert.ok(w.sockets[0].closed)
  assert.equal(w.sockets.length, 2)
  assert.equal(w.sockets[1].tab, w.tabs[1])
  assert.equal(await w.sockets[1].accept(), 204)
  assert.equal(w.tabs[1].services.link.state(), 'connected')
  w.tabs[1].signOut()
  await settle()
  assert.deepEqual([w.open().length, w.locks.held.size], [0, 0])
})

run('#6214 隱藏不到十分鐘不斷；滿十分鐘主動斷線並讓出名額，回前景再連', async make => {
  const w = await make()
  const [tab] = w.tabs
  tab.show(false)
  await tab.time.pass(LINK_HIDDEN_MS - 1)
  assert.equal(w.open().length, 1)
  tab.show(true)
  tab.show(false)
  await tab.time.pass(LINK_HIDDEN_MS - 1)
  assert.equal(w.open().length, 1)
  await tab.time.pass(1)
  assert.deepEqual([w.open().length, w.locks.held.size, tab.services.link.state()], [0, 0, 'waiting'])
  await tab.time.pass(LINK_HIDDEN_MS)
  assert.equal(w.sockets.length, 1)
  tab.show(true)
  await settle()
  assert.equal(w.open().length, 1)
  assert.equal(await w.open()[0].accept(), 204)
  assert.equal(tab.services.link.state(), 'connected')
})

run('#6214 連線的分頁隱藏滿十分鐘，看得到的分頁接手；隱藏的那個照樣收得到別的分頁轉的叫醒', async make => {
  const w = await make({}, 2)
  w.tabs[0].show(false)
  await w.tabs[0].time.pass(LINK_HIDDEN_MS)
  assert.equal(w.open().length, 1)
  const [s] = w.open()
  assert.equal(s.tab, w.tabs[1])
  await s.accept()
  await settle()
  hush(w)
  s.push(msg(1, { kind: 'room' }))
  await until(() => w.tabs[0].rings.length > 0)
  await settle()
  assert.deepEqual(w.tabs.map(t => t.rings), [[{ kind: 'room' }], [{ kind: 'room' }]])
})

run('#6214 收到訊息後畫面資料更新：真的信箱欄位、真的核心；常駐連線與舊門鈴各叫醒一次，信只出現一次，兩個分頁都有', async make => {
  const waiting = [new Set(), new Set()]
  const w = await make({ inbox: () => [...waiting[0]] }, 2)
  const cores = w.tabs.map((tab, i) => {
    const core = new AsnCore({ transport: { list: async () => ({ members: [] }), inbox: async () => ({ messages: [...waiting[i]] }), ack: async () => ({}) }, store: memStore(), selfNode: ME.id, windowName: '網頁', log: () => {}, isChatVisible: async () => false })
    void tab.host.listen('relay-bell', p => { if (bellJobs(p).mail) void core.pull('bell', p?.mail ?? null) })
    return core
  })
  for (const set of waiting) set.add(MAIL)
  w.sockets[0].push(mailFrame(FIRST_SEQ))
  const shown = core => [...core.logs.values()].flat().filter(row => row.text === MAIL.body).length
  assert.ok(await until(() => cores.every(core => shown(core) === 1)))
  for (const b of w.bells) b.push({ event: 'broadcast', payload: { event: 'bell', payload: { kind: 'mail' } } })
  await settle(40)
  assert.deepEqual(w.tabs.map(t => t.rings), [[{ kind: 'mail', mail: [MAIL] }, { kind: 'mail' }], [{ kind: 'mail', mail: [{ ...MAIL, shared: true }] }, { kind: 'mail' }]])
  assert.deepEqual(cores.map(shown), [1, 1])
})

run('#6214 沒有序號或不認得的訊息當門鈴；跳號只補漏一次、游標跟上後面照樣叫醒；重複的不叫醒；本機指令略過並記一行', async make => {
  const w = await make()
  const [tab] = w.tabs
  const [s] = w.sockets
  s.push({ v: 1, t: 'msg' })
  s.push({ v: 1, t: 'mystery' })
  assert.deepEqual(tab.rings, [{ kind: null }, { kind: null }])
  const resumes = () => w.calls.filter(a => a === 'resume').length
  const asked = resumes()
  s.push(mailFrame(FIRST_SEQ))
  s.push(mailFrame(FIRST_SEQ))
  await settle()
  assert.deepEqual([resumes(), tab.rings.length], [asked + 1, 2])
  s.push(mailFrame(FIRST_SEQ + 1))
  assert.deepEqual(tab.rings.at(-1), { kind: 'mail', mail: [MAIL] })
  assert.equal(tab.storage.getItem(LINK_CURSOR_KEY), `${ME.id}:${FIRST_SEQ + 1}`)
  const before = [tab.rings.length, w.logs.length]
  s.push({ v: 1, t: 'cmd', seq: FIRST_SEQ + 2, a: 'acct_switch' })
  assert.deepEqual([tab.rings.length, w.logs.length], [before[0], before[1] + 1])
  s.push(msg(FIRST_SEQ + 3, { kind: '<img>' }))
  assert.deepEqual(tab.rings.at(-1), { kind: null })
})

run('#6214 續期：滿二十五分鐘在同一條連線送新憑證，真的 Worker 延長連線並回確認，確認不當成訊息；取不到憑證一分鐘後再試', async make => {
  const w = await make()
  const [tab] = w.tabs
  const [s] = w.sockets
  const first = JSON.parse(Buffer.from(w.issued[0].split('.')[1], 'base64url'))
  const att = { tenant: ME.tenant_id, node: ME.id, tokenExp: first.exp, connExp: Math.floor(Date.now() / 1000) + 300 }
  const server = { att, closes: [], deserializeAttachment() { return this.att }, serializeAttachment(v) { this.att = v }, close(...a) { this.closes.push(a) }, send(text) { s.push(text) } }
  const kept = new Map()
  const state = { getWebSockets: () => [server], storage: { setAlarm: async () => {}, get: async k => kept.get(k), put: async (k, v) => { kept.set(k, v) }, delete: async k => kept.delete(k), list: async () => new Map(kept) } }
  await tab.time.pass(LINK_RENEW_MS - 1)
  assert.equal(w.issued.length, 1)
  w.tokenShift = 20_000
  await tab.time.pass(1)
  const renew = s.sent.filter(f => f.t === 'renew')
  assert.deepEqual(renew, [{ t: 'renew', token: w.issued[1] }])
  const rings = tab.rings.length
  await new AccountLink(state, { ASN_LINK_ENABLED: '1', ASN_LINK_TOKEN_SECRET: SECRET }).webSocketMessage(server, JSON.stringify(renew[0]))
  assert.deepEqual(server.closes, [])
  assert.ok(server.att.connExp > att.connExp)
  assert.deepEqual([tab.rings.length, w.sockets.length, tab.services.link.state()], [rings, 1, 'connected'])
  const env = w.env
  w.env = { ASN_LINK_TOKEN_SECRET: SECRET }
  await tab.time.pass(LINK_RENEW_MS)
  assert.equal(s.sent.filter(f => f.t === 'renew').length, 1)
  w.env = env
  await tab.time.pass(LINK_RENEW_RETRY_MS)
  assert.equal(s.sent.filter(f => f.t === 'renew').length, 2)
})

run('#6214 心跳沒人回就換一條連線，同一時間還是只有一條；握手卡住二十秒就放棄重來', async make => {
  const w = await make()
  const [tab] = w.tabs
  w.pong = false
  await tab.time.pass(91_000)
  assert.deepEqual([w.sockets.length, w.open().length, w.sockets[0].closed], [2, 1, true])
  await tab.time.pass(20_000)
  assert.equal(w.sockets[1].closed, true)
})

run('#6214 /link 不能用：連續失敗到上限就停一陣子再試，不會一直打；這段期間門鈴照響', async make => {
  const w = await make({ env: { ASN_LINK_TOKEN_SECRET: 'z'.repeat(40), ASN_LINK_WEB: '1', ...INTERNAL_ENV } })
  const [tab] = w.tabs
  assert.ok(w.sockets[0].closed)
  for (let i = 1; i < LINK_MAX_FAILURES; i += 1) {
    for (let waited = 0; w.sockets.length === i && waited < 60; waited += 1) await tab.time.pass(1000)
    assert.equal(w.sockets.length, i + 1)
    assert.equal(await w.sockets.at(-1).accept(), 401)
    await settle()
  }
  await tab.time.pass(LINK_REST_MS - 1)
  assert.equal(w.sockets.length, LINK_MAX_FAILURES)
  w.bells[0].push({ event: 'broadcast', payload: { event: 'bell', payload: { kind: 'mail' } } })
  assert.deepEqual(tab.rings, [{ kind: 'mail' }])
  await tab.time.pass(1)
  assert.equal(w.sockets.length, LINK_MAX_FAILURES + 1)
})

run('#6214 後台拒發憑證：不照退避重打，停一陣子才再問；旗標收回後下次問身分就收掉', async make => {
  const refuse = () => new Response('{"error":"web_forbidden"}', { status: 403 })
  const w = await make({ issue: refuse })
  const [tab] = w.tabs
  const asked = () => w.calls.filter(a => a === 'link_token').length
  await tab.time.pass(LINK_REST_MS - 1)
  assert.deepEqual([asked(), w.sockets.length], [1, 0])
  await tab.time.pass(1)
  assert.equal(asked(), 2)
  tab.services.link.configure({ node: ME.id })
  await tab.time.pass(LINK_REST_MS * 2)
  assert.deepEqual([asked(), tab.services.link.state(), w.locks.held.size], [2, 'off', 0])
})

run('#6214 後台回 404（沒開）：問一次就停，停一陣子才再問，不開常駐連線、門鈴照響', async make => {
  const w = await make({ issue: () => new Response('{"error":"not_found"}', { status: 404 }) })
  const [tab] = w.tabs
  const asked = () => w.calls.filter(a => a === 'link_token').length
  await tab.time.pass(LINK_REST_MS - 1)
  assert.deepEqual([asked(), w.sockets.length], [1, 0])
  w.bells[0].push({ event: 'broadcast', payload: { event: 'bell', payload: { kind: 'mail' } } })
  assert.deepEqual(tab.rings, [{ kind: 'mail' }])
  await tab.time.pass(1)
  assert.equal(asked(), 2)
})

run('#6214 別的分頁轉來的叫醒種類不對：只當一般門鈴，原字不往下傳', async make => {
  const w = await make({}, 2)
  const channel = new BroadcastChannel(seatName(ME.id))
  try {
    for (const bad of [{ kind: '<img src=x>' }, { kind: 7 }, null, { kind: 'a'.repeat(33), mail: [MAIL] }]) channel.postMessage(bad)
    await until(() => w.tabs[1].rings.length === 4)
    assert.deepEqual(w.tabs[1].rings, Array(4).fill({ kind: null }))
  } finally { channel.close() }
})

test('#6214 瀏覽器沒有分頁廣播：不占名額、不領憑證、不開連線，記一行，照舊只用門鈴', async () => {
  const logs = [], calls = []
  const world = linkWorld({ channel: null })
  try {
    world.tab()
    await settle()
    logs.push(...world.logs)
    calls.push(...world.calls)
    assert.deepEqual([world.sockets.length, world.locks.held.size, world.bells.length, calls.includes('link_token')], [0, 0, 1, false])
    assert.ok(logs.some(l => l.includes('做不到只留一個分頁連線')) && !logs.some(l => l.includes('準備失敗')))
  } finally { world.end() }
})

run('#6214 瀏覽器沒有名額鎖：一條常駐連線都不開（不冒兩條的險），照舊只用門鈴並記一行', async make => {
  const w = await make({ locks: null })
  assert.equal(w.sockets.length, 0)
  assert.equal(w.bells.length, 1)
  assert.ok(w.logs.some(l => l.includes('做不到只留一個分頁連線')) && !w.logs.some(l => l.includes('準備失敗')))
})

test('#6214 游標跟著節點走：換一個登入從頭算，壞值當零；不同登入的分頁不共用名額', () => {
  const storage = memory()
  createCursorStore({ node: 'a', storage }).save(9)
  assert.equal(createCursorStore({ node: 'a', storage }).load(), 9)
  assert.equal(createCursorStore({ node: 'b', storage }).load(), 0)
  for (const bad of ['a:', 'a:-3', 'a:1.5', 'a:x', '9']) { storage.setItem(LINK_CURSOR_KEY, bad); assert.equal(createCursorStore({ node: 'a', storage }).load(), 0, bad) }
  assert.notEqual(seatName('a'), seatName('b'))
})
