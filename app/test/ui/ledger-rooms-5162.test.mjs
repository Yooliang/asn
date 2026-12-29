import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { hubOn, ROOM, roomBackend } from '../helpers/ledger-room-rig.mjs'
import { createLedgerGate } from '../../ui/lib/link/ledger-gate.mjs'
import { createMemoryLedger } from '../../ui/lib/link/ledger-memory.mjs'
import { withLedger } from '../../ui/lib/link/ledger-rooms.mjs'
import { forgetOnLeave } from '../../ui/lib/web/web-ledger.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { roomReadQuery } from '../../ui/lib/web/web-requests.mjs'
import { DEFAULT_IMPLS, transportsFor } from '../../ui/shells/transports.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

const picture = ({ hub }) => JSON.parse(JSON.stringify({ view: hub.view(ROOM), unread: hub.rowOf(ROOM)?.unread, note: hub.st.note, err: hub.st.readErr[ROOM] ?? '' }))
const openGate = ledger => { const gate = createLedgerGate({ ledger }); gate.note({ dm_rooms: true }); return gate }
const ask = (over = {}) => ({ room: ROOM, agent: null, since: 0, limit: 50, mark: false, ...over })

function dice(seed) {
  let s = seed
  return n => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n) }
}

const linesOf = t => { const lines = []; t.mock.method(console, 'info', (...a) => { lines.push(a.join(' ')) }); return lines }

function watchedLedger() {
  const touched = []
  return { touched, ledger: new Proxy({}, { get: (_, k) => () => { touched.push(String(k)) } }) }
}

function twins({ keep, visibleFrom } = {}) {
  const plainSide = roomBackend({ visibleFrom }), ledgerSide = roomBackend({ visibleFrom })
  const plain = hubOn(plainSide), led = hubOn(ledgerSide, { ledger: createMemoryLedger({ keep }) })
  const both = async run => { const a = await run(plainSide, plain.hub), b = await run(ledgerSide, led.hub); return [a, b] }
  return { plainSide, ledgerSide, plain, led, both }
}

const STEPS = [
  b => { b.say('你好') }, b => { b.mine('在嗎', { reply_to: b.last() ? { seq: b.last(), from_name: '小美', body: '引文' } : null }) }, b => { b.photo('看這張') }, b => { b.system('小美加入群組') },
  b => { for (let i = 0; i < 60; i++) b.say(`連發 ${i}`) }, b => { for (let i = 0; i < 230; i++) b.say(`大量 ${i}`) },
  b => { const own = b.rows.filter(r => r.relation === 'mine').at(-1); if (own) b.seen(own.seq) },
  b => { if (b.last()) b.woke(b.last(), [{ key: 'p:0123456789abcdef0123', name: '文文', at: 0 }]) },
]

for (const [name, opts] of [['一般', {}], ['中途加入、看不到前面', { visibleFrom: 7 }], ['記憶體只留 30 則', { keep: 30 }]]) {
  test(`群組畫面從帳本讀和從後台讀，每一步畫面都相同，也沒有多打後台：${name}`, async m => {
    const lines = linesOf(m)
    let borrowed = 0
    for (let seed = 1; seed <= 25; seed++) {
      const roll = dice(seed)
      const t = twins(opts)
      for (let i = 0; i < 12; i++) t.both(b => { b.say(`開頭 ${i}`) })
      for (let step = 0; step < 40; step++) {
        const kind = roll(12), pick = roll(3)
        await t.both(async (b, hub) => {
          if (kind < STEPS.length) { STEPS[kind](b); if (pick) { await hub.refresh(); await hub.read(ROOM, { mark: pick === 2 }) } }
          else if (kind === 8) await hub.loadOlder(ROOM)
          else if (kind === 9) await hub.read(ROOM, { force: true })
          else if (kind === 10) { const from = b.last() + 1; b.say('連線直接送來'); await hub.take([{ room: ROOM, messages: b.pushed(from) }]) }
          else { hub.st.logs[ROOM] = []; await hub.read(ROOM, { force: true, mark: pick === 2 }) }
        })
        assert.deepEqual(picture(t.led), picture(t.plain), `種子 ${seed} 第 ${step} 步（${kind}）`)
        assert.equal(t.ledgerSide.read, t.plainSide.read)
      }
      assert.equal(t.ledgerSide.calls.length, t.plainSide.calls.length)
      assert.deepEqual(lines.filter(l => l.includes('ledger')), [])
      borrowed += t.ledgerSide.calls.filter(c => c.held_to).length
    }
    assert.ok(borrowed > 25, `真的有從帳本拿（${borrowed}）`)
  })
}

test('同一段再讀一次：內文從帳本拿，後台少給內文，已讀數是新的', async () => {
  const b = roomBackend()
  b.say('一'); const own = b.mine('二'); b.photo('三')
  const { hub } = hubOn(b, { ledger: createMemoryLedger() })
  await hub.refresh(); await hub.read(ROOM)
  b.seen(own)
  hub.st.logs[ROOM] = []
  await hub.read(ROOM, { force: true })
  assert.deepEqual(b.calls.map(c => c.held_to), [undefined, 3])
  assert.deepEqual(hub.view(ROOM).map(e => e.text), ['一', '二', '三'])
  assert.equal(hub.view(ROOM)[1].rd.n, 1)
  assert.equal(hub.view(ROOM)[2].photos.length, 1)
})

test('連線送來的那則先落進帳本，下一次讀就不再跟後台要內文', async () => {
  const b = roomBackend()
  b.say('一')
  const { hub } = hubOn(b, { ledger: createMemoryLedger() })
  await hub.refresh(); await hub.read(ROOM)
  b.say('二')
  assert.equal(await hub.take([{ room: ROOM, messages: b.pushed(2) }]), true)
  await hub.refresh(); await hub.read(ROOM, { mark: true })
  assert.deepEqual(b.calls.at(-1), ask({ since: 1, limit: 200, mark: true, held_to: 2 }))
  assert.deepEqual(hub.view(ROOM).map(e => e.text), ['一', '二'])
})

test('開關關著：交給後台的參數和現在逐字相同，帳本一個字都不碰', async () => {
  const b = roomBackend()
  b.on = false
  b.say('一')
  const { ledger, touched } = watchedLedger()
  const { hub } = hubOn(b, { ledger })
  await hub.refresh(); await hub.read(ROOM, { mark: false })
  b.say('二')
  await hub.take([{ room: ROOM, messages: b.pushed(2) }])
  assert.deepEqual(b.calls, [ask(), ask({ since: 1, limit: 200, mark: true })])
  assert.deepEqual(touched, [])
})

test('帳本不收的那一段記一行，畫面照後台的走', async t => {
  const b = roomBackend(), lines = linesOf(t)
  b.say('一', { at: '不是時間' })
  const { hub } = hubOn(b, { ledger: createMemoryLedger() })
  await hub.refresh(); await hub.read(ROOM)
  assert.deepEqual(hub.view(ROOM).map(e => e.text), ['一'])
  assert.deepEqual(lines, [`[ASN] ledger did not take 1 row(s) of ${ROOM} after 0`])
})

test('用別人的身分代讀的不進帳本，也不從帳本拿', async () => {
  const seen = [], { ledger, touched } = watchedLedger()
  const api = withLedger({ read: async a => { seen.push(a); return { messages: [], last_seq: 0 } } }, openGate(ledger))
  await api.read(ask({ agent: '文文' }))
  assert.deepEqual(seen, [ask({ agent: '文文' })])
  assert.deepEqual(touched, [])
})

test('帳本少一則：整段再跟後台要一次，記一行；舊後台不認得參數就照給的用', async t => {
  const b = roomBackend(), lines = linesOf(t)
  b.say('一'); b.say('二')
  const holey = { read: () => ({ ok: true, messages: [{ seq: 2, msg: { body: '二' } }], missing: [] }), take: () => true }
  const { hub } = hubOn(b, { ledger: holey })
  await hub.refresh(); await hub.read(ROOM)
  assert.deepEqual(b.calls.map(c => c.held_to), [2, undefined])
  assert.deepEqual(hub.view(ROOM).map(e => e.text), ['一', '二'])
  assert.equal(lines.length, 1)
  const old = withLedger({ read: async () => ({ messages: [{ seq: 2, body: '後台的字' }], last_seq: 2 }) }, openGate(holey))
  assert.equal((await old.read(ask())).messages[0].body, '後台的字')
  assert.equal(lines.length, 1)
})

test('帳本讀寫出錯：畫面照後台的走，錯誤寫進記錄', async t => {
  const b = roomBackend(), lines = linesOf(t)
  b.say('一')
  const broken = { read: () => { throw new Error('disk') }, take: async () => { throw new Error('disk') } }
  const { hub } = hubOn(b, { ledger: broken })
  await hub.refresh(); await hub.read(ROOM)
  assert.deepEqual(hub.view(ROOM).map(e => e.text), ['一'])
  assert.equal(lines.length, 2)
})

test('後台說已經不是成員：那一格從帳本拿掉，錯誤照樣往外丟', async () => {
  const ledger = createMemoryLedger()
  let fail = false
  const api = withLedger({ read: async a => { if (fail) throw new Error('HTTP 403 not_member'); return { messages: [{ seq: 1, from: 'x:a', body: '一', at: '2026-12-29T01:00:00Z' }].filter(m => m.seq > a.since), last_seq: 1 } } }, openGate(ledger))
  await api.read(ask())
  assert.equal(ledger.read(ROOM, { from: 1, to: 9 }).messages.length, 1)
  fail = true
  await assert.rejects(api.read(ask()), /not_member/)
  assert.equal(ledger.read(ROOM, { from: 1, to: 9 }).messages.length, 0)
})

test('退出之後，更早送出、較晚回來的回應不會寫回帳本', async () => {
  const ledger = createMemoryLedger()
  const answers = []
  const api = withLedger({ read: () => new Promise((ok, no) => { answers.push({ ok, no }) }) }, openGate(ledger))
  const early = api.read(ask()), late = api.read(ask())
  await new Promise(setImmediate)
  answers[1].no(new Error('HTTP 403 not_member'))
  await assert.rejects(late, /not_member/)
  answers[0].ok(one('甲的'))
  await early
  assert.equal(ledger.read(ROOM, { from: 1, to: 9 }).messages.length, 0)
})

test('網頁的憑證讀不懂：登入照走不丟錯，記憶體那份清掉', t => {
  const lines = linesOf(t)
  const session = createWebSession({ storage: null })
  session.setToken(token('u1'))
  let cleared = 0
  forgetOnLeave(session, () => { cleared += 1 })
  session.setToken('a.b.c')
  assert.equal(cleared, 1)
  assert.equal(lines.length, 1)
})

const token = sub => `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`
const one = body => ({ messages: [{ seq: 1, from: 'x:a', body, at: '2026-12-29T01:00:00Z' }], last_seq: 1 })

test('網頁登出、換帳號：記憶體那份清掉；同一個人換新憑證不清', async () => {
  const session = createWebSession({ storage: null })
  const ledger = createMemoryLedger()
  const gate = openGate(ledger)
  const api = withLedger({ read: async () => one('甲的') }, gate)
  session.setToken(token('u1'))
  forgetOnLeave(session, gate.forget)
  const kept = () => ledger.read(ROOM, { from: 1, to: 9 }).messages.length
  await api.read(ask())
  session.setToken(token('u1'))
  assert.equal(kept(), 1)
  session.clearToken()
  assert.equal(kept(), 0)
  session.setToken(token('u1'))
  await api.read(ask())
  session.setToken(token('u2'))
  assert.equal(kept(), 0)
})

test('登出時還在路上的回應，回來後不會再寫進帳本', async () => {
  const ledger = createMemoryLedger()
  let answer
  const gate = openGate(ledger)
  const api = withLedger({ read: () => new Promise(done => { answer = done }) }, gate)
  const waiting = api.read(ask())
  await new Promise(setImmediate)
  gate.forget()
  answer(one('甲的'))
  await waiting
  assert.equal(ledger.read(ROOM, { from: 1, to: 9 }).messages.length, 0)
})

test('記憶體裡一個對話最多留幾則：超過就丟最舊的，並說前面沒有', () => {
  const ledger = createMemoryLedger({ keep: 3 })
  const messages = [1, 2, 3, 4, 5].map(seq => ({ seq, from: 'x:a', body: `${seq}`, at: '2026-12-29T01:00:00Z' }))
  ledger.take(ROOM, { since: 0, messages, last_seq: 5, full: false })
  const got = ledger.read(ROOM, { from: 1, to: 9 })
  assert.deepEqual([got.messages.map(m => m.seq), got.missing], [[3, 4, 5], [[1, 2]]])
})

test('網頁問後台時帶上帳本已有到第幾則；沒有就不帶', () => {
  assert.equal(roomReadQuery(ask({ held_to: 7 })).held_to, 7)
  for (const held_to of [undefined, 0, -1, 1.5, '7']) assert.equal('held_to' in roomReadQuery(ask({ held_to })), false)
})

test('網頁的傳輸層自己接上帳本，登出就清；電腦、手機還沒接，照舊直接讀後台', async () => {
  const b = roomBackend()
  b.say('一')
  const impls = { ...DEFAULT_IMPLS, web: { ...DEFAULT_IMPLS.web, rooms: { ...DEFAULT_IMPLS.web.rooms, rooms: () => b.rooms(), read: a => b.readRoom(a) } } }
  const web = transportsFor(capsWeb, impls)
  await web.rooms.rooms()
  await web.rooms.read(ask()); await web.rooms.read(ask())
  web.forgetLedger()
  await web.rooms.read(ask())
  assert.deepEqual(b.calls.map(c => c.held_to), [undefined, 1, undefined])
  assert.equal(transportsFor(capsDesktop).rooms, DEFAULT_IMPLS.desktop.rooms)
  assert.equal(transportsFor(capsAndroid).rooms, DEFAULT_IMPLS.phone.rooms)
  const page = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(page, /if \(isWeb\) forgetOnLeave\(webSession, forgetLedger\)/)
})
