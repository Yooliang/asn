import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createNarrowChatTab, lastConversation, withRoomsGroup } from '../../ui/lib/roster/narrow-chat-tab.mjs'
import { groupHeading } from '../../ui/lib/roster/tabs.mjs'

const CHATS = ['a', 'b', 'room:g1']

function build({ column = 'list', active = '', tabs = [], tab = 'Q', chats = CHATS } = {}) {
  const s = { column, active, tabs: [...tabs], tab, known: [...chats], opened: [], backs: 0 }
  const ctl = createNarrowChatTab({
    column: () => s.column, active: () => s.active, tabs: () => s.tabs, tab: () => s.tab,
    isChat: id => s.known.includes(id),
    goTop: key => { s.tab = key },
    openChat: id => { s.opened.push(id); s.active = id; s.column = 'chat'; if (!s.tabs.includes(id)) s.tabs.push(id) },
    backToList: () => { s.backs++; const before = s.column; s.column = 'list'; ctl.columnChanged('list', before) },
  })
  return { s, ctl }
}

test('點「對話」分頁：直接開最後在聊的那一則，不停在清單', () => {
  const { s, ctl } = build({ active: 'b', tabs: ['a', 'b'] })
  ctl.open()
  assert.deepEqual(s.opened, ['b'])
  assert.equal(s.column, 'chat')
  assert.equal(s.tab, 'chats')
})

test('右邊停在設定頁時點「對話」：開剛才聊的那一則，不是分頁列最後一個', () => {
  const { s, ctl } = build({ column: 'chat', active: '@setting', tabs: ['a', 'b', '@setting'] })
  ctl.remember('a')
  ctl.remember('@setting')
  ctl.open()
  assert.deepEqual(s.opened, ['a'])
})

test('記得的那一則已經不在：退到開著的分頁裡最後一則', () => {
  const { s, ctl } = build({ active: '@setting', tabs: ['a', 'room:g1', '@setting'] })
  ctl.remember('b')
  s.known = ['a', 'room:g1']
  ctl.open()
  assert.deepEqual(s.opened, ['room:g1'])
})

test('已經在看那一則：再點「對話」什麼都不重開', () => {
  const { s, ctl } = build({ column: 'chat', active: 'a', tabs: ['a'] })
  ctl.open()
  assert.deepEqual(s.opened, [])
  assert.equal(s.backs, 0)
  assert.equal(s.tab, 'chats')
})

test('一次都沒聊過：停在「對話」分頁看提示，不開任何一則', () => {
  const { s, ctl } = build()
  ctl.open()
  assert.deepEqual(s.opened, [])
  assert.equal(s.tab, 'chats')
  const panel = build({ column: 'chat', active: '@setting', tabs: ['@setting'] })
  panel.ctl.open()
  assert.equal(panel.s.backs, 1, '右邊停在設定頁、沒有對話可開：要退回名單欄才看得到提示')
  assert.equal(panel.s.tab, 'chats', '提示在「對話」分頁，不可以被換到夥伴')
})

test('從「對話」開的那一則返回：停在「夥伴」；從別的分頁開的照舊回原分頁', () => {
  const { s, ctl } = build({ active: 'a', tabs: ['a'] })
  ctl.open()
  s.column = 'list'
  ctl.columnChanged('list', 'chat')
  assert.equal(s.tab, 'partners')
  for (const tab of ['Q', 'settings', 'notice']) {
    const w = build({ active: 'a', tabs: ['a'], tab })
    w.ctl.columnChanged('list', 'chat')
    assert.equal(w.s.tab, tab)
  }
})

test('寬版停在「對話」拉窄成一欄名單、有聊過的：換到「夥伴」，不可以顯示「從夥伴分頁點一位開始對話」；沒聊過或在別的分頁不換', () => {
  const seen = build({ tabs: [], tab: 'chats' })
  seen.ctl.remember('a')
  seen.ctl.columnChanged('list', '')
  assert.equal(seen.s.tab, 'partners')
  const never = build({ tab: 'chats' })
  never.ctl.columnChanged('list', '')
  assert.equal(never.s.tab, 'chats')
  const other = build({ active: 'a', tabs: ['a'], tab: 'settings' })
  other.ctl.columnChanged('list', '')
  assert.equal(other.s.tab, 'settings')
})

test('右邊顯示的是對話時分頁亮「對話」；設定頁、名單欄不亮', () => {
  assert.equal(build({ column: 'chat', active: 'a' }).ctl.showing(), true)
  assert.equal(build({ column: 'chat', active: '@setting' }).ctl.showing(), false)
  assert.equal(build({ column: 'list', active: 'a' }).ctl.showing(), false)
  assert.equal(build({ column: '', active: 'a' }).ctl.showing(), false)
})

test('lastConversation：沒有任何對話回空字串', () => {
  assert.equal(lastConversation({ active: '', last: '', tabs: ['@setting'], isChat: () => false }), '')
})

test('窄版夥伴名單補上群組那一組，和手機一樣排在設備分組前面；沒有群組整組不顯示', () => {
  const devices = [{ key: 'Q', kind: 'device', label: '這台', items: [] }]
  const room = { id: 'g1', chatId: 'room:g1', name: '開發群', count: 3, unread: 2, last: '小明：好', at: 5 }
  const [rooms, rest] = withRoomsGroup(devices, [room])
  assert.equal(groupHeading(rooms), '群組對話（1）')
  assert.equal(rest, devices[0])
  assert.equal(rooms.items[0].id, 'room:g1')
  assert.equal(rooms.items[0].roomRow, room)
  assert.equal(rooms.items[0].unread, 2)
  assert.equal(rooms.items[0].psm, '小明：好')
  assert.equal(withRoomsGroup(devices, []), devices)
})

test('名單頁接上了：點「對話」走窄版那一條、窄版不列對話清單、群組只在窄版補', () => {
  const read = rel => fs.readFileSync(new URL(`../../ui/pages/list/${rel}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const voice = read('use-devices-voice.mjs')
  assert.match(voice, /if \(key === 'chats'\) \{ chatTab\.open\(\); return \}/)
  assert.match(voice, /watch\(\(\) => ui\.active, chatTab\.remember, \{ immediate: true \}\)/)
  assert.match(voice, /watch\(paneOnly, chatTab\.columnChanged\)/)
  assert.match(voice, /chatTab\.showing\(\) \? 'chats'/)
  assert.match(read('use-tabs-prefs.mjs'), /isNarrow\(\{ mode: ui\.mode, width: win\.width \}\) \? hub\.rows/)
  const html = read('list.html')
  const hint = html.indexOf(`v-else-if="tab === 'chats' && paneOnly !== ''"`)
  assert.ok(hint > 0 && hint < html.indexOf('class="list chat-list"'), '窄版的提示要排在對話清單前面，清單才不會先出現')
  assert.match(html.slice(hint, hint + 200), /\{\{ EMPTY_CHAT_TEXT \}\}/)
  assert.match(html, /v-if="paneOnly !== '' && hub\.st\.err" @click="refreshRooms\(\)"/)
})
