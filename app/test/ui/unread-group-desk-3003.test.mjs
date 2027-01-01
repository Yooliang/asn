// #3003 第②項：電腦版夥伴頁最上面的「未讀」組，規則和手機版同一份（lib/roster/recent.mjs）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chatListRows } from '../../ui/lib/roster/recent.mjs'
import { withUnreadGroup } from '../../ui/lib/roster/unread-group.mjs'
import { groupHeading } from '../../ui/lib/roster/tabs.mjs'
import { AsnRoomAvatar } from '../../ui/lib/avatar/room-avatar.mjs'
import { roomHue } from '../../ui/lib/rooms/groups.mjs'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')
const read = (...p) => fs.readFileSync(path.join(ui, ...p), 'utf8').replace(/\r\n/g, '\n')
const NOW = Date.parse('2026-12-09T12:00:00Z')
const logs = { a: [{ k: 'them', t: NOW - 9000 }], b: [{ k: 'them', t: NOW - 1000 }] }
const friends = [{ id: 'a', nick: '小米', unread: 1, status: 'offline', psm: 'demo' }, { id: 'b', nick: '麥芽', unread: 2, status: 'online' }, { id: 'c', nick: '阿豆', unread: 0 }]
const room = { chatId: 'room:g1', name: '園遊會', count: 3, unread: 4, last: '帳篷兩頂', at: NOW - 5000 }
const rowsOf = (fr, rooms) => chatListRows({ friends: fr, logOf: id => logs[id] ?? [], rooms, now: NOW })
const device = [{ key: 'device:P', kind: 'device', label: '示範電腦', items: [friends[2]] }]

test('#3003 未讀組在所有分組之上：夥伴（含離線）與群組、最新的在前，標題寫人數', () => {
  const out = withUnreadGroup(device, rowsOf(friends, [room]), '', id => `最後一句 ${id}`)
  assert.deepEqual(out.map(g => g.key), ['unread', 'device:P'])
  assert.deepEqual(out[0].items.map(c => [c.id, c.unread, c.psm]), [['b', 2, '最後一句 b'], ['room:g1', 4, '帳篷兩頂'], ['a', 1, '最後一句 a']])
  assert.equal(out[0].items[1].roomRow, room)
  assert.equal(groupHeading(out[0]), '未讀 (3)', '和旁邊「活躍 (2)」同一種寫法')
  assert.equal(friends[0].psm, 'demo', '不改到名單上原本那一份')
})

test('#3003 讀完整組消失；搜尋時藏起來（同手機版）', () => {
  const done = rowsOf(friends.map(f => ({ ...f, unread: 0 })), [{ ...room, unread: 0 }])
  assert.equal(withUnreadGroup(device, done, ''), device)
  assert.equal(withUnreadGroup(device, rowsOf(friends, [room]), '米'), device)
})

test('#3003 群組頭像只有一份：未讀組與「對話」分頁用同一個元件', () => {
  const html = read('pages', 'list', 'list.html')
  assert.equal(html.match(/<asn-room-avatar /g)?.length, 2)
  assert.equal(/class="[^"]*room-av[ "-]/.test(html.replaceAll('asn-room-avatar', '')), false, '頁面不再自己刻群組頭像')
  assert.match(read('pages', 'list', 'list.js'), /app\.component\('asn-room-avatar', AsnRoomAvatar\)/)
  assert.match(AsnRoomAvatar.template, /class="room-av-wrap" :style="\{ '--h': hue \}"><span class="dp xs room-av st-online"/, '和個人名單同一個 dp xs 尺寸')
  assert.match(AsnRoomAvatar.template, /<pin-dot v-if="pinned">/, '群組頭像也有釘選徽章')
  assert.equal(AsnRoomAvatar.computed.initial.call({ name: '園遊會' }), '園')
  assert.equal(AsnRoomAvatar.computed.hue.call({ name: '園遊會' }), roomHue('園遊會'))
})

test('#3003 接線：電腦版夥伴頁畫的是帶「未讀」的那一份', () => {
  const html = read('pages', 'list', 'list.html')
  assert.equal(html.includes('<div v-for="g in partnerGroups" :key="g.key" :class="{ \'g-plain\': g.kind === \'none\' }">'), true)
  assert.equal(html.includes('v-bind="listRowPressOf(c.roomRow ? { room: c.roomRow } : { friend: c })"'), true, '群組列接長按與右鍵')
  assert.equal(read('pages', 'list', 'buddy-menu.mjs').includes('openRoomMenu(t.room, at)'), true, '群組列右鍵與長按開群組選單')
  assert.match(read('pages', 'list', 'use-tabs-prefs.mjs'), /withUnreadGroup\(withRoomsGroup\(shown\.value, narrowRooms\.value, chatPins\.value\), chatAll\.value, normalizeSearchQuery\(query\.value\)/)
  assert.match(read('pages', 'list', 'list.js'), /partnerGroups, emptyText, openAd, stepAd/, '樣板拿得到')
})
