import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { LiffApp, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
warm.unmount()

const G = 'g0123456789ab', ROW = 100, VIEW = 300, END = '沒有更早的訊息了'
const me = { key: '~u:u1', label: '我', member_kind: 'human', mine: true }

function backend({ last, visibleFrom = 1 }) {
  const b = { last, down: false, reads: [] }
  b.call = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [{ id: G, name: '客戶群', last_seq: b.last, mine: [{ member: '~u:u1', unread: 0 }], members: [me] }], left_rooms: [] }
    if (cmd !== 'relay_room_read') return {}
    b.reads.push(args)
    if (b.down) throw new Error('HTTP 503')
    const messages = []
    for (let s = Math.max(args.since + 1, visibleFrom); s <= b.last && messages.length < args.limit; s++) messages.push({ seq: s, body: `第 ${s} 則`, from: 'W~甲', from_kind: 'ai', at: '2026-12-24T00:00:00Z' })
    return { messages, last_seq: b.last }
  }
  return b
}

function scroller(m) {
  const box = m.find('.msgs')
  let top = 0
  const height = () => box.querySelectorAll('.msg[data-i]').length * ROW
  Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => top, set: v => { top = Math.max(0, Math.min(v, height() - VIEW)) } })
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: height })
  Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => VIEW })
  const settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }
  const to = async v => { box.scrollTop = v; box.dispatchEvent(new Event('scroll')); await settle() }
  const texts = () => box.textContent
  return { toTop: () => to(0), toBottom: () => to(height()), top: () => top, texts, rows: () => height() / ROW, settle }
}

const hubOf = b => createRoomHub({ invoke: b.call, groupApi: createGroupApi(b.call), selfNode: 'T', windowName: 'w', visible: () => true })

async function open(b) {
  const hub = hubOf(b)
  await hub.open(G)
  let props = null
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: roomPseudoFriend(hub.rowOf(G)), log: hub.view(G), active: true, noBar: true,
    loadOlder: async (id, opts) => { if (opts?.trim) return { more: true, added: 0 }; const r = await hub.loadOlder(G); props.log = hub.view(G); return r } })))
  const s = scroller(m)
  await s.toBottom()
  return { m, hub, s, get props() { return props } }
}

test('#7347 群組超過 50 則：往上捲一批一批載到第 1 則，才寫沒有更早的', async () => {
  const b = backend({ last: 130 })
  const p = await open(b)
  try {
    assert.equal(p.s.rows(), 50)
    await p.s.toTop()
    assert.equal(p.s.rows(), 100)
    assert.equal(p.s.top(), 50 * ROW, '停在原本看的那一則')
    assert.equal(p.s.texts().includes(END), false)
    await p.s.toTop()
    assert.equal(p.s.rows(), 130)
    assert.ok(p.s.texts().includes(END))
    assert.ok(b.reads.slice(1).every(a => a.mark === false && a.limit <= 50), '往前讀不標已讀，每次最多 50 則')
    const n = b.reads.length
    await p.s.toTop()
    assert.equal(b.reads.length, n, '到第 1 則就不再問後台')
  } finally { p.m.unmount() }
})

test('#7347 群組：加入以前的訊息後台不給，載到看得到的那一則就停', async () => {
  const b = backend({ last: 130, visibleFrom: 60 })
  const p = await open(b)
  try {
    await p.s.toTop()
    assert.equal(p.s.rows(), 71)
    await p.s.toTop()
    assert.equal(p.s.rows(), 71)
    assert.ok(p.s.texts().includes(END))
    assert.ok(b.reads.length <= 4)
  } finally { p.m.unmount() }
})

test('#7347 群組：往前讀失敗不說到頂，離開頂端再捲上來會再試', async () => {
  const b = backend({ last: 130 })
  const p = await open(b)
  try {
    b.down = true
    await p.s.toTop()
    assert.equal(p.s.rows(), 50)
    assert.equal(p.s.texts().includes(END), false)
    b.down = false
    await p.s.toBottom()
    await p.s.toTop()
    assert.equal(p.s.rows(), 100)
  } finally { p.m.unmount() }
})

test('往前讀失敗寫在最上面，按重試就接著載，不用先離開頂端', async () => {
  const b = backend({ last: 130 })
  const p = await open(b)
  const retry = () => p.m.find('.msgs .older-note .asn-status-retry')
  try {
    b.down = true
    await p.s.toTop()
    assert.match(p.s.texts(), /更早的訊息載不到。/)
    assert.ok(retry())
    const n = b.reads.length
    retry().click()
    await p.s.settle()
    assert.ok(b.reads.length > n)
    assert.ok(retry(), '還是失敗就留著')
    b.down = false
    retry().click()
    await p.s.settle()
    assert.equal(p.s.rows(), 100)
    assert.ok(!retry())
    assert.equal(p.s.texts().includes('載不到'), false)
  } finally { p.m.unmount() }
})

test('#7347 往前載的同時讀到新訊息，載回來的不會被蓋掉', async () => {
  const b = backend({ last: 130 })
  const hub = hubOf(b)
  await hub.open(G)
  b.last = 131
  await hub.refresh()
  await Promise.all([hub.loadOlder(G), hub.read(G, { force: true })])
  const seqs = hub.st.logs[G].map(e => e.seq)
  assert.equal(seqs[0], 31)
  assert.equal(seqs.at(-1), 131)
})

test('#7347 LINE 入口的群組也能往上捲', async () => {
  const b = backend({ last: 130 })
  let app = null
  const m = mountComponent({ components: { LiffApp }, setup() { app = createLiffApp({ hostCall: b.call, nav() {}, reactive: globalThis.Vue.reactive, every: () => 0 }); return { app } }, template: '<LiffApp :app="app"/>' })
  try {
    m.app.component('chat-pane', ChatPane)
    await app.open({ kind: 'room', id: G })
    for (let i = 0; i < 6; i++) await m.nextTick()
    const s = scroller(m)
    await s.toBottom()
    assert.equal(s.rows(), 50)
    await s.toTop()
    assert.equal(s.rows(), 100)
  } finally { m.unmount() }
})

test('#7347 名單頁把群組的往上載入接到群組讀取', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /hub\.loadOlder\(roomIdOf\(id\)\)/)
  assert.match(src, /roomBack\(id, opts\.toSeq\) : roomOlder\(id\)/)
})

test('#7783 開著的群組一次多了六百則：直接停在最新的，剛送的看得到；往上捲補得到舊的，序號沒有缺', async () => {
  const b = backend({ last: 60 })
  const p = await open(b)
  try {
    for (let i = 0; i < 4; i++) await p.s.toTop()
    assert.match(p.s.texts(), new RegExp(END))
    await p.s.toBottom()
    b.last = 660
    await p.hub.refresh(); await p.hub.read(G)
    p.props.log = p.hub.view(G); await p.s.settle()
    const seqs = () => p.hub.st.logs[G].map(e => e.seq)
    assert.deepEqual([seqs()[0], seqs().at(-1), seqs().length], [461, 660, 200])
    assert.match(p.s.texts(), /第 660 則/)
    for (let i = 0; i < 12 && seqs()[0] > 1; i++) { await p.s.toBottom(); await p.s.toTop() }
    assert.deepEqual(seqs(), Array.from({ length: 660 }, (_, i) => i + 1))
  } finally { p.m.unmount() }
})

test('#7783 落後 200 則以內照舊接著讀，原本畫面上的留著；讀不到時畫面上的不清掉', async () => {
  const b = backend({ last: 60 })
  const hub = hubOf(b)
  await hub.open(G)
  b.last = 260
  await hub.refresh(); await hub.read(G)
  assert.deepEqual([hub.st.logs[G][0].seq, hub.st.logs[G].at(-1).seq, hub.st.logs[G].length], [11, 260, 250])
  b.last = 900; await hub.refresh(); b.down = true
  assert.equal(await hub.read(G), false)
  assert.equal(hub.st.logs[G].at(-1).seq, 260)
})

test('#7783 一對一捲到最早一則再回到最下面（上面的收起來了），再往上捲照樣載得到', async () => {
  const all = Array.from({ length: 120 }, (_, i) => ({ k: 'them', id: `m${i}`, text: `信 ${i}`, t: 1000 + i }))
  let shown = 50, props = null
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: { id: 'W/甲', node: 'W', agent: '甲', nick: '甲', status: 'online' }, log: all.slice(-shown), active: true, noBar: true,
    loadOlder: async (id, opts) => {
      const had = shown
      shown = opts?.trim ? 50 : Math.min(all.length, shown + 50)
      props.log = all.slice(-shown)
      return opts?.trim ? { more: true, added: 0 } : { more: shown < all.length, added: shown - had }
    } })))
  try {
    const s = scroller(m)
    await s.toBottom()
    for (let i = 0; i < 3; i++) await s.toTop()
    assert.equal(s.rows(), 120)
    assert.match(s.texts(), new RegExp(END))
    await s.toBottom()
    assert.equal(s.rows(), 50)
    assert.doesNotMatch(s.texts(), new RegExp(END))
    for (let i = 0; i < 3; i++) await s.toTop()
    assert.equal(s.rows(), 120)
  } finally { m.unmount() }
})
