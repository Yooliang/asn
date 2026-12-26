import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vue, answers, focus, listHtml, resize, settle, win } from '../helpers/list-page-rig.mjs'

const CODE = 'Abcdefgh12345678_-xy'
const ME = '~u:me'
const mk = (id, name) => ({ id, name, is_host: true, members: [{ key: ME, member: ME, display_label: '阿明', member_kind: 'human', role: 'owner', mine: true }], mine: [{ member: ME, unread: 0 }], last_seq: 0 })
const back = { rooms: [], down: false, created: 0, joined: false, held: null }
answers.relay_rooms = async () => {
  if (back.held) await back.held
  if (back.down) throw new Error('relay_rooms 連線失敗：x')
  return { rooms: structuredClone(back.rooms), signed: true }
}
answers.relay_room_read = () => ({ messages: [] })
answers.relay_group = ({ action, body }) => {
  if (action === 'group_create') { back.created++; back.rooms.push(mk(body.id, body.name)); return { id: body.id } }
  if (action === 'group_invite_preview') return back.joined ? { joined: true, room_id: 'g7', kind: 'room', room_name: '晨會' } : { kind: 'room', inviter_name: '阿華', room_name: '晨會' }
  if (action === 'group_invite_accept') { back.rooms.push(mk('g7', '晨會')); return { room_id: 'g7', kind: 'room', name: '晨會' } }
  if (action === 'group_leave') { back.rooms = back.rooms.filter(r => r.id !== body.room); return { ok: true } }
  return {}
}

const roster = await import('../../ui/pages/list/core-roster.mjs')
const { groupFlow, openChat } = await import('../../ui/pages/list/chat-open.mjs')
const { bindNarrowGroupBack } = await import('../../ui/pages/list/narrow-claim-back.mjs')
const { GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')
const { AsnStatus, STATUS_TEXT } = await import('../../ui/lib/core/ui-kit.mjs')
const { GROUP_MADE_TEXT } = await import('../../ui/lib/rooms/groups.mjs')
const { ui, hub, narrowColumn, narrowSheetNav, narrowSheetGate, pushNarrowSheet, refreshRooms } = roster

bindNarrowGroupBack({ flow: groupFlow, sheetNav: { nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate } })
const menu = listHtml.match(/<li><button[^\n]*groupFlow\.openCreate\(\)[^\n]*\n[^\n]*groupFlow\.openJoin\(\)[^\n]*/)[0]
Vue.createApp({
  components: { AsnStatus, GroupSheet },
  setup: () => ({ ...roster, groupFlow, closeLaunchPicker() {} }),
  template: `<ul class="plus">${menu}</ul>${listHtml.match(/<group-sheet [^\n]*<\/group-sheet>/)[0]}`,
}).mount(win.document.body.appendChild(win.document.createElement('div')))

const sheet = () => win.document.querySelector('.gs-panel')
const said = () => sheet()?.textContent.replace(/\s+/g, ' ') ?? ''
const buttons = () => [...sheet().querySelectorAll('.gs-foot button')].map(b => b.textContent.trim())
const press = async (text, root = win.document) => {
  const b = [...root.querySelectorAll('button')].find(x => x.textContent.trim().startsWith(text))
  assert.ok(b && !b.disabled, `按不到「${text}」`)
  b.click()
  await settle()
}
const type = async text => { const i = sheet().querySelector('.gs-input'); i.value = text; i.dispatchEvent(new win.Event('input')); await settle() }
const timer = async () => { await refreshRooms('timer'); await settle() }
const active = () => (ui.active ? hub.raw(ui.active.replace('room:', ''))?.name : '')

const create = async (name = '財務小組') => { await press('建立群組…'); await type(name); await press('建立', sheet()) }
const join = async () => { await press('加入群組…'); await type(CODE); await press('查看邀請', sheet()); await press('加入群組', sheet()) }
const again = async () => { back.joined = true; back.rooms.push(mk('g7', '晨會')); await press('加入群組…'); await type(CODE); await press('查看邀請', sheet()) }
const WAYS = [
  ['建立群組', create, '財務小組', GROUP_MADE_TEXT.create('財務小組')],
  ['加入群組', join, '晨會', GROUP_MADE_TEXT.join('晨會')],
  ['早就加入的人再貼一次邀請', again, '晨會', GROUP_MADE_TEXT.join('晨會')],
]

async function fresh(width) {
  groupFlow.close()
  await settle()
  Object.assign(back, { rooms: [mk('r1', '老群組')], down: false, created: 0, joined: false, held: null })
  Object.assign(ui, { mode: 'merged', tabs: [], active: '' })
  roster.openedRooms.clear()
  focus.on = true
  await resize(width)
  await timer()
  back.down = true
}

for (const [size, width] of [['寬的畫面', 1200], ['窄的畫面', 400]]) {
  for (const [way, act, name, line] of WAYS) {
    test(`${size}${way}，接著清單沒讀到：說已經好了，清單回來就自動打開`, async () => {
      await fresh(width)
      await act()
      assert.ok(said().includes(line), said() || '框關掉了，什麼都沒說')
      assert.ok(said().includes(GROUP_MADE_TEXT.wait))
      assert.deepEqual(buttons(), ['關閉'], '不再給建立或加入的按鈕')
      await timer()
      assert.ok(said().includes(line), '還沒讀到就繼續等')
      back.down = false
      await timer()
      assert.ok(!sheet(), said())
      assert.equal(active(), name)
      assert.equal(narrowColumn(), width === 400 ? 'chat' : '')
      assert.ok(back.created <= 1)
    })
  }
}

test('不想等就按重試：讀取中不能再按，讀到就打開', async () => {
  await fresh(1200)
  await create()
  await press(STATUS_TEXT.retry, sheet())
  assert.ok(said().includes(GROUP_MADE_TEXT.wait), '再失敗照樣說')
  let go
  back.held = new Promise(r => { go = r })
  back.down = false
  await press(STATUS_TEXT.retry, sheet())
  assert.ok(sheet().querySelector('.k-busy') && !sheet().querySelector('.asn-status-retry'))
  assert.ok(said().includes(GROUP_MADE_TEXT.create('財務小組')))
  go()
  await settle()
  assert.ok(!sheet())
  assert.equal(active(), '財務小組')
})

test('關掉框以後清單才回來：不打開；清單回來前再開建立群組會說已經建好', async () => {
  await fresh(1200)
  await create()
  await press('關閉', sheet())
  assert.ok(!sheet())
  await press('建立群組…')
  assert.ok(said().includes(GROUP_MADE_TEXT.already('財務小組')), said())
  back.down = false
  await timer()
  assert.equal(ui.active, '')
  assert.ok(sheet() && !said().includes(GROUP_MADE_TEXT.already('財務小組')), '清單回來就收掉這句')
  await press('取消', sheet())
  back.rooms = back.rooms.slice(0, 1)
  await timer()
  await press('建立群組…')
  assert.ok(!said().includes('財務小組'), '之後退出那個群組，也不會又說剛建好')
})

test('建立按下去、清單還在讀就關框：再開建立群組照樣說已經建好', async () => {
  await fresh(1200)
  let go
  back.held = new Promise(r => { go = r })
  await create()
  await press('取消', sheet())
  await press('建立群組…')
  assert.ok(said().includes(GROUP_MADE_TEXT.already('財務小組')), '清單還在讀的時候就要說')
  go()
  await settle()
  assert.ok(said().includes(GROUP_MADE_TEXT.already('財務小組')), said())
})

for (const [why, leave, stay] of [
  ['已經打開別的對話', async () => { await openChat('room:r1'); await settle() }, '老群組'],
  ['人在別的程式', async () => { focus.on = false }, ''],
]) {
  test(`${why}時清單才回來：不搶畫面，留一句和「打開」`, async () => {
    await fresh(1200)
    await create()
    await leave()
    back.down = false
    await timer()
    assert.equal(active(), stay)
    assert.ok(said().includes(GROUP_MADE_TEXT.create('財務小組')) && said().includes(GROUP_MADE_TEXT.ready), said())
    assert.deepEqual(buttons(), ['關閉', '打開'])
    await timer()
    assert.equal(active(), stay)
    await press('打開', sheet())
    assert.ok(!sheet())
    assert.equal(active(), '財務小組')
  })
}

test('「現在名單上有了」那個框按關閉：再開建立群組，不會又說剛建好', async () => {
  await fresh(1200)
  await create()
  focus.on = false
  back.down = false
  await timer()
  assert.ok(said().includes(GROUP_MADE_TEXT.ready), said())
  await press('關閉', sheet())
  await press('建立群組…')
  assert.ok(sheet() && !said().includes('財務小組'), said())
})

test('建立的回應還沒回來就關框再開：說的是剛才那個群組的名字', async () => {
  await fresh(1200)
  const make = answers.relay_group
  let go
  const held = new Promise(r => { go = r })
  answers.relay_group = async a => { await held; return make(a) }
  try {
    await create()
    await press('取消', sheet())
    await press('建立群組…')
    await type('另一個')
    go()
    await settle()
    assert.ok(said().includes(GROUP_MADE_TEXT.already('財務小組')), said())
    assert.equal(sheet().querySelector('.gs-input').value, '另一個')
  } finally { answers.relay_group = make }
})

test('窄的畫面按返回鍵關框：人留在名單，清單回來也不拉走', async () => {
  await fresh(400)
  await create()
  win.history.back()
  await settle()
  assert.ok(!sheet())
  back.down = false
  await timer()
  assert.deepEqual([ui.active, narrowColumn()], ['', 'list'])
})

test('清單有讀到：照舊直接打開，不多一步', async () => {
  await fresh(1200)
  back.down = false
  await create()
  assert.ok(!sheet())
  assert.equal(active(), '財務小組')
})
