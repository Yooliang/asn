import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWebTabs, tabScope, GIVEN_MAX } from '../../ui/lib/web/web-tabs.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createWebServices } from '../../ui/lib/web/web-services.mjs'
import { createPresence, STAY_AGAIN_MS } from '../../ui/lib/web/web-presence.mjs'
import { BELL_EVENT } from '../../ui/lib/web/web-bell.mjs'
import { patchWithFallback } from '../../ui/lib/settings/settings-save.mjs'
import { rememberSaved } from '../../ui/lib/settings/settings-changed.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { fid, withCodes } from '../fake-relay.mjs'
import { memStore } from '../helpers.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const hall = () => {
  const all = []
  return () => { const c = { onmessage: null, postMessage: d => { for (const o of all) if (o !== c) o.onmessage?.({ data: structuredClone(d) }) } }; all.push(c); return c }
}
const mail = (...ids) => ids.map(id => ({ id, body: `內容${id}` }))
const server = (...ids) => { const s = { inbox: mail(...ids), reads: 0 }; s.read = async () => { s.reads++; return { messages: [...s.inbox] } }; s.ack = () => { s.inbox = [] }; return s }
const idsOf = out => out.messages.map(m => m.id)
const session = { signedIn: () => true, onChange: () => {}, deviceId: () => 'n1' }

test('#7680 兩個分頁：先收走並確認的那一頁，會把信交給另一頁，另一頁也收得到，而且只收一次', async () => {
  const join = hall(), s = server('m1', 'm2')
  const a = createWebTabs({ channel: join(), scope: () => 'n1' }), b = createWebTabs({ channel: join(), scope: () => 'n1' })
  let rang = 0
  b.onMail(() => rang++)
  assert.deepEqual(idsOf(await a.inbox(s.read)), ['m1', 'm2'])
  s.ack()
  assert.equal(rang, 1)
  assert.deepEqual(idsOf(await b.inbox(s.read)), ['m1', 'm2'])
  assert.deepEqual(idsOf(await b.inbox(s.read)), [])
  assert.deepEqual(idsOf(await a.inbox(s.read)), [], '交出去的不會再繞回來')
})

test('#7680 兩個分頁同時收到同一封：不重複、也不多讀一次後台', async () => {
  const join = hall(), s = server('m1')
  const a = createWebTabs({ channel: join(), scope: () => 'n1' }), b = createWebTabs({ channel: join(), scope: () => 'n1' })
  let rang = 0
  a.onMail(() => rang++); b.onMail(() => rang++)
  const [ra, rb] = await Promise.all([a.inbox(s.read), b.inbox(s.read)])
  assert.deepEqual([idsOf(ra), idsOf(rb)], [['m1'], ['m1']])
  assert.equal(rang, 0)
  s.ack()
  assert.deepEqual([idsOf(await a.inbox(s.read)), idsOf(await b.inbox(s.read))], [[], []])
})

test('#7680 後台再給一次還沒確認的信照樣交出去；讀後台失敗時，別頁交來的信留到下次', async () => {
  const join = hall(), s = server('m1')
  const a = createWebTabs({ channel: join(), scope: () => 'n1' }), b = createWebTabs({ channel: join(), scope: () => 'n1' })
  await a.inbox(s.read)
  assert.deepEqual(idsOf(await a.inbox(s.read)), ['m1'])
  s.ack()
  await assert.rejects(b.inbox(async () => { throw new Error('斷線') }), /斷線/)
  assert.deepEqual(idsOf(await b.inbox(s.read)), ['m1'])
})

test('#7680 另一個登入身分的分頁、看不懂的內容都不收；記住的編號有上限', async () => {
  const join = hall(), s = server('m1')
  const a = createWebTabs({ channel: join(), scope: () => 'n1' }), other = createWebTabs({ channel: join(), scope: () => 'n2' })
  await a.inbox(s.read)
  s.ack()
  assert.deepEqual(idsOf(await other.inbox(s.read)), [])
  const c = join(), d = createWebTabs({ channel: join(), scope: () => 'n1' })
  for (const bad of [null, 1, { scope: 'n1' }, { scope: 'n1', mail: 'x' }, { scope: 'n1', mail: [null, { id: 3 }] }]) c.postMessage(bad)
  assert.deepEqual(idsOf(await d.inbox(s.read)), [])
  const many = server(...Array.from({ length: GIVEN_MAX + 1 }, (_, i) => `x${i}`))
  await d.inbox(many.read)
  c.postMessage({ scope: 'n1', mail: mail('x0', `x${GIVEN_MAX}`) })
  assert.deepEqual(idsOf(await d.inbox(server().read)), ['x0'], '最舊的那個編號忘掉了，最新的還記得')
})

test('#7680 分頁的互通範圍：瀏覽器代號加登入的帳號；沒登入、憑證讀不出來都不互通', () => {
  const b64 = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')
  const of = (token, device = 'n1') => ({ token: () => token, deviceId: () => device }), jwt = v => `${b64({})}.${b64(v)}.x`
  const logs = [], log = (...a) => logs.push(a.join(' '))
  assert.equal(tabScope(of(jwt({ sub: 'u1' })), log), 'n1/u1')
  assert.notEqual(tabScope(of(jwt({ sub: 'u1' })), log), tabScope(of(jwt({ sub: 'u2' })), log))
  assert.notEqual(tabScope(of(jwt({ sub: 'u1' })), log), tabScope(of(jwt({ sub: 'u1' }), 'n2'), log))
  assert.deepEqual([tabScope(of(''), log), tabScope(of(jwt({ email: 'a@b.c' })), log)], ['', 'n1/a@b.c'])
  assert.deepEqual(logs, [])
  assert.equal(tabScope(of(jwt('not json')), log), '')
  assert.equal(logs.length, 1)
})

test('#7680 互通範圍是空的分頁不交出去也不收，也不說自己要關了；之後有了才開始', async () => {
  const join = hall(), s = server('m1')
  let scope = '', left = 0, rang = 0
  const a = createWebTabs({ channel: join(), scope: () => scope }), b = createWebTabs({ channel: join(), scope: () => 'n1' }), c = createWebTabs({ channel: join(), scope: () => scope })
  c.onLeave(() => left++)
  b.onLeave(() => left++); b.onMail(() => rang++); c.onMail(() => rang++)
  assert.deepEqual(idsOf(await a.inbox(s.read)), ['m1'])
  a.leaving()
  await b.inbox(server('m2').read)
  assert.deepEqual([left, rang], [0, 0])
  const raw = join(), heard = []
  raw.onmessage = ({ data }) => heard.push(data)
  await a.inbox(server('m3').read)
  a.leaving()
  raw.postMessage({ scope: '', leaving: true, mail: mail('m9') })
  assert.deepEqual([heard, left, rang], [[], 0, 0])
  assert.deepEqual(idsOf(await a.inbox(async () => { scope = 'n1'; return s.read() })), ['m1'])
  assert.equal(rang, 2)
  assert.deepEqual(idsOf(await b.inbox(server().read)), ['m1'])
})

test('#7680 互通範圍換掉：先前別頁交來還沒收的、記過的編號都清掉', async () => {
  const join = hall(), s = server('m1')
  let scope = 'n1'
  const a = createWebTabs({ channel: join(), scope: () => 'n1' }), b = createWebTabs({ channel: join(), scope: () => scope })
  await a.inbox(s.read)
  scope = ''
  assert.deepEqual(idsOf(await b.inbox(server().read)), [], '沒登入時不拿出來')
  scope = 'n1x'
  assert.deepEqual(idsOf(await b.inbox(server().read)), [])
  scope = 'n1'
  const again = createWebTabs({ channel: join(), scope: () => 'n1' })
  await b.inbox(server('m2').read)
  scope = 'n1x'
  await b.inbox(server().read)
  scope = 'n1'
  await again.inbox(server('m2').read)
  assert.deepEqual(idsOf(await b.inbox(server().read)), ['m2'])
})

test('#7680 讀後台讀到一半互通範圍換掉：讀回來的只給這一頁，不交給別頁', async () => {
  const join = hall(), s = server('m1')
  let scope = 'n1'
  const a = createWebTabs({ channel: join(), scope: () => scope }), old = createWebTabs({ channel: join(), scope: () => 'n1' }), next = createWebTabs({ channel: join(), scope: () => 'n1x' })
  let rang = 0
  old.onMail(() => rang++); next.onMail(() => rang++)
  assert.deepEqual(idsOf(await a.inbox(async () => { const out = await s.read(); scope = 'n1x'; return out })), ['m1'])
  assert.equal(rang, 0)
  await a.inbox(async () => { scope = ''; return s.read() })
  assert.equal(rang, 0)
})

test('#7680 沒有分頁通道的瀏覽器照常收信', async () => {
  const s = server('m1')
  assert.deepEqual(idsOf(await createWebTabs({ channel: null, scope: () => 'n1' }).inbox(s.read)), ['m1'])
})

test('#7680 網頁主機收信走分頁交換；別頁交來信時當成門鈴響', async () => {
  const s = server('m1'), join = hall()
  const backend = { call: async action => { assert.equal(action, 'inbox'); return s.read() }, ping: async () => {} }
  const a = createWebTabs({ channel: join(), scope: () => 'n1' }), b = createWebTabs({ channel: join(), scope: () => 'n1' })
  const rung = []
  const services = createWebServices({ backend, session: { ...session, signedIn: () => true }, base: 'https://x.test', anon: 'k', version: '1', screen: { visible: () => true, onVisibility: () => {} }, emit: (e, p) => rung.push([e, p]), win: { addEventListener: () => {}, removeEventListener: () => {} }, bellDeps: { makeSocket: () => ({ send() {}, close() {} }), setTimer: () => 0, log: () => {} }, tabs: b })
  services.sync(false)
  await createWebHost({ backend, tabs: a }).invoke('relay_inbox')
  s.ack()
  assert.deepEqual(rung, [[BELL_EVENT, { kind: 'mail' }]])
  assert.deepEqual(idsOf(await createWebHost({ backend, tabs: b }).invoke('relay_inbox')), ['m1'])
})

test('#7680 別頁交來的信不再跟後台說收到了；自己收的、後台又給一次的照常說', async () => {
  const [m1, m2] = [1, 2].map(n => `00000000-0000-4000-8000-00000000000${n}`)
  const s = server(m1), join = hall(), acked = []
  const backend = { call: async (action, args) => { if (action === 'ack') { acked.push(args.body.ids); s.ack(); return {} } return s.read() } }
  const [a, b] = [1, 2].map(() => createWebHost({ backend, tabs: createWebTabs({ channel: join(), scope: () => 'n1' }) }))
  const [mine] = (await a.invoke('relay_inbox')).messages
  assert.equal('shared' in mine, false)
  await a.invoke('relay_ack', { ids: [m1] })
  const [given] = (await b.invoke('relay_inbox')).messages
  assert.equal(given.shared, true)
  s.inbox = mail(m2)
  await b.invoke('relay_inbox')
  await b.invoke('relay_ack', { ids: [m1, m2] })
  assert.deepEqual(acked, [[m1], [m2]])
  await a.invoke('relay_inbox')
  await a.invoke('relay_ack', { ids: [m2] })
  assert.deepEqual(acked, [[m1], [m2]], '只有別頁交來的就不送請求')
  s.inbox = mail(m1)
  await b.invoke('relay_inbox')
  await b.invoke('relay_ack', { ids: [m1] })
  assert.deepEqual(acked.at(-1), [m1], '後台還在等確認的照常確認')
})

test('#7680 兩個分頁同時去收同一封：先收到的那一頁提醒並回報，另一頁算別頁交來的', async () => {
  const join = hall(), s = server('m1'), acks = []
  const [a, b] = [1, 2].map(() => createWebTabs({ channel: join(), scope: () => 'n1' }))
  const [first, second] = await Promise.all([a.inbox(s.read), b.inbox(s.read)])
  assert.deepEqual([first, second].map(r => r.messages.map(m => [m.id, m.shared === true])), [[['m1', false]], [['m1', true]]])
  for (const [name, tab] of [['a', a], ['b', b]]) await tab.ack(['m1'], async ids => { acks.push([name, ids]) })
  assert.deepEqual(acks, [['a', ['m1']]])
})

test('#7680 三個分頁：已經拿過的那封，第三頁晚一點又交來也不再收', async () => {
  const join = hall(), s = server('m1')
  const [a, b, c] = [1, 2, 3].map(() => createWebTabs({ channel: join(), scope: () => 'n1' }))
  await a.inbox(s.read)
  assert.deepEqual(idsOf(await b.inbox(server().read)), ['m1'])
  await c.inbox(s.read)
  assert.deepEqual(idsOf(await b.inbox(server().read)), [])
})

test('#7680 別頁交來的信：進對話、算未讀，不再響一次也不跳通知；自己收的照常提醒', async t => {
  const from = withCodes({ id: 'w1', name: '書房電腦', kind: 'claude', agents: [{ name: '小助手', status: 'idle', engine: 'claude', detail: null }], offline_agents: [], archived_keys: [] })
  const letter = (n, more = {}) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, from_node: 'w1', from_agent: '小助手', from_partner_id: from.agents[0].partner_id, to_agent: '網頁', body: `第 ${n} 封`, created_at: new Date().toISOString(), ...more })
  let box = []
  const core = new AsnCore({ transport: { list: async () => ({ members: [from] }), inbox: async () => ({ messages: box.splice(0) }), ack: async () => {} }, store: memStore(), selfNode: 'n1', windowName: '網頁', isChatVisible: async () => false, log: () => {} })
  t.after(() => core.stop())
  const notes = []
  core.on('notify', n => notes.push(n.line))
  await core.refreshRoster()
  const unread = () => core.friends.get(fid('w1', '小助手')).unread
  box = [letter(1, { shared: true })]
  await core.pull('test')
  assert.equal(unread(), 1)
  assert.deepEqual(notes, [])
  box = [2, 3, 4, 5].map(n => letter(n, { shared: true, spooled: true }))
  await core.pull('test')
  assert.equal(unread(), 5)
  assert.deepEqual(notes, [], '一次很多封也不跳摘要')
  box = [letter(6)]
  await core.pull('test')
  assert.equal(unread(), 6)
  assert.deepEqual(notes, ['第 6 封'])
})

test('#7680 常駐連線送到每一頁、別頁又從後台拉到同一封交過來：每一頁都只算一則未讀', async t => {
  const from = withCodes({ id: 'w1', name: '書房電腦', kind: 'claude', agents: [{ name: '小助手', status: 'idle', engine: 'claude', detail: null }], offline_agents: [], archived_keys: [] })
  const letter = n => ({ id: `00000000-0000-4000-8000-00000000000${n}`, from_node: 'w1', from_agent: '小助手', from_partner_id: from.agents[0].partner_id, to_agent: '網頁', body: `第 ${n} 封`, created_at: new Date().toISOString() })
  const join = hall(), sent = letter(1)
  let box = [sent], hold = null
  const acked = []
  const page = async () => {
    const tabs = createWebTabs({ channel: join(), scope: () => 'n1' })
    const read = async () => { const messages = [...box]; await hold; return { messages } }
    const core = new AsnCore({ transport: { list: async () => ({ members: [from] }), inbox: () => tabs.inbox(read), ack: ids => tabs.ack(ids, async own => { acked.push(...own); box = box.filter(m => !own.includes(m.id)) }) }, store: memStore(), selfNode: 'n1', windowName: '網頁', isChatVisible: async () => false, log: () => {} })
    t.after(() => core.stop())
    const rang = []
    tabs.onMail(() => rang.push(core.pull('bell')))
    await core.refreshRoster()
    return { core, rang, unread: () => core.friends.get(fid('w1', '小助手')).unread, texts: () => core.logs.get(fid('w1', '小助手')).filter(l => l.text?.startsWith('第')).length }
  }
  const back = await page(), front = await page()
  let go
  hold = new Promise(r => { go = r })
  const pulling = front.core.pull('bell')
  await back.core.pull('link', [sent])
  await front.core.pull('link', [sent])
  assert.equal(back.unread(), 1)
  go()
  await pulling
  assert.equal(back.rang.length, 1, '前景那頁真的把同一封交過來了')
  await Promise.all(back.rang)
  assert.deepEqual([back.unread(), front.unread()], [1, 1])
  hold = null
  box = [letter(2)]
  await front.core.pull('bell')
  await Promise.all(back.rang)
  assert.deepEqual([back.unread(), front.unread()], [2, 2], '連線沒送到的那封照樣收別頁交來的')
  assert.deepEqual([...new Set(acked)], [sent.id, letter(2).id])
})

test('#7680 關掉其中一個分頁：還開著的那一頁馬上再回報在線，三秒後再補一次', async () => {
  const join = hall(), sent = [], timers = []
  const open = name => {
    const heard = {}
    const p = createPresence({ backend: { ping: async (a, { body }) => { sent.push([name, body.status]) } }, session, version: '1', screen: { visible: () => true, onVisibility: () => {} }, win: { addEventListener: (e, f) => { heard[e] = f }, removeEventListener: () => {} }, setTimer: () => 1, clearTimer: () => {}, tabs: createWebTabs({ channel: join(), scope: () => 'n1' }), later: (f, ms) => timers.push([f, ms]) })
    p.start()
    return { p, close: () => heard.pagehide() }
  }
  const a = open('A'), b = open('B')
  sent.length = 0
  a.close()
  assert.deepEqual(sent, [['A', 'offline'], ['B', 'online']])
  assert.equal(timers.length, 1)
  assert.equal(timers[0][1], STAY_AGAIN_MS)
  timers[0][0]()
  assert.deepEqual(sent.at(-1), ['B', 'online'])
  b.p.stop()
  timers[0][0]()
  assert.equal(sent.length, 3, '已經登出的分頁不再說自己在線')
})

test('#7680 設定只送真的改過的欄位：另一個分頁剛改的不會被蓋回去', async () => {
  const disk = memStore({ skin: 'aero', sortBy: 'recent', session: { tabs: [] } })
  const tab = async () => { const mine = await disk.load(), store = { ...disk, patch: f => disk.patch(f) }; rememberSaved(store, mine); return { save: f => patchWithFallback(store, { ...mine, ...f }) } }
  const a = await tab(), b = await tab()
  await a.save({ skin: 'line' })
  await b.save({ session: { tabs: ['x'] } })
  assert.deepEqual(await disk.load(), { skin: 'line', sortBy: 'recent', session: { tabs: ['x'] } })
  const n = disk.patches.length
  await b.save({ session: { tabs: ['x'] } })
  assert.equal(disk.patches.length, n, '沒有改就不寫')
  await b.save({ sortBy: undefined })
  assert.equal('sortBy' in (await disk.load()), false)
})

test('#7680 沒存成的欄位下次還會送；存到一半又改回來，最後以新的為準', async () => {
  const store = memStore({ skin: 'aero' }), real = store.patch
  rememberSaved(store, { skin: 'aero' })
  store.patch = async () => { throw new Error('壞了') }
  await assert.rejects(patchWithFallback(store, { skin: 'line' }), /壞了/)
  store.patch = real
  await patchWithFallback(store, { skin: 'line' })
  assert.equal((await store.load()).skin, 'line')
  const first = patchWithFallback(store, { skin: 'modern' })
  await patchWithFallback(store, { skin: 'line' })
  await first
  assert.equal((await store.load()).skin, 'line')
})

test('#7680 名單頁啟動時記住讀到的設定；網頁啟動時接上分頁交換', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /rememberSaved\(meStore, savedMe\)/)
  const boot = jsSource('ui/lib/web/web-boot.mjs')
  assert.match(boot, /createWebTabs\(\{ scope: \(\) => tabScope\(webSession\) \}\)/)
  assert.match(boot, /createWebHost\(\{ backend, tabs,/)
  assert.match(boot, /createWebServices\(\{[^}]*\btabs \}\)/)
})
