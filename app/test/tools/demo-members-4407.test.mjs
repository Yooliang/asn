import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { DEFAULT_TABLE, SCREENS } from '../../../site_demo/lib/screens.mjs'
import { tableAt } from '../smoke/lib/scenario-page.mjs'
import { injectSource } from '../smoke/smoke-lib.mjs'
import { memberRows } from '../../ui/lib/rooms/groups.mjs'
import { memberCards, memberNotes } from '../../ui/lib/rooms/member-cards.mjs'

const cell = () => {
  const s = SCREENS.find(x => x.id === 'd-group')?.states.find(x => x.id === 'members')
  assert.ok(s, '預覽站要有 d-group／members 這一格')
  return s
}

const backend = s => {
  const table = { ...DEFAULT_TABLE, ...tableAt({ name: `d-group-${s.id}`, state: s.state, page: s.page }), ...s.patch }
  const sandbox = { console, setTimeout, setInterval, clearInterval, Date, localStorage: { removeItem() {}, setItem() {}, getItem: () => null } }
  vm.runInNewContext(['globalThis.window = globalThis;', injectSource(table)].join('\n'), sandbox)
  return async (cmd, args) => JSON.parse(JSON.stringify(await sandbox.__TAURI__.core.invoke(cmd, args)))
}

test('#4407 示範站群組：成員與設定那格從群組選單點進去，假後台給得出主持人、真人與 AI 成員', async () => {
  const s = cell()
  assert.ok(s.steps.some(x => x.click && x.text === '成員與設定'))
  assert.ok(s.steps.some(x => x.wait === '.gs-panel .gs-members' && x.text === '這位是會計師'), '要等身分備註載入完才算走到，改備註入口才在')
  const invoke = backend(s)
  const { rooms } = await invoke('relay_rooms', {})
  const room = rooms.find(r => r.id === 'g1')
  assert.ok(room, '假後台要有 g1 群組')
  assert.equal(room.is_host, true, '示範的人是主持人，才看得到移出')
  const rows = memberRows(room.members)
  assert.deepEqual(rows.filter(r => r.kind === 'human').map(r => [r.label, r.host, r.mine]), [['我', true, true], ['王小姐', false, false], ['林經理', false, false]])
  assert.ok(rows.some(r => r.kind === 'ai' && r.mine), '要有自己帶進來的 AI')
  assert.ok(rows.filter(r => r.kind === 'human' && !r.mine).every(r => /^x:/.test(r.ref)), '別人那列要帶對外代號，移出才送得出去')
})

test('#4407 示範站群組：成員與設定那格讀得到自己邀的人的身分備註與卡片張數', async () => {
  const s = cell()
  const invoke = backend(s)
  const { notes } = await invoke('relay_group', { action: 'group_note_list', body: { room: 'g1' } })
  const { rooms } = await invoke('relay_rooms', {})
  const wang = memberRows(rooms.find(r => r.id === 'g1').members).find(r => r.label === '王小姐')
  const mine = memberNotes(notes)
  assert.deepEqual(Object.keys(mine), [wang.ref], '備註的 key 要對上王小姐那列，畫面才找得到改備註入口')
  assert.deepEqual(mine[wang.ref], { invitedByMe: true, aiNote: '這位是會計師' }, '只有自己邀的那位有改備註入口')
  const cards = memberCards(notes)
  const rows = Object.values(cards).flat()
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0].ask, rows[0].exec], [2, 0])
})
