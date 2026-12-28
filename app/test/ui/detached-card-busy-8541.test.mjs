import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vue, answers, resize, settle, win } from '../helpers/list-page-rig.mjs'

const ME = '~u:me'
const REQ = Object.freeze({
  id: '7a2d3b91-4c8e-4f2b-8d66-1e9f8a3c5b22', short: '7a2d3b91', seq: 3,
  summary: '把首頁的活動橫幅換成新圖，再重新部署網站',
  ai: 'x:4a0b2d88-3c55-4e9f-b201-6d7c8e9f0a11', ai_name: '網站夥伴',
  expires_at: new Date(Date.now() + 3_600_000).toISOString(), ask: 9, exec: 3,
})
const room = id => ({ id, name: id, is_host: true, last_seq: 3, mine: [{ member: ME, unread: 0 }], members: [{ key: ME, member: ME, display_label: '阿明', member_kind: 'human', role: 'owner', mine: true }] })
const later = () => { const h = {}; h.p = new Promise(r => { h.go = r }); return h }
const back = {}
const reset = (id = REQ.id) => { back.hold?.go(); Object.assign(back, { asks: [{ ...REQ, id }], submits: [], hold: null, fail: '' }) }
answers.relay_rooms = async () => ({ rooms: [room('a')], signed: true })
answers.relay_room_read = () => ({ last_seq: 3, my_card_requests: back.asks, messages: [1, 2, 3].map(seq => ({ seq, body: '在嗎', from: 'x:1', from_name: '阿華', from_kind: 'human', at: new Date().toISOString() })) })
answers.relay_group = async ({ action, body }) => {
  if (action === 'group_confirm_list') return { confirms: [] }
  if (action === 'group_card_submit') {
    back.submits.push(body)
    const hold = back.hold
    await hold?.p
    if (back.fail) throw new Error(back.fail)
    back.asks = []
  }
  return {}
}
reset()

const toDetached = []
globalThis.__TAURI__.event.emit = async (topic, p) => { if (topic === 'asn:room') for (const fn of toDetached) fn(JSON.parse(JSON.stringify(p))) }

const roster = await import('../../ui/pages/list/core-roster.mjs')
const { submitCard, openChat } = await import('../../ui/pages/list/chat-open.mjs')
const { roomCardBridge } = await import('../../ui/lib/rooms/card-submit.mjs')
const { AsnCardSubmit } = await import('../../ui/parts/card-submit.mjs')
const { ui, refreshRooms, pushLog } = roster

const pending = []
const bridge = roomCardBridge({
  hub: { subscribe: (e, fn) => { if (e === 'asn:room') toDetached.push(fn) } },
  id: 'room:a',
  emit: (e, c) => { if (e === 'asn:cmd' && c.op === 'group-card-submit') pending.push(c) },
  ref: Vue.ref,
})
const deliver = async () => { for (const c of pending.splice(0)) void submitCard(c.id, c.reqId, c.submit === true); await settle() }
Vue.createApp({
  components: { AsnCardSubmit },
  setup: () => ({ card: bridge.roomCard, submit: bridge.cardSubmit }),
  template: '<asn-card-submit v-if="card" :key="card.request.id" :request="card.request" :busy="card.busy" :error="card.error" :gone="card.gone" @decide="submit"></asn-card-submit>',
}).mount(win.document.body.appendChild(win.document.createElement('div')))

const box = () => win.document.querySelector('.m-card-submit')
const btn = text => [...box().querySelectorAll('button')].find(b => b.textContent.trim() === text)
const yes = () => btn('送出執行卡')
const greyed = () => btn('先不要').disabled
const failText = () => box().querySelector('.asn-status')?.textContent.trim() ?? ''
const start = async id => { reset(id); pending.length = 0; ui.mode = 'merged'; await resize(1200); await refreshRooms('boot'); await openChat('room:a'); await settle(); pushLog('room:a'); await settle() }

test('#8541 分開視窗按「送出執行卡」：名單視窗收到前先推來的舊狀態蓋過，收到後還是變灰、不能再按', async () => {
  await start()
  assert.ok(box(), '分開視窗看得到執行卡')
  back.hold = later()
  yes().click(); await settle()
  assert.equal(greyed(), true, '按下當下就變灰')
  pushLog('room:a'); await settle()
  await deliver()
  assert.equal(greyed(), true, '送出還沒回來，分開視窗維持處理中')
  yes().click(); await deliver()
  assert.equal(back.submits.length, 1, '處理中再按不會再送一次')
  back.hold.go(); await settle()
  assert.equal(box(), null, '送出成功，跟主視窗一樣收起')
})

test('#8541 分開視窗送出失敗：恢復可按，寫白話原因；再按一次成功就收起', async () => {
  await start('8b3e4ca2-5d9f-4a3c-9e77-2f0a9b4d6c33')
  back.hold = later()
  back.fail = '連線失敗'
  yes().click(); await deliver()
  assert.equal(greyed(), true)
  back.hold.go(); await settle()
  assert.equal(greyed(), false, '失敗後恢復可按')
  assert.match(failText(), /[\u4e00-\u9fff]/)
  assert.doesNotMatch(failText(), /group_card_submit|HTTP|invoke/)
  back.fail = ''
  yes().click(); await deliver()
  assert.equal(back.submits.length, 2)
  assert.equal(box(), null)
})
