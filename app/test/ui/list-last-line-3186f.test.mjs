import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PROJECT_DIM, placeGroups, shownGroupDim } from '../../ui/lib/roster/dims.mjs'
import { withPinnedGroup } from '../../ui/lib/roster/pinned-group.mjs'
import { EMPTY_PINS } from '../../ui/lib/chat/chat-pins.mjs'
import { chatListRows } from '../../ui/lib/roster/recent.mjs'
import { withPartnerLines, withUnreadGroup } from '../../ui/lib/roster/unread-group.mjs'
import { withTermGroup } from '../../ui/lib/roster/term-group.mjs'
import { withRoomsGroup } from '../../ui/lib/roster/narrow-chat-tab.mjs'
import { isNarrow } from '../../ui/lib/roster/merge.mjs'
import { lastWords, lastWordsAt } from '../../ui/lib/mobile/mobile.mjs'
import { partnerLine } from '../../ui/lib/partner/partner-line.mjs'
import { normalizeSearchQuery, rosterOrder } from '../../ui/lib/chat/search.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NOW = Date.parse('2026-12-18T02:00:00Z')
let codeN = 0
const friend = (nick, extra = {}) => ({ id: `H/p_${String(++codeN).padStart(20, '0')}`, node: 'H', nick, psm: `${nick}的資料夾`, status: 'online', unread: 0, ...extra })
const amy = friend('阿明')
const quiet = friend('小靜')
const fresh = friend('未讀者', { unread: 2 })
const said = text => [{ k: 'them', text, t: NOW - 1000 }]
const LOGS = { [amy.id]: said('報表整理好了'), [fresh.id]: said('有新的一則') }
const room = { chatId: 'room:g1', name: '產品小組', count: 3, unread: 0, last: '小工：明天十點開會。', at: NOW - 5000 }
const emptyRoom = { chatId: 'room:g2', name: '空群組', count: 2, unread: 0, last: '', at: NOW - 9000 }
const DEVICE_GROUP = { key: 'H', kind: 'device', label: '家用', items: [amy, quiet, fresh] }

const source = read('../../ui/pages/list/use-tabs-prefs.mjs')
const between = (from, to, source) => {
  const start = source.indexOf(from), end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, `名單頁找不到「${from}」到「${to}」這一段`)
  return source.slice(start, end)
}
const region = [between('const shownDim = computed(', 'export const projectRooms', read('../../ui/pages/list/ads-terms.mjs')).replaceAll('export ', ''), between('const narrowRooms = computed(', '\n', source), between('const lastOf = id =>', 'const onlyLabel = computed(', source)].join('\n')

const groupsAt = (width, { byDevice = false, pinned = [], picked = null } = {}) => {
  const rooms = [room, emptyRoom]
  const env = {
    computed: fn => ({ get value() { return fn() } }),
    PROJECT_DIM, isNarrow, placeGroups, shownGroupDim, skin: { value: 'aero' }, withPinnedGroup, rosterOrder, chatPins: { value: { ...EMPTY_PINS, pins: pinned.map(id => ({ id, at: 1 })) } }, withUnreadGroup, withRoomsGroup, withTermGroup, termRows: { value: [] }, info: { node: 'P' }, withPartnerLines, lastWords, normalizeSearchQuery,
    lineOf: f => partnerLine(f, lastWordsAt(LOGS[f.id] ?? []), NOW),
    plain: s => s, hub: { rows: () => rooms }, ui: { mode: 'merged' }, win: { width }, query: { value: '' }, dims: { groupOrder: [], sortBy: 'recent', tabDim: 'device', groupDim: picked ?? '', groupPicked: picked !== null },
    isDevice: { value: byDevice }, shown: { value: [DEVICE_GROUP] },
    core: { viewOf: id => LOGS[id] ?? [] },
    chatAll: { value: chatListRows({ friends: [amy, quiet, fresh], logOf: id => LOGS[id] ?? [], rooms, now: NOW }) },
  }
  return new Function(...Object.keys(env), `${region}\nreturn partnerGroups.value`)(...Object.values(env))
}
const rowIn = (groups, key, id) => groups.find(g => g.key === key)?.items.find(c => c.id === id)

test('#3186 f 窄版：不在未讀組的夥伴列在副標下面帶最後一句，沒講過話的不帶', () => {
  const groups = groupsAt(380)
  assert.equal(rowIn(groups, 'H', amy.id).line.text, '報表整理好了')
  assert.equal(rowIn(groups, 'H', amy.id).psm, '阿明的資料夾')
  assert.equal(rowIn(groups, 'H', quiet.id).line, undefined)
  assert.equal(amy.line, undefined)
})

test('#3186 f 窄版：群組列本來就拿最後一句當副標，不再多一行', () => {
  const groups = groupsAt(380)
  assert.equal(rowIn(groups, 'rooms', room.chatId).psm, '小工：明天十點開會。')
  assert.equal(rowIn(groups, 'rooms', room.chatId).line, undefined)
  assert.equal(rowIn(groups, 'rooms', emptyRoom.chatId).psm, '')
})

test('#3186 f 窄版：未讀組本來就只顯示最後一句，不再多一行', () => {
  const unread = rowIn(groupsAt(380, { picked: 'status' }), 'unread', fresh.id)
  assert.equal(unread.psm, '有新的一則')
  assert.equal(unread.line, undefined)
})

test('#5966 窄版沒選分組依狀態時沒有「未讀」組，那位夥伴留在原本的組、列上帶最後一句', () => {
  const groups = groupsAt(380)
  assert.equal(groups.some(g => g.key === 'unread'), false)
  assert.equal(rowIn(groups, 'H', fresh.id).line.text, '有新的一則')
})

test('#3186 f 寬版依設備分組照舊，不加最後一句', () => {
  const groups = groupsAt(1200, { byDevice: true })
  assert.equal(rowIn(groups, 'H', amy.id).line, undefined)
  assert.equal(groupsAt(1200).length, 0)
})

test('#3186 f 名單樣板把最後一句畫在副標下面', () => {
  assert.match(read('../../ui/pages/list/list.html'), /:psm="c\.psm \? emo\(c\.psm, \{ ai: c\.lastAi \}\) : ''" psm-html :line="c\.line \|\| null"/)
  assert.match(read('../../ui/parts/roster-row.mjs'), /<span class="b-psm" v-else-if="psm">\{\{ psm \}\}<\/span>\n\s*<span class="b-psm b-last" :class="\{ faded: line\.faded \}" v-if="line">/)
})

test('#3301 窄版：釘選組在最上面，組裡的夥伴照樣帶最後一句', () => {
  const groups = groupsAt(380, { pinned: [amy.id] })
  assert.equal(groups[0].key, 'pinned')
  assert.deepEqual(groups[0].items.map(c => c.id), [amy.id])
  assert.equal(rowIn(groups, 'pinned', amy.id).line.text, '報表整理好了')
  assert.equal(rowIn(groups, 'H', amy.id), undefined)
})
