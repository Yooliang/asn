import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { groupItems, placeGroups } from '../../ui/lib/roster/dims.mjs'
import { rosterOrder, rosterShownGroups } from '../../ui/lib/chat/search.mjs'
import { groupHeading } from '../../ui/lib/roster/tabs.mjs'
import { chatListRows } from '../../ui/lib/roster/recent.mjs'
import { withUnreadGroup } from '../../ui/lib/roster/unread-group.mjs'
import { withRoomsGroup } from '../../ui/lib/roster/narrow-chat-tab.mjs'
import { withArchivedGroup } from '../../ui/lib/partner/archive.mjs'
import { friendId } from '../../ui/lib/partner-id.mjs'
import { PIN_GROUP_KEY, PIN_GROUP_LABEL, withPinnedGroup } from '../../ui/lib/roster/pinned-group.mjs'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NOW = Date.parse('2026-12-21T02:00:00Z')
const code = n => `p_${String(n).padStart(20, '0')}`
const ID = { 阿明: friendId('H', code(1)), 翻譯: friendId('H', code(2)), 設計: friendId('L', code(3)), 測試: friendId('L', code(4)), 客服: friendId('O', code(5)), 財務: friendId('O', code(6)) }
const F = (node, device, nick, extra = {}) => ({ id: ID[nick], partnerId: ID[nick].split('/')[1], node, device, nick, status: 'online', engine: 'claude', lastAt: NOW - 1000, ...extra })
const FRIENDS = [
  F('H', '書房電腦', '阿明'), F('H', '書房電腦', '翻譯', { lastAt: NOW - 500 }),
  F('L', '筆電', '設計', { lastAt: NOW - 900 }), F('L', '筆電', '測試'),
  F('O', '辦公室', '客服', { lastAt: NOW - 100 }), F('O', '辦公室', '財務', { unread: 2 }),
]
const pins = (...ids) => ({ pins: ids.map((id, i) => ({ id, at: i + 1 })), unpinned: [], rev: 1 })
const keys = groups => groups.map(g => g.key)
const nicks = g => g.items.map(f => f.nick)
const room = { chatId: 'room:g1', name: '產品小組', count: 2, unread: 0, last: '明天開會', at: NOW - 5000 }

const composed = (groupDim, p, { sortBy } = {}) => {
  const shown = rosterShownGroups(FRIENDS, { tabDim: 'none', tabKey: null, groupDim, selfNode: 'H', selfName: '書房電腦', query: '', plainText: s => s, pins: p, sortBy })
  const rows = chatListRows({ friends: FRIENDS, logOf: () => [], rooms: [room], now: NOW })
  const placed = placeGroups(withUnreadGroup(withRoomsGroup(withArchivedGroup(shown, []), [room]), rows, ''), [])
  return withPinnedGroup(placed, p, rosterOrder(p, sortBy))
}

test('#3301 釘選自成一組：放在最上面，釘選的夥伴離開原本那組，組裡沒人就整組消失', () => {
  const groups = composed('device', pins(ID.翻譯, ID.設計, ID.客服))
  assert.equal(groups[0].key, PIN_GROUP_KEY)
  assert.equal(groups[0].label, PIN_GROUP_LABEL)
  assert.deepEqual(nicks(groups[0]), ['客服', '翻譯', '設計'])
  const byKey = Object.fromEntries(groups.map(g => [g.key, g]))
  assert.deepEqual(nicks(byKey['device:H']), ['阿明'])
  assert.deepEqual(nicks(byKey['device:L']), ['測試'])
  assert.deepEqual(nicks(byKey['device:O']), ['財務'])
  const all = composed('device', pins(ID.阿明, ID.翻譯))
  assert.deepEqual(keys(all).filter(k => k.startsWith('device:')), ['device:L', 'device:O'])
})

test('#3301 釘選自成一組：在未讀、群組對話與各分組之前，每一位只出現一次（未讀組照舊另列）', () => {
  const groups = composed('device', pins(ID.翻譯, ID.財務))
  assert.deepEqual(keys(groups), [PIN_GROUP_KEY, 'unread', 'rooms', 'device:H', 'device:L', 'device:O'])
  const seen = groups.filter(g => g.key !== 'unread').flatMap(nicks)
  assert.equal(new Set(seen).size, seen.length)
  assert.deepEqual(nicks(groups.find(g => g.key === 'unread')), ['財務'])
  assert.deepEqual(nicks(groups[0]), ['翻譯', '財務'])
})

test('#3301 釘選自成一組：換分組依（廠商、狀態）也一樣', () => {
  for (const dim of ['engine', 'status']) {
    const groups = composed(dim, pins(ID.測試))
    assert.equal(groups[0].key, PIN_GROUP_KEY)
    assert.deepEqual(nicks(groups[0]), ['測試'])
    assert.ok(!groups.slice(1).some(g => g.items.some(f => f.id === ID.測試 && g.key !== 'unread')))
  }
})

test('#3301 釘選自成一組：沒有釘選就沒有這一組，名單跟原本一模一樣', () => {
  const base = composed('device', pins())
  assert.ok(!keys(base).includes(PIN_GROUP_KEY))
  const raw = [{ key: 'device:H', kind: 'device', items: [FRIENDS[0]] }]
  assert.equal(withPinnedGroup(raw, pins()), raw)
  assert.equal(withPinnedGroup(raw, pins(ID.設計)), raw)
})

test('#3301 釘選自成一組：不分組的單欄名單維持單欄，釘選只在最前面；群組對話、已封存、通知不被抽走', () => {
  const flat = groupItems(FRIENDS, 'none', { selfNode: 'H' })
  assert.equal(withPinnedGroup(flat, pins(ID.翻譯)), flat)
  const other = [
    { key: 'rooms', kind: 'rooms', items: [{ id: room.chatId, nick: room.name, roomRow: room }] },
    { key: '__archived', kind: 'archived', items: [FRIENDS[0]] },
    { key: '__notice', kind: 'notice', items: [FRIENDS[1]] },
  ]
  assert.equal(withPinnedGroup(other, pins(room.chatId, ID.阿明, ID.翻譯)), other)
  const mixed = [{ key: 'unread', kind: 'unread', items: [FRIENDS[1]] }, { key: 'device:H', kind: 'device', items: [FRIENDS[0], FRIENDS[1]] }]
  const out = withPinnedGroup(mixed, pins(ID.翻譯))
  assert.deepEqual(keys(out), [PIN_GROUP_KEY, 'unread', 'device:H'])
  assert.deepEqual(nicks(out[1]), ['翻譯'])
  assert.deepEqual(nicks(out[2]), ['阿明'])
})

test('#3301 釘選自成一組：待處理組不抽人，釘選的夥伴在待處理時仍留在待處理，待處理固定最前（#3293）', () => {
  const waiting = { ...FRIENDS[1], status: 'online' }
  const pendingGroup = { key: 'status:pending', kind: 'status', label: '待處理', items: [waiting] }
  const looseGroup = { key: 'pending', label: '待處理', items: [waiting] }
  const device = { key: 'device:L', kind: 'device', items: [FRIENDS[2], FRIENDS[3]] }
  for (const g of [pendingGroup, looseGroup]) {
    const out = withPinnedGroup([g, device], pins(ID.翻譯, ID.設計))
    assert.deepEqual(keys(out), [PIN_GROUP_KEY, g.key, 'device:L'])
    assert.deepEqual(nicks(out[1]), ['翻譯'])
    assert.deepEqual(nicks(out[0]), ['設計'])
  }
})

test('#3301 釘選自成一組：組內照現在選的排序依，標題只寫人數', () => {
  const byName = composed('device', pins(ID.翻譯, ID.設計, ID.客服), { sortBy: 'name' })
  assert.deepEqual(nicks(byName[0]), ['設計', '客服', '翻譯'].sort((a, b) => a.localeCompare(b, 'zh-Hant')))
  assert.equal(groupHeading(byName[0]), '釘選（3）')
  assert.equal(groupHeading({ kind: 'device', label: '筆電', items: [FRIENDS[2], { ...FRIENDS[3], status: 'offline' }] }), '筆電 (1/2)')
})

test('#3301 釘選自成一組：清單頁真的接上，在排完先後之後才放到最上面', () => {
  const prefs = read('pages/list/use-tabs-prefs.mjs')
  assert.match(prefs, /const placedGroups = \(\) => withPinnedGroup\(placeGroups\(withUnreadGroup\(withRoomsGroup\(shown\.value, narrowRooms\.value, chatPins\.value\), chatAll\.value, normalizeSearchQuery\(query\.value\), lastOf, shownDim\.value\), dims\.groupOrder\), chatPins\.value, rosterOrder\(chatPins\.value, dims\.sortBy\)\)/)
  assert.match(read('lib/roster/tabs.mjs'), /g\?\.kind === 'pinned'/)
})

test('#3301 分組標頭整條淺灰底：三套外觀同一個底色，沒有任何規則再把標頭底色改回透明', () => {
  assert.match(read('themes/base/style.css'), /\n\.g-head\{background:#ebedf0;color:var\(--title-fg\)\}/)
  assert.match(read('themes/shared/skin-common.css'), /:root\[data-skin="modern"\] \.g-head,:root\[data-skin="line"\] \.g-head\{background:#ebedf0;/)
  const bad = []
  const walk = dir => fs.readdirSync(new URL(`../../ui/${dir}`, import.meta.url), { withFileTypes: true }).forEach(e => {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(rel); return }
    if (!e.name.endsWith('.css')) return
    for (const m of read(rel).matchAll(/([^{}]*\.g-head(?![\w-])[^{}]*)\{([^}]*)\}/g)) if (/(^|;)\s*background(-color)?\s*:\s*(none|transparent)/.test(m[2]) && !/\.g-head\s+\./.test(m[1])) bad.push(`${rel}: ${m[1].trim()}`)
  })
  walk('.')
  assert.deepEqual(bad, [])
})
