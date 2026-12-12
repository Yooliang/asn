import { test } from 'node:test'
import assert from 'node:assert/strict'
import { statusGroupOf } from '../../ui/lib/roster/activity.mjs'
import { groupInDevice } from '../../ui/lib/roster/tabs.mjs'
import { groupItems } from '../../ui/lib/roster/dims.mjs'
import { injectPendingGroups, pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { withUnreadGroup } from '../../ui/lib/roster/unread-group.mjs'
import { chatListRows } from '../../ui/lib/roster/recent.mjs'
import { waitTone } from '../../ui/lib/notice/ask-box.mjs'

const f = (nick, status, extra = {}) => ({ id: `H/${nick}`, node: 'H', device: '家用', nick, status, ...extra })

test('#3293 各列歸到哪一組：開啟中、等你回應、等你按確認、要重新登入＝待處理；忙碌＝忙碌；其餘照活躍度', () => {
  assert.equal(statusGroupOf(f('a', 'away', { pending: true })), 'pending')
  assert.equal(statusGroupOf(f('b', 'away', { activity: 'active' })), 'pending')
  assert.equal(statusGroupOf(f('c', 'awaiting')), 'pending')
  assert.equal(statusGroupOf(f('d', 'login-required', { activity: 'active' })), 'pending')
  assert.equal(statusGroupOf(f('e', 'busy', { activity: 'idle' })), 'busy')
  assert.equal(statusGroupOf(f('g', 'online', { activity: 'active' })), 'active')
  assert.equal(statusGroupOf(f('h', 'quota')), 'idle')
  assert.equal(statusGroupOf(f('i', 'offline')), 'offline')
})

test('#3293 讀畫面認出來的停住（只改說明字、不改狀態）也進待處理，和名單上的手掌同一個判斷', () => {
  const stuck = [
    f('權', 'busy', { psm: '等你回答：權限' }),
    f('計', 'online', { activity: 'active', psm: '等你回答：計畫' }),
    f('額', 'quota', { psm: '額度用完：等你選' }),
    f('登', 'online', { activity: 'active', psm: '需要登入' }),
  ]
  for (const x of stuck) assert.equal(statusGroupOf(x), 'pending', x.psm)
  for (const x of stuck.slice(0, 3)) assert.notEqual(waitTone(x), '', `${x.psm} 名單上有手掌`)
  assert.deepEqual(groupInDevice([...stuck, f('閒', 'online')], 'status').map(g => [g.key, g.items.length]), [['status:pending', 4], ['status:idle', 1]])
  assert.equal(statusGroupOf(f('完', 'quota', { psm: '額度用完' })), 'idle', '額度用完沒在等人選，不算待處理')
  assert.equal(statusGroupOf(f('離', 'offline', { psm: '等你回答：權限' })), 'offline', '離線的照舊進離線')
})

test('#3293 依狀態分組的順序：待處理 → 忙碌 → 活躍 → 閒置 → 離線，空組不列', () => {
  const items = [f('離', 'offline'), f('閒', 'online', { activity: 'idle' }), f('活', 'online', { activity: 'active' }), f('忙', 'busy', { activity: 'active' }), f('等', 'away', { activity: 'active' })]
  assert.deepEqual(groupInDevice(items, 'status').map(g => [g.key, g.label, g.items.map(x => x.nick).join('')]), [
    ['status:pending', '待處理', '等'], ['status:busy', '忙碌', '忙'], ['status:active', '活躍', '活'], ['status:idle', '閒置', '閒'], ['status:offline', '離線', '離'],
  ])
})

test('#3293 依設備或廠商分組時，待處理那幾位排在組的最上面，其餘照原本的順序', () => {
  const items = [f('甲', 'online', { engine: 'claude', lastAt: 3 }), f('乙', 'busy', { engine: 'claude', lastAt: 2 }), f('丙', 'login-required', { engine: 'claude', lastAt: 1 }), f('丁', 'awaiting', { engine: 'claude', lastAt: 0 })]
  const byTime = (a, b) => b.lastAt - a.lastAt
  assert.deepEqual(groupItems(items, 'device', { selfNode: 'H' })[0].items.map(x => x.nick), ['丙', '丁', '甲', '乙'])
  assert.deepEqual(groupInDevice(items, 'engine', byTime)[0].items.map(x => x.nick), ['丙', '丁', '甲', '乙'])
})

test('#3293 依狀態分組已有「待處理」組時，正在開的夥伴放進同一組，不另開第二個「待處理」', () => {
  const groups = groupInDevice([f('等', 'away'), f('閒', 'online')], 'status')
  const p = pendingFriend({ node: 'H', device: '家用', name: 'Gemini-2', profileId: 'gemini', mode: 'background' })
  const out = injectPendingGroups(groups, [p])
  assert.deepEqual(out.map(g => g.label), ['待處理', '閒置'])
  assert.deepEqual(out[0].items.map(x => x.nick), ['Gemini-2', '等'])
})

test('#3293 有「待處理」組時它排第一，「未讀」接在後面；沒有就照舊未讀在最上面', () => {
  const NOW = Date.parse('2026-12-12T12:00:00Z')
  const fr = [f('米', 'online', { unread: 2 })]
  const rows = chatListRows({ friends: fr, logOf: () => [{ k: 'them', t: NOW - 1000 }], rooms: [], now: NOW })
  const groups = groupInDevice([f('等', 'away'), f('忙', 'busy'), ...fr], 'status')
  assert.deepEqual(withUnreadGroup(groups, rows, '').map(g => g.key), ['status:pending', 'unread', 'status:busy', 'status:idle'])
  const noPending = groupInDevice([f('忙', 'busy'), ...fr], 'status')
  assert.deepEqual(withUnreadGroup(noPending, rows, '').map(g => g.key), ['unread', 'status:busy', 'status:idle'])
  const loose = injectPendingGroups(groupInDevice(fr, 'engine'), [pendingFriend({ node: 'H', device: '家用', name: 'X', profileId: 'claude', mode: 'window' })])
  assert.deepEqual(withUnreadGroup(loose, rows, '').map(g => g.key), ['pending', 'unread', 'engine:other'])
  const rooms = [{ key: 'rooms', kind: 'rooms', label: '群組', items: [] }, ...groups]
  assert.deepEqual(withUnreadGroup(rooms, [], '').map(g => g.key), ['status:pending', 'rooms', 'status:busy', 'status:idle'], '沒有未讀時待處理也排第一')
})
