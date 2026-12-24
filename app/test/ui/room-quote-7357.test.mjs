import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { LiffApp, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
warm.unmount()

const G = 'g0123456789ab', LAST = 130
const me = { key: '~u:u1', label: '我', member_kind: 'human', mine: true }
const ai = { key: 'W~甲', label: '甲', member_kind: 'ai', mine: true }

function backend({ visibleFrom = 1 } = {}) {
  const row = seq => ({ seq, body: seq === LAST ? '照這則做' : seq === 7 || seq === 100 ? '好' : `第 ${seq} 則`, from: 'W~甲', from_kind: 'ai', at: '2026-12-24T00:00:00Z', ...(seq === LAST ? { reply_to: { seq: 7, from: 'W~甲', from_label: '甲', excerpt: '好' } } : {}) })
  return async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [{ id: G, name: '客戶群', last_seq: LAST, mine: [{ member: '~u:u1', unread: 0 }], members: [me, ai] }], left_rooms: [] }
    if (cmd !== 'relay_room_read') return {}
    const messages = []
    for (let s = Math.max(args.since + 1, visibleFrom); s <= LAST && messages.length < args.limit; s++) messages.push(row(s))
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
  { globals: { requestAnimationFrame: f => setTimeout(f) } })
  watchFlash(m)
  return m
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

test('#7357 群組點引用：原訊息在加入以前，照實說載不到', async () => {
  const m = await open(backend({ visibleFrom: 60 }))
  try {
    await m.trigger(m.find('.quote'), 'click')
    await settle(m)
    assert.equal(m.findAll('.msg.flash').length, 0)
    assert.match(m.container.textContent, /這則太舊，載不到。/)
  } finally { m.unmount() }
})

test('#7357 LINE 入口點引用也載得到', async () => {
  const call = backend()
  let app = null
  const m = mountComponent({ components: { LiffApp }, setup() { app = createLiffApp({ hostCall: call, nav() {}, reactive: globalThis.Vue.reactive, every: () => 0 }); return { app } }, template: '<LiffApp :app="app"/>' }, {}, { globals: { requestAnimationFrame: f => setTimeout(f) } })
  try {
    m.app.component('chat-pane', ChatPane)
    await app.open({ kind: 'room', id: G })
    await settle(m)
    watchFlash(m)
    await m.trigger(m.find('.quote'), 'click')
    await settle(m)
    assert.equal(texts(m)[0], '好')
    assert.equal(m.find('.msg.flash')?.getAttribute('data-i'), '0')
  } finally { m.unmount() }
})
