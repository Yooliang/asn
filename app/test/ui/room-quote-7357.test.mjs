import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { LiffApp, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
warm.unmount()

const soon = globalThis.setTimeout
const flashStays = { requestAnimationFrame: f => soon(f), setTimeout: (f, ms = 0, ...a) => (ms >= 1000 ? 0 : soon(f, ms, ...a)) }

const G = 'g0123456789ab', LAST = 130
const me = { key: '~u:u1', label: '我', member_kind: 'human', mine: true }
const ai = { key: 'W~甲', label: '甲', member_kind: 'ai', mine: true }

function backend({ visibleFrom = 1, expired = 0, goneAfterRead = false, page = 200, late = () => null } = {}) {
  const from = Math.max(visibleFrom, expired + 1)
  const quote = () => (from <= 7 || goneAfterRead ? { seq: 7, from: 'W~甲', from_kind: 'ai', from_label: '甲', excerpt: '好' } : null)
  const row = seq => ({ seq, body: seq === LAST ? '↩ 回覆 甲：好\n照這則做' : seq === 7 || seq === 100 ? '好' : `第 ${seq} 則`, from: 'W~甲', from_kind: 'ai', at: '2026-12-24T00:00:00Z', reply_to: seq === LAST ? quote() : null })
  return async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [{ id: G, name: '客戶群', last_seq: LAST, mine: [{ member: '~u:u1', unread: 0 }], members: [me, ai] }], left_rooms: [] }
    if (cmd !== 'relay_room_read') return {}
    await late(args)
    const messages = []
    for (let s = Math.max(args.since + 1, from); s <= LAST && messages.length < (args.since < 80 ? Math.min(args.limit, page) : args.limit); s++) messages.push(row(s))
    return { messages, last_seq: LAST }
  }
}

const flashed = []
const watchFlash = m => {
  flashed.length = 0
  const P = m.window.HTMLElement.prototype
  P.scrollIntoView = function () { flashed.push(this.textContent.replace(/\s+/g, ' ').trim()) }
}
const settle = async m => { for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }
const texts = m => m.findAll('.msg[data-i] .m-body').map(e => e.textContent.trim())

async function open(call) {
  const hub = createRoomHub({ invoke: call, groupApi: createGroupApi(call), selfNode: 'T', windowName: 'w', visible: () => true })
  await hub.open(G)
  let props = null
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: roomPseudoFriend(hub.rowOf(G)), log: hub.view(G), active: true, noBar: true,
    loadOlder: async (id, opts) => { const r = Number.isInteger(opts?.toSeq) ? await hub.loadBack(G, opts.toSeq) : { more: false, added: 0 }; props.log = hub.view(G); return r } })),
  { globals: flashStays })
  watchFlash(m)
  return Object.assign(m, { hub, props })
}

test('#7357 群組點引用：原訊息還沒載入就往前載，跳到那一則，不跳到同一個人同樣字的另一則', async () => {
  const m = await open(backend())
  try {
    assert.equal(texts(m).length, 50)
    await m.trigger(m.find('.quote'), 'click')
    await settle(m)
    assert.equal(texts(m).length, LAST - 6)
    assert.equal(texts(m)[0], '好')
    assert.equal(m.find('.msg.flash')?.getAttribute('data-i'), '0')
  } finally { m.unmount() }
})

const TOO_OLD = '這則太舊，載不到。'
const tooOld = async m => {
  assert.equal(m.find('.quote').textContent.replace(/\s+/g, ''), '甲好', '引用照樣看得到是哪一句')
  const n = texts(m).length
  await m.trigger(m.find('.quote'), 'click')
  await settle(m)
  assert.equal(texts(m).length, n)
  assert.equal(m.findAll('.msg.flash').length, 0, '不跳到同樣字的另一則')
  assert.equal(m.container.textContent.includes(TOO_OLD), true, TOO_OLD)
  assert.doesNotMatch(m.container.textContent, /找不到原訊息/)
}
for (const [why, opts] of [['在加入以前', { visibleFrom: 60 }], ['已經過期', { expired: 59 }]]) {
  test(`#7357 群組點引用：原訊息${why}（後台不給編號），說太舊載不到`, async () => {
    const m = await open(backend(opts))
    try { await tooOld(m) } finally { m.unmount() }
  })
}

async function openLiff(call) {
  let app = null
  const m = mountComponent({ components: { LiffApp }, setup() { app = createLiffApp({ hostCall: call, nav() {}, reactive: globalThis.Vue.reactive, every: () => 0 }); return { app } }, template: '<LiffApp :app="app"/>' }, {}, { globals: flashStays })
  m.app.component('chat-pane', ChatPane)
  await app.open({ kind: 'room', id: G })
  await settle(m)
  watchFlash(m)
  return m
}

test('#7357 LINE 入口點引用也載得到；原訊息在加入以前一樣說太舊載不到', async () => {
  const m = await openLiff(backend())
  try {
    await m.trigger(m.find('.quote'), 'click')
    await settle(m)
    assert.equal(texts(m)[0], '好')
    assert.equal(m.find('.msg.flash')?.getAttribute('data-i'), '0')
  } finally { m.unmount() }
  const old = await openLiff(backend({ visibleFrom: 60 }))
  try { await tooOld(old) } finally { old.unmount() }
})

test('#7357 往前載到一半斷線：不留缺口，畫面停在原處；再點一次就到', async () => {
  let fail = true
  const m = await open(backend({ page: 30, late: args => { if (fail && args.since > 6 && args.since < 80 && args.limit < 60) throw new Error('HTTP 500') } }))
  const box = m.find('.msgs'), seqs = () => m.hub.st.logs[G].map(e => e.seq)
  try {
    Object.defineProperty(box, 'scrollHeight', { get: () => m.hub.st.logs[G].length * 40 })
    box.scrollTop = 900
    await m.trigger(m.find('.quote'), 'click')
    await settle(m)
    assert.deepEqual([seqs()[0], seqs().length, box.scrollTop], [81, 50, 900])
    assert.match(m.container.textContent, /載入失敗，請稍後再試。/)
    fail = false
    await m.trigger(m.find('.quote'), 'click')
    await settle(m)
    assert.deepEqual([seqs()[0], seqs().length], [7, LAST - 6])
    assert.equal(m.find('.msg.flash')?.getAttribute('data-i'), '0')
  } finally { m.unmount() }
})

test('#7357 往前載的時候原本的紀錄換成新的一段：這次不接，不留缺口', async () => {
  let m = null
  m = await open(backend({ late: args => { if (m && args.limit < 200 && args.since === 6) m.hub.st.logs[G] = m.hub.st.logs[G].slice(20) } }))
  try {
    assert.deepEqual(await m.hub.loadBack(G, 7), { found: false, error: true })
    assert.equal(m.hub.st.logs[G][0].seq, 101)
    assert.deepEqual(await m.hub.loadBack(G, 8), { found: true })
    assert.equal(m.hub.st.logs[G].length, LAST - 7)
  } finally { m.unmount() }
})

test('#7357 往前載而找不到原訊息：看到的那一段停在原處，說太舊載不到', async () => {
  const m = await open(backend({ expired: 59, goneAfterRead: true }))
  const box = m.find('.msgs')
  try {
    Object.defineProperty(box, 'scrollHeight', { get: () => m.hub.st.logs[G].length * 40 })
    box.scrollTop = 900
    await m.trigger(m.find('.quote'), 'click')
    await settle(m)
    assert.equal(box.scrollTop, 900 + 21 * 40)
    assert.equal(m.container.textContent.includes(TOO_OLD), true)
  } finally { m.unmount() }
})

test('#7357 連點兩則引用：停在後點的那一則', async () => {
  let release = null
  const m = await open(backend({ late: args => (args.since === 6 ? new Promise(r => { release = r }) : null) }))
  try {
    const later = m.findAll('.msg[data-i]')[20]
    await m.trigger(m.find('.quote'), 'click')
    await settle(m)
    const log = m.props.log.slice()
    log[30] = { ...log[30], reply: { seq: log[20].seq, author: '甲', excerpt: later.querySelector('.m-body').textContent.trim() } }
    m.props.log = log
    await settle(m)
    await m.trigger(m.findAll('.quote')[0], 'click')
    await settle(m)
    release()
    await settle(m)
    assert.deepEqual(m.findAll('.msg.flash').map(e => e.querySelector('.m-body').textContent.trim()), ['第 101 則'])
    assert.equal(m.hub.st.logs[G].length, LAST - 6)
  } finally { m.unmount() }
})

test('#7357 聊天視窗：往前載到那一則的回報，不會被同一個群組的另一次回報頂掉', async () => {
  const src = fs.readFileSync(new URL('../../ui/pages/chat/chat.js', import.meta.url), 'utf8')
  const code = /const loadOlder = (\(fid, opts\) => new Promise[\s\S]*?\n    \}\))/.exec(src)[1]
  const subs = new Set(), sent = []
  const eventHub = { subscribe: (_, f) => { subs.add(f); return () => subs.delete(f) }, readyFor: async () => {} }
  const loadOlder = new Function('eventHub', 'emit', 'setTimeout', 'clearTimeout', `return ${code}`)(eventHub, (_, c) => sent.push(c), () => 0, () => {})
  const list = fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8')
  const reply = new Function('c', 'loadOlder', 'emit', `return (async () => { ${/c\.op === 'older'\) \{ (.*?) \}\n/.exec(list)[1]} })()`)
  const answer = (c, r) => reply(c, async () => r, (_, x) => { for (const f of [...subs]) f(x) })
  const got = []
  const jump = loadOlder('room:g', { toSeq: 7 }).then(r => got.push(['jump', r.found]))
  const trim = loadOlder('room:g', { trim: true }).then(r => got.push(['trim', r.more]))
  await new Promise(r => setTimeout(r))
  await answer(sent[1], { more: true, added: 0 })
  await trim
  assert.deepEqual(got, [['trim', true]])
  await answer(sent[0], { found: true })
  await jump
  assert.deepEqual(got[1], ['jump', true])
  assert.equal(subs.size, 0)
})
