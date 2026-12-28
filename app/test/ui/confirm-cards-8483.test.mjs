import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vue, answers, resize, settle, win } from '../helpers/list-page-rig.mjs'

const ME = '~u:me'
const room = (id, unread) => ({ id, name: id, is_host: true, last_seq: 3, mine: [{ member: ME, unread }], members: [{ key: ME, member: ME, display_label: '小明', member_kind: 'human', role: 'owner', mine: true }] })
const later = () => { const h = {}; h.p = new Promise(r => { h.go = r }); return h }
const back = {}
const reset = () => Object.assign(back, { unread: { a: 3, b: 0 }, status: { c1: 'pending', c2: 'pending' }, asked: [], reads: [], holdRooms: null, holdDecide: {}, holdList: null, noList: false, failDecide: '', told: [] })
answers.relay_rooms = async () => { const rooms = Object.entries(back.unread).map(([id, n]) => room(id, n)); await back.holdRooms?.p; return { rooms, signed: true } }
answers.relay_room_read = q => { back.reads.push([q.room, q.mark]); if (q.mark) back.unread[q.room] = 0; return { last_seq: 3, messages: [1, 2, 3].map(seq => ({ seq, body: '在嗎', from: 'x:1', from_name: '阿華', from_kind: 'human', at: new Date().toISOString() })) } }
answers.relay_group = async ({ action, body }) => {
  if (action === 'group_confirm_list') {
    const created = new Date(Date.now() - 60_000).toISOString()
    const confirms = Object.entries(back.status).map(([id, status]) => ({ id, kind: 'deploy', kind_label: '部署', summary: `動作 ${id}`, status, is_host: true, created_at: created }))
    const hold = back.holdList
    back.holdList = null
    await hold?.p
    if (back.noList) throw new Error('連線失敗')
    return { confirms }
  }
  if (action === 'group_confirm_decide') {
    back.asked.push(body)
    await back.holdDecide[body.id]?.p
    if (back.failDecide) throw new Error(back.failDecide)
    back.status[body.id] = body.approve ? 'approved' : 'denied'
  }
  return {}
}
reset()
globalThis.__TAURI__.event.emit = async (topic, p) => { if (topic === 'asn:room') back.told.push(structuredClone(Vue.toRaw(p).cards.map(c => [c.id, c.busy, c.statusText]))) }

const roster = await import('../../ui/pages/list/core-roster.mjs')
const { decideCard, openChat, activateTab } = await import('../../ui/pages/list/chat-open.mjs')
const { ConfirmCards } = await import('../../ui/lib/rooms/group-sheet.mjs')
const { ui, hub, refreshRooms, pane } = roster
Vue.createApp({ components: { ConfirmCards }, setup: () => ({ hub, decide: (id, ok) => decideCard('room:a', id, ok) }), template: '<confirm-cards :cards="hub.st.cards.a" @decide="decide"></confirm-cards>' }).mount(win.document.body.appendChild(win.document.createElement('div')))

const card = id => [...win.document.querySelectorAll('.gc-card')].find(c => c.textContent.includes(`動作 ${id}`))
const say = id => card(id).querySelector('.gc-st').textContent
const off = id => [...card(id).querySelectorAll('.gc-act button')].map(b => b.disabled)
const press = async (id, text) => { [...card(id).querySelectorAll('button')].find(b => b.textContent.trim() === text).click(); await settle() }
const start = async () => { reset(); ui.mode = 'merged'; await resize(1200); await refreshRooms('boot'); await openChat('room:a'); await settle(); back.told.length = 0 }

test('#8483 兩張確認卡都在等：第一張還沒回來就按第二張，兩張都送到；按下去的那張先變灰', async () => {
  await start()
  back.holdDecide = { c1: later(), c2: later() }
  await press('c1', '同意')
  assert.deepEqual([off('c1'), off('c2')], [[true, true], [false, false]])
  assert.deepEqual(back.told.at(-1).map(c => c.slice(0, 2)), [['c1', true], ['c2', false]], '分開的對話視窗也收到')
  await press('c1', '拒絕')
  await press('c2', '拒絕')
  assert.equal(back.asked.length, 2)
  back.holdDecide.c2.go(); await settle()
  assert.deepEqual([say('c1'), say('c2'), off('c1')], ['等待主持人確認', '主持人已拒絕', [true, true]])
  back.holdDecide.c1.go(); await settle()
  assert.deepEqual([say('c1'), say('c2')], ['主持人已同意', '主持人已拒絕'])
})

test('#8535 時鐘每讀一次就往前走：同一次回來的兩張卡順序不變', async t => {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => ++clock)
  await start()
  assert.deepEqual([...win.document.querySelectorAll('.gc-card')].map(c => c.textContent.match(/動作 (c\d)/)[1]), ['c1', 'c2'])
})

test('#8483 按完同意，之前那次更新比較晚回來：卡片不會變回等待', async () => {
  await start()
  const slow = back.holdList = later()
  const early = hub.loadCards('a', 'refreshRooms')
  await settle()
  await press('c1', '同意')
  slow.go(); await early; await settle()
  assert.equal(say('c1'), '主持人已同意')
  assert.deepEqual(off('c1'), [])
})

test('#8483 同意送到了，重讀清單卻失敗：那張照樣寫已同意，沒有鈕可以再按', async () => {
  await start()
  back.noList = true
  await press('c1', '同意')
  assert.deepEqual([say('c1'), off('c1'), say('c2'), off('c2')], ['主持人已同意', [], '等待主持人確認', [false, false]])
})

test('#8483 同意沒送到：寫出原因，鈕恢復可以再按，另一張不受影響', async () => {
  await start()
  back.failDecide = '連線失敗'
  await press('c1', '同意')
  assert.ok(card('c1').querySelector('.asn-status').textContent.trim())
  assert.ok(!card('c2').querySelector('.asn-status'))
  assert.deepEqual([off('c1'), off('c2')], [[false, false], [false, false]])
  back.failDecide = ''
  await press('c1', '同意')
  assert.equal(say('c1'), '主持人已同意')
})

test('#8483 點進群組，名單還沒更新完就切去別的群組：原本那個不標已讀；還在看就標', async () => {
  await start()
  assert.ok(back.reads.some(([id, mark]) => id === 'a' && mark === true), '停在這個群組就標已讀')
  back.unread = { a: 3, b: 0 }
  const slow = back.holdRooms = later()
  activateTab('room:b')
  const opening = openChat('room:a')
  await settle()
  back.reads.length = 0
  void openChat('room:b')
  await settle()
  back.holdRooms = null
  slow.go(); await opening; await settle()
  assert.deepEqual(back.reads.filter(([id, mark]) => id === 'a' && mark), [])
  assert.equal(back.unread.a, 3)
})
test('#8483 手機寬度：點進群組又按返回回到名單，名單更新完也不標已讀', async () => {
  await start()
  await resize(390)
  back.unread = { a: 3, b: 0 }
  const slow = back.holdRooms = later()
  const opening = openChat('room:a')
  await settle()
  pane.showList = true
  await settle()
  back.reads.length = 0
  back.holdRooms = null
  slow.go(); await opening; await settle()
  assert.deepEqual(back.reads.filter(([, mark]) => mark), [])
})
