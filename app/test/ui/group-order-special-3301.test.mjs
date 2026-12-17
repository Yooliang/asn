import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { groupItems, groupOrderRows, moveGroupOrder, placeGroups } from '../../ui/lib/roster/dims.mjs'
import { chatListRows } from '../../ui/lib/roster/recent.mjs'
import { withUnreadGroup } from '../../ui/lib/roster/unread-group.mjs'
import { withRoomsGroup } from '../../ui/lib/roster/narrow-chat-tab.mjs'
import { withArchivedGroup } from '../../ui/lib/partner/archive.mjs'
import { injectPendingGroups, pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { AsnLookPanel, LOOK_GROUP_ORDER_DEVICE, lookItems } from '../../ui/parts/look-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NOW = Date.parse('2026-12-17T12:00:00Z')
const f = (nick, status, extra = {}) => ({ id: `H/${nick}`, node: 'H', device: '家用', nick, status, ...extra })
const friends = [f('米', 'online', { activity: 'active', unread: 2, engine: 'claude' }), f('豆', 'online', { activity: 'idle', engine: 'gemini' }), f('麥', 'offline', { engine: 'aegis' }), f('稻', 'online', { node: 'W', device: '公司', activity: 'active', engine: 'codex' }), f('等', 'away', { activity: 'active', engine: 'claude' })]
const archived = [f('舊', 'offline', { archived: true })]
const room = { chatId: 'room:g1', name: '園遊會', count: 3, unread: 0, last: '帳篷兩頂', at: NOW - 5000 }
const rowsOf = fr => chatListRows({ friends: fr, logOf: id => (id === 'H/米' ? [{ k: 'them', t: NOW - 1000 }] : []), rooms: [room], now: NOW })
const rows = rowsOf(friends)
const readAll = rowsOf(friends.map(x => ({ ...x, unread: 0 })))
const pending = [pendingFriend({ node: 'H', device: '家用', name: 'Gemini-2', profileId: 'gemini', mode: 'background' })]

const roster = (groupDim, groupOrder, { rooms = true, waiting = pending, unread = true } = {}) => {
  const shown = withArchivedGroup(injectPendingGroups(groupItems(friends, groupDim, { selfNode: 'H', groupOrder }), waiting), archived)
  return placeGroups(withUnreadGroup(withRoomsGroup(shown, rooms ? [room] : []), unread ? rows : readAll, ''), groupOrder).map(g => g.key)
}

test('#3301 第三片：沒排過特殊組的舊存檔，名單先後跟現在一模一樣', () => {
  assert.deepEqual(roster('status', []), ['status:pending', 'unread', 'rooms', 'status:active', 'status:idle', 'status:offline', '__archived'])
  assert.deepEqual(roster('status', ['status:idle', 'status:active']), ['status:pending', 'unread', 'rooms', 'status:idle', 'status:active', 'status:offline', '__archived'])
  assert.deepEqual(roster('device', [], { waiting: [] }), ['unread', 'rooms', 'device:H', 'device:W', '__archived'])
})

test('#3301 第三片：未讀、群組對話、已封存照存下的順序排，名單和設定頁的列同一個先後', () => {
  let order = []
  for (let i = 0; i < 6; i++) order = moveGroupOrder('status', order, '__archived', -1, { rooms: true })
  order = moveGroupOrder('status', order, 'unread', 1, { rooms: true })
  assert.deepEqual(groupOrderRows('status', order, { rooms: true }).map(r => r.key), ['__archived', 'rooms', 'unread', 'status:busy', 'status:active', 'status:idle', 'status:offline'])
  assert.deepEqual(roster('status', order), ['status:pending', '__archived', 'rooms', 'unread', 'status:active', 'status:idle', 'status:offline'])
})

test('#3301 第三片：待處理固定最前，不在組的先後裡，舊存檔排過它也不動', () => {
  assert.ok(!groupOrderRows('status', []).some(r => r.key === 'status:pending'))
  assert.deepEqual(roster('status', ['status:offline', 'unread', 'status:pending'])[0], 'status:pending')
  assert.deepEqual(roster('engine', ['__archived', 'unread', 'pending'])[0], 'pending')
})

test('#3301 第三片：分組依設備時「各設備」一起移，設備之間照原順序；不分組時「全部夥伴」可排', () => {
  assert.deepEqual(groupOrderRows('device', [], { rooms: true }).map(r => r.label), ['未讀', '群組對話', '各設備', '已封存'])
  const up = moveGroupOrder('device', moveGroupOrder('device', [], 'device:*', -1, { rooms: true }), 'device:*', -1, { rooms: true })
  assert.deepEqual(roster('device', up, { waiting: [] }), ['device:H', 'device:W', 'unread', 'rooms', '__archived'])
  assert.deepEqual(groupOrderRows('none', []).map(r => r.label), ['未讀', '全部夥伴', '已封存'])
  assert.deepEqual(roster('none', moveGroupOrder('none', [], 'none', -1), { rooms: false }), ['none', 'unread', '__archived'])
})

test('#3301 第三片：不在固定清單的廠商組跟在它前一組後面，不會跑到已封存後面', () => {
  const order = moveGroupOrder('engine', [], '__archived', -1)
  assert.deepEqual(roster('engine', order, { waiting: [], rooms: false }), ['unread', 'engine:claude', 'engine:gemini', 'engine:codex', 'engine:aegis', '__archived'])
})

test('#3301 第三片：外觀頁窄版多一列群組對話，寬版沒有；分組依設備另寫設備之間照設備頁', () => {
  const values = { skin: 'aero', frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color', tabDim: 'status', groupDim: 'device', groupOrder: [] }
  const wide = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin: 'aero', layout: 'split', values })
  try {
    assert.deepEqual(wide.findAll('.asn-look-order-row').map(r => r.querySelector('span').textContent), ['未讀', '各設備', '已封存'])
    assert.equal(wide.find('.asn-look-order .asn-note').textContent.trim(), LOOK_GROUP_ORDER_DEVICE)
  } finally { wide.unmount() }
  const narrow = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin: 'aero', layout: 'stack', values: { ...values, groupPicked: true } })
  try {
    assert.deepEqual(narrow.findAll('.asn-look-order-row').map(r => r.querySelector('span').textContent), ['未讀', '群組對話', '各設備', '已封存'])
  } finally { narrow.unmount() }
})

test('#3301 第三片：名單畫面的分組最後經 placeGroups 照 dims.groupOrder 排', () => {
  assert.match(read('../../ui/pages/list/use-tabs-prefs.mjs'), /placeGroups\(withUnreadGroup\(withRoomsGroup\(shown\.value, narrowRooms\.value\)[^\n]*\), dims\.groupOrder\)/)
})

test('#3301 第三片：use-tabs-prefs 不 import list.js，互相 import 會讓名單頁載入卡住', () => {
  assert.doesNotMatch(read('../../ui/pages/list/use-tabs-prefs.mjs'), /from '\.\/list\.js'/)
})

test('#3301 第三片：別的分組依把已封存移到最上面，這頁沒有未讀時，名單仍跟設定頁的列同一個先後', () => {
  let order = []
  for (let i = 0; i < 9; i++) order = moveGroupOrder('engine', order, '__archived', -1)
  const listed = groupOrderRows('status', order, { rooms: true }).map(r => r.key)
  assert.deepEqual(listed, ['__archived', 'unread', 'rooms', 'status:busy', 'status:active', 'status:idle', 'status:offline'])
  const shown = roster('status', order, { unread: false })
  assert.deepEqual(shown, ['status:pending', '__archived', 'rooms', 'status:active', 'status:idle', 'status:offline'])
  assert.deepEqual(roster('device', order, { unread: false, waiting: [] }), ['__archived', 'rooms', 'device:H', 'device:W'])
  assert.deepEqual(roster('status', order, { unread: false, rooms: false }), ['status:pending', '__archived', 'status:active', 'status:idle', 'status:offline'])
})

test('#3301 第三片：只排過狀態組的舊存檔，在分組依設備移已封存，狀態頁的未讀仍在最上面', () => {
  const old = ['status:pending', 'status:active', 'status:busy', 'status:idle', 'status:offline']
  const before = groupOrderRows('status', old).map(r => r.key)
  const moved = moveGroupOrder('device', old, '__archived', -1)
  assert.deepEqual(groupOrderRows('device', moved).map(r => r.key), ['unread', '__archived', 'device:*'])
  assert.deepEqual(groupOrderRows('status', moved).map(r => r.key), before)
  assert.equal(before[0], 'unread')
})
