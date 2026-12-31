import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vue, answers, focus, listHtml, resize, settle, win } from '../helpers/list-page-rig.mjs'

const ME = '~u:me'
const back = { rooms: [], down: false, next: '', ids: [], held: null }
const mk = (id, name) => ({ id, name, is_host: true, members: [{ key: ME, member: ME, display_label: '阿明', member_kind: 'human', role: 'owner', mine: true }], mine: [{ member: ME, unread: 0 }], last_seq: 0 })
answers.relay_rooms = () => {
  if (back.down) throw new Error('relay_rooms 連線失敗：x')
  return { rooms: structuredClone(back.rooms), signed: true }
}
answers.relay_room_read = () => ({ messages: [] })
answers.relay_group = async ({ action, body }) => {
  if (action === 'group_leave') { back.rooms = back.rooms.filter(r => r.id !== body.room); return { ok: true } }
  if (action !== 'group_create') return {}
  const { next: how, held } = back
  Object.assign(back, { next: '', held: null })
  back.ids.push(body.id)
  if (how === 'slow') await held
  if (how === 'away') throw new Error('group_create 連線失敗：x')
  if (how === 'full') throw new Error('group_create HTTP 409 room_limit')
  if (back.rooms.some(r => r.id === body.id)) throw new Error('group_create HTTP 409 id_taken')
  back.rooms.push(mk(body.id, body.name))
  if (how !== 'slow') await held
  if (how === 'lost') throw new Error('group_create 連線失敗：x')
  return { id: body.id }
}

const roster = await import('../../ui/pages/list/core-roster.mjs')
const { groupFlow } = await import('../../ui/pages/list/chat-open.mjs')
const { bindNarrowGroupBack } = await import('../../ui/pages/list/narrow-claim-back.mjs')
const { GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')
const { AsnStatus } = await import('../../ui/lib/core/ui-kit.mjs')
const { GROUP_MADE_TEXT } = await import('../../ui/lib/rooms/groups.mjs')
const { ui, hub, narrowSheetNav, narrowSheetGate, pushNarrowSheet, refreshRooms } = roster

bindNarrowGroupBack({ flow: groupFlow, sheetNav: { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate } })
Vue.createApp({
  components: { AsnStatus, GroupSheet },
  setup: () => ({ ...roster, groupFlow }),
  template: listHtml.match(/<group-sheet [^\n]*<\/group-sheet>/)[0],
}).mount(win.document.body.appendChild(win.document.createElement('div')))

const sheet = () => win.document.querySelector('.gs-panel')
const said = () => sheet()?.textContent.replace(/\s+/g, ' ') ?? ''
const buttons = () => [...sheet().querySelectorAll('.gs-foot button')].map(b => b.textContent.trim())
const press = async text => {
  const b = [...sheet().querySelectorAll('.gs-foot button')].find(x => x.textContent.trim() === text)
  assert.ok(b && !b.disabled, `按不到「${text}」`)
  b.click()
  await settle()
}
const open = async () => { groupFlow.openCreate(); await settle() }
const send = async (name, how = '') => {
  const i = sheet().querySelector('.gs-input')
  i.value = name
  i.dispatchEvent(new win.Event('input'))
  await settle()
  back.next = how
  await press('建立')
}
const timer = async () => { await refreshRooms('timer'); await settle() }
const active = () => (ui.active ? hub.raw(ui.active.replace('room:', ''))?.name : '')
const names = () => back.rooms.map(r => r.name)
const renamed = GROUP_MADE_TEXT.create('財務小組', '業務小組')

async function fresh(width = 1200) {
  groupFlow.close()
  await settle()
  Object.assign(back, { rooms: [], down: false, next: '', ids: [], held: null })
  Object.assign(ui, { mode: 'merged', tabs: [], active: '' })
  roster.openedRooms.clear()
  focus.on = true
  await resize(width)
  await timer()
  await open()
}

test('字句：名字不同才說用哪個名字建好；不知道名字時不留空的引號', () => {
  assert.ok(renamed.includes('群組已經用「財務小組」建好了') && renamed.includes('「業務小組」'))
  for (const line of [GROUP_MADE_TEXT.create('財務小組', '財務小組'), GROUP_MADE_TEXT.create('財務小組')]) assert.ok(line.includes('群組「財務小組」已經建好了'), line)
  for (const line of [GROUP_MADE_TEXT.create('', '業務小組'), GROUP_MADE_TEXT.already('')]) assert.ok(line.includes('群組已經建好了') && !line.includes('「'), line)
})

for (const [size, width] of [['寬的畫面', 1200], ['窄的畫面', 400]]) {
  test(`#8338 ${size}：建好了但回應斷掉，改了名字再按：說清楚用原來的名字建好，按打開才進去，名字不動`, async () => {
    await fresh(width)
    await send('財務小組', 'lost')
    assert.match(said(), /網路/)
    await send('業務小組')
    assert.ok(said().includes(renamed), said() || '框關掉了，什麼都沒說')
    assert.ok(!said().includes(GROUP_MADE_TEXT.ready), '沒有等過名單，不說這句')
    assert.deepEqual(buttons(), ['關閉', '打開'])
    assert.equal(active(), '')
    await press('打開')
    assert.ok(!sheet())
    assert.equal(active(), '財務小組')
    assert.deepEqual(names(), ['財務小組'])
  })
}

test('#8338 改了名字再按，清單又剛好沒讀到：照樣說清楚，讀到就打開', async () => {
  await fresh()
  await send('財務小組', 'lost')
  back.down = true
  await send('業務小組')
  assert.ok(said().includes(renamed) && said().includes(GROUP_MADE_TEXT.wait), said())
  back.down = false
  await timer()
  assert.ok(!sheet())
  assert.equal(active(), '財務小組')
})

test('#8338 換過兩次名字都斷掉，說的是名單上真正的名字；名單沒讀到時不亂猜', async () => {
  await fresh()
  await send('財務小組', 'away')
  await send('業務小組', 'lost')
  await send('行政小組')
  assert.ok(said().includes(GROUP_MADE_TEXT.create('業務小組', '行政小組')), said())
  await fresh()
  await send('財務小組', 'away')
  await send('業務小組', 'lost')
  back.down = true
  await send('行政小組')
  assert.ok(said().includes(GROUP_MADE_TEXT.create('')), said())
  back.down = false
  await timer()
  assert.ok(said().includes(GROUP_MADE_TEXT.create('業務小組', '行政小組')), '讀到才知道名字：先說，不直接跳進去')
  assert.deepEqual(buttons(), ['關閉', '打開'])
})

test('#8338 改了名字的那個框關掉以後，新名字可以另外建一個', async () => {
  await fresh()
  await send('財務小組', 'lost')
  await send('業務小組')
  await press('關閉')
  assert.equal(active(), '')
  await open()
  assert.ok(!said().includes('已經建好了'), said())
  await send('業務小組')
  assert.deepEqual([active(), names()], ['業務小組', ['財務小組', '業務小組']])
})

test('#8338 名字沒改，讀到清單時人在別的程式：照舊說名單上有了，給「打開」', async () => {
  await fresh()
  await send('財務小組', 'lost')
  back.down = true
  await send('財務小組')
  focus.on = false
  back.down = false
  await timer()
  assert.ok(said().includes(GROUP_MADE_TEXT.create('財務小組') + GROUP_MADE_TEXT.ready), said())
  await press('打開')
  assert.equal(active(), '財務小組')
})

test('#8338 名字沒改、或第一次根本沒送到：照舊直接打開，不多一步', async () => {
  await fresh()
  await send('財務小組', 'lost')
  await send('財務小組')
  assert.ok(!sheet())
  assert.equal(active(), '財務小組')
  await fresh()
  await send('財務小組', 'away')
  await send('業務小組')
  assert.ok(!sheet())
  assert.deepEqual([active(), names()], ['業務小組', ['業務小組']])
})

test('#8338 回應斷掉後關掉框再開、打同一個名字：打開建好的那一個，不會多一個', async () => {
  await fresh()
  await send('財務小組', 'lost')
  await press('取消')
  await open()
  await send(' 財務小組 ')
  assert.deepEqual(names(), ['財務小組'])
  assert.ok(!sheet())
  assert.equal(active(), '財務小組')
  await open()
  await send('財務小組')
  assert.deepEqual(names(), ['財務小組', '財務小組'], '真的成功過，再建就是另一個')
})

test('#8338 重開的框又斷掉、再關再開：還是同一個編號；中間建了別的群組也記得', async () => {
  await fresh()
  await send('財務小組', 'lost')
  await press('取消')
  await open()
  await send('財務小組', 'away')
  await press('取消')
  await open()
  await send('業務小組')
  await open()
  await send('財務小組')
  assert.deepEqual(names(), ['財務小組', '業務小組'])
  assert.equal(new Set(back.ids).size, 2)
})

test('#8338 重開後打別的名字：換新編號，建出新的一個，不提舊的', async () => {
  await fresh()
  await send('財務小組', 'lost')
  await press('取消')
  await open()
  await send('業務小組')
  assert.ok(!sheet())
  assert.equal(active(), '業務小組')
  assert.deepEqual(names(), ['財務小組', '業務小組'])
})

test('#8338 還在建立就關掉框，再開打同一個名字：不會多一個；先前那次後來成功，再建就是另一個', async () => {
  await fresh()
  let go
  back.held = new Promise(r => { go = r })
  await send('財務小組')
  await press('取消')
  await open()
  await send('財務小組')
  assert.deepEqual(names(), ['財務小組'])
  assert.ok(!sheet())
  go()
  await settle()
  await open()
  await send('財務小組')
  assert.equal(back.rooms.length, 2)
})

test('#8338 先前那次比重開的這次晚到後台：不會把這次的編號弄丟', async () => {
  await fresh()
  let go
  back.held = new Promise(r => { go = r })
  await send('財務小組', 'slow')
  await press('取消')
  await open()
  await send('財務小組', 'lost')
  go()
  await settle()
  await send('財務小組')
  assert.deepEqual(names(), ['財務小組'])
  assert.equal(active(), '財務小組')
})

test('#8338 真的滿 20 個：照舊說到上限，框留著', async () => {
  await fresh()
  await send('財務小組', 'full')
  assert.match(said(), /上限/)
  assert.deepEqual(buttons(), ['取消', '建立'])
})

test('#8338 回應斷掉的那個群組後來自己退出了：再用同一個名字建，是新的一個', async () => {
  await fresh()
  await send('財務小組', 'lost')
  await press('取消')
  await timer()
  groupFlow.openManage(back.rooms[0].id)
  await settle()
  await groupFlow.leave()
  await settle()
  await open()
  await send('財務小組')
  assert.equal(new Set(back.ids).size, 2)
  assert.equal(active(), '財務小組')
})
