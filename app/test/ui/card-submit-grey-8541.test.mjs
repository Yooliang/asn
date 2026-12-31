import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vue, answers, resize, settle, win } from '../helpers/list-page-rig.mjs'

const ME = '~u:me'
const REQ = { id: '6f1c2a90-3b7d-4e1a-9c55-0d8e7f2b4a11', summary: '把首頁的活動橫幅換成新圖', ai_name: '網站夥伴', expires_at: new Date(Date.now() + 3600_000).toISOString(), ask: 9, exec: 3 }
const later = () => { const h = {}; h.p = new Promise(r => { h.go = r }); return h }
const back = { asked: [], hold: null, fail: '', told: [], gone: false }
answers.relay_rooms = async () => ({ rooms: [{ id: 'a', name: 'a', is_host: true, last_seq: 3, mine: [{ member: ME, unread: 0 }], members: [{ key: ME, member: ME, display_label: '小明', member_kind: 'human', role: 'owner', mine: true }] }], signed: true })
answers.relay_room_read = () => ({ last_seq: 3, messages: [{ seq: 3, body: '在嗎', from: 'x:1', from_name: '阿華', from_kind: 'human', at: new Date().toISOString() }], my_card_requests: back.gone ? [] : [REQ] })
answers.relay_group = async ({ action, body }) => {
  if (action === 'group_confirm_list') return { confirms: [] }
  if (action === 'group_card_submit') {
    back.asked.push(body)
    const hold = back.hold
    back.hold = null
    await hold?.p
    if (back.fail) throw new Error(back.fail)
    back.gone = true
  }
  return {}
}
globalThis.__TAURI__.event.emit = async (topic, p) => { if (topic === 'asn:room') { const v = Vue.toRaw(p).cardView; back.told.push(v ? { busy: v.busy, error: v.error, request: { id: v.request?.id } } : null) } }

const roster = await import('../../ui/pages/list/core-roster.mjs')
const { submitCard, openChat } = await import('../../ui/pages/list/chat-open.mjs')
const { ui, refreshRooms } = roster
void win

test('#8541 獨立視窗按送出執行卡：名單視窗開始送就先推處理中，失敗恢復可按並寫原因，成功收起那張卡', async () => {
  ui.mode = 'merged'
  await resize(1200)
  await refreshRooms('boot')
  await openChat('room:a')
  await settle()
  assert.equal(back.told.at(-1)?.busy, false)
  back.told.length = 0
  back.fail = '連線失敗'
  back.hold = later()
  const hold = back.hold
  const first = submitCard('room:a', REQ.id, true)
  await settle()
  assert.equal(back.told.at(-1)?.busy, true, '送出還沒回來，獨立視窗先收到處理中')
  assert.equal(back.told.at(-1)?.request?.id, REQ.id)
  hold.go()
  await first
  await settle()
  assert.equal(back.told.at(-1)?.busy, false, '失敗後恢復可按')
  assert.ok(back.told.at(-1)?.error, '失敗寫出白話原因')
  back.fail = ''
  back.hold = later()
  const hold2 = back.hold
  const second = submitCard('room:a', REQ.id, false)
  await settle()
  assert.equal(back.told.at(-1)?.busy, true, '按先不要也先變灰')
  hold2.go()
  await second
  await settle()
  assert.equal(back.told.at(-1), null, '成功後獨立視窗跟主視窗一樣收起那張卡')
  assert.deepEqual(back.asked.map(b => b.submit), [true, false])
})
