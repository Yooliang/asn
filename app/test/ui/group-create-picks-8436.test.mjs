import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vue, answers, focus, listHtml, resize, settle, win } from '../helpers/list-page-rig.mjs'
import { PID } from '../fake-relay.mjs'

const ME = '~u:me'
const AI = ['財務', '審稿', '業務'].map(name => ({ name, status: 'idle', engine: 'claude', partner_id: PID('self', name) }))
const back = { rooms: [], down: false, next: '', ids: [] }
const memberOf = key => ({ key, name: key.split('~')[1], display_label: key.split('~')[1], member_kind: 'ai', kind: 'window', mine: true, online: true })
const mk = (id, name, ai = []) => ({ id, name, is_host: true, members: [{ key: ME, member: ME, display_label: '阿明', member_kind: 'human', role: 'owner', mine: true }, { key: 'x:r2', display_label: '報表', member_kind: 'ai', kind: 'window', mine: false, online: true }, ...ai.map(memberOf)], mine: [{ member: ME, unread: 0 }], last_seq: 0 })
answers.relay_list = () => ({ members: [{ id: 'self', name: '家用機', agents: structuredClone(AI) }] })
answers.relay_rooms = () => {
  if (back.down) throw new Error('relay_rooms 連線失敗：x')
  return { rooms: structuredClone(back.rooms), signed: true }
}
answers.relay_room_read = () => ({ messages: [] })
answers.relay_group = async ({ action, body }) => {
  if (action !== 'group_create') return {}
  const how = back.next
  back.next = ''
  back.ids.push(body.id)
  if (how === 'away') throw new Error('group_create 連線失敗：x')
  if (back.rooms.some(r => r.id === body.id)) throw new Error('group_create HTTP 409 id_taken')
  back.rooms.push(mk(body.id, body.name, [...body.ai].reverse()))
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

const EARLIER = '帶進去的是先前勾的夥伴，不是這次勾的，要改請到「成員與設定」。'
const NOBODY = '先前沒有勾夥伴，這次勾的沒有帶進去，要加請到「成員與設定」。'
const sheet = () => win.document.querySelector('.gs-panel')
const said = () => sheet()?.querySelector('.gs-body')?.textContent.replace(/\s+/g, ' ').trim() ?? ''
const buttons = () => [...sheet().querySelectorAll('.gs-foot button')].map(b => b.textContent.trim())
const press = async text => {
  const b = [...sheet().querySelectorAll('.gs-foot button')].find(x => x.textContent.trim() === text)
  assert.ok(b && !b.disabled, `按不到「${text}」`)
  b.click()
  await settle()
}
const open = async () => { groupFlow.openCreate(); await settle() }
const pick = async names => {
  const rows = [...sheet().querySelectorAll('.gs-pick')]
  assert.equal(rows.length, AI.length)
  for (const row of rows) {
    const box = row.querySelector('input')
    if (box.checked !== names.includes(row.querySelector('.gs-pick-name').textContent)) box.dispatchEvent(new win.Event('change'))
  }
  await settle()
}
const send = async (name, names, how = '') => {
  const i = sheet().querySelector('.gs-input')
  i.value = name
  i.dispatchEvent(new win.Event('input'))
  await pick(names)
  back.next = how
  await press('建立')
}
const timer = async () => { await refreshRooms('timer'); await settle() }
const active = () => (ui.active ? hub.raw(ui.active.replace('room:', ''))?.name : '')
const inside = () => back.rooms.map(r => r.members.filter(m => m.mine && m.member_kind === 'ai').map(m => m.name))

async function fresh(width = 1200) {
  groupFlow.close()
  await settle()
  Object.assign(back, { rooms: [], down: false, next: '', ids: [] })
  Object.assign(ui, { mode: 'merged', tabs: [], active: '' })
  roster.openedRooms.clear()
  focus.on = true
  await resize(width)
  await roster.core.refreshRoster()
  await timer()
  await open()
}

for (const [size, width] of [['寬的畫面', 1200], ['窄的畫面', 400]]) {
  test(`#8436 ${size}：建好了但回應斷掉，改勾別的夥伴再按：說帶進去的是先前勾的、到哪裡改，按打開才進去`, async () => {
    await fresh(width)
    await send('財務小組', ['財務'], 'lost')
    await send('財務小組', ['審稿'])
    assert.equal(said(), `${GROUP_MADE_TEXT.create('財務小組')}${EARLIER}`)
    assert.deepEqual(buttons(), ['關閉', '打開'])
    assert.equal(active(), '')
    await press('打開')
    assert.ok(!sheet())
    assert.equal(active(), '財務小組')
    assert.deepEqual(inside(), [['財務']])
  })
}

test('#8436 名字和勾選都改了：兩句都說', async () => {
  await fresh()
  await send('財務小組', ['財務'], 'lost')
  await send('業務小組', ['財務', '業務'])
  assert.equal(said(), `群組已經用「財務小組」建好了，沒有改成「業務小組」。要改名，打開後再改。${EARLIER}`)
  assert.deepEqual(buttons(), ['關閉', '打開'])
})

test('#8436 只改名字、勾的一樣：不提夥伴', async () => {
  await fresh()
  await send('財務小組', ['財務', '審稿'], 'lost')
  await send('業務小組', ['審稿', '財務'])
  assert.equal(said(), GROUP_MADE_TEXT.create('財務小組', '業務小組'))
})

test('#8436 第一次沒勾、這次才勾：說沒有帶進去', async () => {
  await fresh()
  await send('財務小組', [], 'lost')
  await send('財務小組', ['財務'])
  assert.equal(said(), `${GROUP_MADE_TEXT.create('財務小組')}${NOBODY}`)
})

test('#8436 勾的一樣，先取消再勾回來也算一樣：照舊直接打開', async () => {
  await fresh()
  await send('財務小組', ['財務', '審稿'], 'lost')
  await pick([])
  await send('財務小組', ['審稿', '財務'])
  assert.ok(!sheet(), said())
  assert.equal(active(), '財務小組')
})

test('#8436 按了好幾次、每次勾的不同：照群組裡真的有誰決定說不說', async () => {
  await fresh()
  await send('財務小組', ['財務'], 'away')
  await send('財務小組', ['審稿', '業務'], 'lost')
  await send('財務小組', ['審稿', '業務'])
  assert.ok(!sheet(), said())
  assert.deepEqual([active(), inside()[0].sort()], ['財務小組', ['審稿', '業務'].sort()])
  await fresh()
  await send('財務小組', ['財務'], 'away')
  await send('財務小組', ['審稿'], 'lost')
  await send('財務小組', ['財務'])
  assert.equal(said(), `${GROUP_MADE_TEXT.create('財務小組')}${EARLIER}`)
})

test('#8436 清單剛好沒讀到、分得出是哪一次勾的：先說，讀到就打開', async () => {
  await fresh()
  await send('財務小組', ['財務'], 'lost')
  back.down = true
  await send('財務小組', ['審稿'])
  assert.ok(said().startsWith(`${GROUP_MADE_TEXT.create('財務小組')}${EARLIER}`) && said().includes(GROUP_MADE_TEXT.wait), said())
  back.down = false
  await timer()
  assert.ok(!sheet(), said())
  assert.equal(active(), '財務小組')
})

test('#8436 清單剛好沒讀到、分不出是哪一次勾的：不亂猜，讀到才說，不直接跳進去', async () => {
  await fresh()
  await send('財務小組', ['財務'], 'away')
  await send('財務小組', ['審稿'], 'lost')
  back.down = true
  await send('財務小組', ['業務'])
  assert.ok(said().includes(GROUP_MADE_TEXT.wait) && !said().includes('先前'), said())
  back.down = false
  await timer()
  assert.equal(said(), `${GROUP_MADE_TEXT.create('財務小組')}${EARLIER}`)
  assert.deepEqual([active(), buttons()], ['', ['關閉', '打開']])
})

test('#8436 關掉框再開，打同一個名字、勾別的夥伴：照樣說；真的建成過一次就重新算', async () => {
  await fresh()
  await send('財務小組', ['財務'], 'lost')
  await press('取消')
  await open()
  await send('財務小組', ['審稿'])
  assert.equal(said(), `${GROUP_MADE_TEXT.create('財務小組')}${EARLIER}`)
  await press('關閉')
  await open()
  await send('財務小組', ['審稿'])
  assert.ok(!sheet(), said())
  assert.deepEqual(inside(), [['財務'], ['審稿']])
})
