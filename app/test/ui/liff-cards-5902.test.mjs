import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { liffRoute } from '../../ui/lib/liff/liff-route.mjs'
import { LIFF_PANE_PROPS, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { ROOM_CARDS_TEXT, cardWarn, roomCardRows, withCardNotes } from '../../ui/lib/rooms/room-cards.mjs'
import { mentionOptions, mentionTargets } from '../../ui/lib/chat/mention.mjs'
import { mentionedIn } from '../../ui/lib/chat/mention-match.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'

const BASE = 'https://relay.example/functions/v1/relay'
const ui = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
const session = () => ({ deviceId: () => 'D'.repeat(32), token: () => 'tok', signedIn: () => true, setToken() {}, clearToken() {} })

const ME = '~u:aaaa'
const HELPER = 'x:11111111-2222-4333-8444-555555555555'
const WRITER = 'x:66666666-2222-4333-8444-555555555555'
const MEMBERS = [
  { key: ME, member: ME, name: '阿明', member_kind: 'human', kind: 'owner', mine: true, display_label: '阿明' },
  { key: 'x:77777777-2222-4333-8444-555555555555', name: '阿華', member_kind: 'human', kind: 'human', mine: false, display_label: '阿華' },
  { key: HELPER, name: '小幫手', member_kind: 'ai', kind: 'ai', mine: false, owner_name: '阿華', display_label: '小幫手 · 阿華的 AI' },
  { key: WRITER, name: '寫手', member_kind: 'ai', kind: 'ai', mine: false, owner_name: '阿華', display_label: '寫手 · 阿華的 AI' },
]
const CARDS = [{ ai: HELPER, name: '小幫手', ask: 3, exec: 1 }, { ai: WRITER, name: '寫手', ask: 0, exec: 2 }]
const room = (extra = {}) => ({ id: 'r1', name: '案子', members: MEMBERS, mine: [{ member: ME, unread: 0 }], last_seq: 1, read_seq: 1, last_at: '2026-12-24T01:00:00Z', ...extra })
const MSGS = [{ seq: 1, from: ME, relation: 'mine', body: '大家好', at: '2026-12-24T01:00:00Z' }]

function world(readBody) {
  const fetchFn = async url => {
    const action = new URL(url).searchParams.get('action')
    const body = action === 'room_list' ? { rooms: [room()] } : readBody
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
  }
  const backend = createBackend({ base: BASE, session: session(), fetchFn, log: () => {} })
  const host = createLiffHost({ backend, login: { renew: async () => ({ ok: false, reason: 'unusable' }) }, base: BASE })
  return createLiffApp({ hostCall: host.invoke, nav: () => {}, log: () => {}, every: () => 1 })
}

test('#5902 可用額度：後台 my_cards 用成員鍵對上群組成員，名字跟 @ 名單同一份；詢問卡剩 0 標沒額度；自己的 AI 標不限；沒有 my_cards 就不出', () => {
  const own = { key: 'n9~我的AI', name: '我的AI', member_kind: 'ai', kind: 'window', mine: true, display_label: '我的AI（辦公室）' }
  const rows = roomCardRows(CARDS, [...MEMBERS, own])
  assert.deepEqual(rows.map(r => [r.label, r.ask, r.exec, r.out, r.unlimited, r.owner]), [
    ['小幫手 · 阿華的 AI', 3, 1, false, false, '阿華'],
    ['寫手 · 阿華的 AI', 0, 2, true, false, '阿華'],
    ['我的AI（辦公室）', null, null, false, true, ''],
  ])
  assert.deepEqual(roomCardRows([{ ai: 'x:gone', name: '路人AI', ask: 5, exec: 0 }], MEMBERS).map(r => [r.label, r.out]), [['路人AI', false]], '成員清單還沒有這位時用後台給的名字')
  assert.equal(roomCardRows(undefined, MEMBERS), null)
  assert.deepEqual(roomCardRows([], MEMBERS), [])
})

test('#5902 @ 名單：AI 旁列剩幾張、沒額度的變灰但照樣能點；真人不動', () => {
  const rows = roomCardRows(CARDS, MEMBERS)
  const opts = mentionOptions(withCardNotes(mentionTargets(MEMBERS), rows), '')
  assert.deepEqual(opts.map(o => [o.label, o.cards ?? '', o.off === true]), [
    ['阿華', '', false],
    ['小幫手 · 阿華的 AI', '詢問 3・執行 1', false],
    ['寫手 · 阿華的 AI', ROOM_CARDS_TEXT.out, true],
  ])
  assert.equal(withCardNotes(mentionTargets(MEMBERS), null).every(t => !('cards' in t)), true, '沒有張數時名單照舊')
  const tpl = ui('lib/chat/chatpane/template.mjs')
  assert.match(tpl, /:class="\{ on: i === mention\.idx, off: o\.off === true \}"/)
  assert.match(tpl, /<small class="mention-cards" v-if="o\.cards">\{\{ o\.cards \}\}<\/small>/)
  assert.doesNotMatch(tpl, /:disabled="o\.off/, '沒額度的照樣能點')
})

test('#5902 點名到沒額度的 AI：輸入框上方提示誰沒額度、請哪位主人補、照樣能聊天；點名別的 AI 或沒點名不提示', () => {
  const rows = roomCardRows(CARDS, MEMBERS)
  assert.equal(cardWarn('@寫手 · 阿華的 AI 幫我寫', rows), '寫手 · 阿華的 AI沒額度了，可以請主人阿華補；照樣能跟大家聊天')
  assert.equal(cardWarn('@小幫手 · 阿華的 AI 看一下', rows), '')
  assert.equal(cardWarn('寫手 · 阿華的 AI 你好', rows), '')
  assert.equal(cardWarn('', rows), '')
  assert.deepEqual(mentionedIn('@寫手2 你好 @寫手，', ['寫手', '寫手2', '']), ['寫手', '寫手2'])
  assert.deepEqual(mentionedIn('@寫手2 你好', ['寫手']), [], '名字是別人的開頭不算')
  assert.deepEqual(mentionedIn('a@寫手.b', ['寫手.b']), ['寫手.b'], '名字裡的符號照字面比')
})

test('#5902 群組樞紐讀群組時留下這個人的 my_cards；沒帶就是 null', async () => {
  let body = { messages: MSGS, my_cards: CARDS }
  const invoke = async cmd => (cmd === 'relay_rooms' ? { rooms: [room()] } : body)
  const hub = createRoomHub({ invoke, groupApi: { confirmList: async () => ({}) }, selfNode: '', windowName: '' })
  await hub.refresh()
  await hub.read('r1', { force: true })
  assert.deepEqual(hub.st.myCards.r1, CARDS)
  body = { messages: MSGS }
  await hub.read('r1', { force: true })
  assert.equal(hub.st.myCards.r1, null)
})

test('#5902 LINE 對話頁：讀到 my_cards 就有可用額度那一列，@ 名單帶張數；沒有 my_cards 就沒有那一列', async () => {
  const app = world({ messages: MSGS, my_cards: CARDS })
  await app.open(liffRoute('/c/r1'))
  const v = app.roomView()
  assert.deepEqual(v.cards.map(r => [r.label, r.ask, r.exec, r.out]), [['小幫手 · 阿華的 AI', 3, 1, false], ['寫手 · 阿華的 AI', 0, 2, true]])
  assert.deepEqual(v.friend.mentionable.filter(t => t.kind === 'ai').map(t => [t.label, t.cards, t.off === true]), [['小幫手 · 阿華的 AI', '詢問 3・執行 1', false], ['寫手 · 阿華的 AI', '沒額度', true]])
  const old = world({ messages: MSGS })
  await old.open(liffRoute('/c/r1'))
  assert.equal(old.roomView().cards, null)
  assert.equal(old.roomView().friend.mentionable.some(t => 'cards' in t), false)
})

test('#5902 LINE 對話頁：輸入框提示字改成「打 @ 點名 AI 才會回」，其他對話照舊', () => {
  assert.equal(LIFF_PANE_PROPS.placeholder, '輸入訊息，打 @ 點名 AI 才會回')
  assert.equal(ROOM_CARDS_TEXT.hint, LIFF_PANE_PROPS.placeholder)
  assert.match(ui('lib/chat/chatpane/pane-compose.mjs'), /: props\.placeholder \|\| composePlaceholder\(props\.winMode\)\)\)/)
  assert.match(ui('lib/chat/chatpane/props.mjs'), /placeholder: \{ type: String, default: '' \}/)
})

async function ssr() {
  const Vue = globalThis.Vue ?? (globalThis.Vue = await import('vue'))
  const { renderToString } = await import('vue/server-renderer')
  return { Vue, renderToString }
}

test('#5902 LINE 對話頁畫出來：輸入框上方右側一顆「可用額度」，提示字換掉；全部沒額度照樣能打字', async () => {
  const { Vue, renderToString } = await ssr()
  const { LiffApp } = await import('../../ui/lib/liff/liff-app.mjs')
  const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
  const app = world({ messages: MSGS, my_cards: [{ ai: HELPER, name: '小幫手', ask: 0, exec: 0 }, { ai: WRITER, name: '寫手', ask: 0, exec: 0 }] })
  await app.open(liffRoute('/c/r1'))
  const vm = Vue.createSSRApp(LiffApp, { app })
  vm.component('chat-pane', ChatPane)
  const html = await renderToString(vm)
  assert.match(html.replace(/<!--[^>]*-->/g, ''), /<div class="room-cards"><button type="button" class="[^"]*room-cards-btn[^"]*" aria-expanded="false">可用額度<\/button><\/div><div class="compose-row">/)
  assert.ok(html.indexOf('class="room-cards"') < html.indexOf('class="compose-main'), '放在整條輸入列外面的上方，不跟輸入框擠同一列')
  assert.match(html, /<textarea[^>]*placeholder="輸入訊息，打 @ 點名 AI 才會回"/)
  assert.doesNotMatch(html.match(/<textarea[^>]*>/)[0], /disabled/, '沒額度照樣能聊天')
  assert.doesNotMatch(html, /type="checkbox"/)
  const tpl = ui('lib/liff/liff-app.mjs')
  assert.match(tpl, /<template #compose-top="top"><asn-room-cards v-if="room\.cards" :rows="room\.cards" :warn="warnOf\(top\.draft\)"><\/asn-room-cards><\/template>/)
  assert.match(ui('lib/chat/chatpane/template.mjs'), /<live-part v-if="!isNotice"><slot name="compose-top" :draft="draft"><\/slot><\/live-part>\n\s*<div class="compose-row"/)
})

test('#5902 按下「可用額度」：列出每個 AI 的名字、詢問卡剩幾張、執行卡剩幾張，用完的標「沒額度」；自己的 AI 寫不限；有提示時同一列左邊放提示', async () => {
  const { Vue, renderToString } = await ssr()
  const { AsnRoomCards } = await import('../../ui/lib/rooms/room-cards.mjs')
  const Opened = { ...AsnRoomCards, setup(p, ctx) { const r = AsnRoomCards.setup(p, ctx); r.open.value = true; return r } }
  const own = { key: 'n9~我的AI', name: '我的AI', member_kind: 'ai', mine: true, display_label: '我的AI（辦公室）' }
  const rows = roomCardRows(CARDS, [...MEMBERS, own])
  const warn = cardWarn('@寫手 · 阿華的 AI', rows)
  const html = await renderToString(Vue.createSSRApp(Opened, { rows, warn }))
  const text = html.replace(/<!--[^>]*-->/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')
  assert.equal(text, '|寫手 · 阿華的 AI沒額度了，可以請主人阿華補；照樣能跟大家聊天|可用額度|小幫手 · 阿華的 AI|詢問卡 剩 3|執行卡 剩 1|寫手 · 阿華的 AI|詢問卡 剩 0|執行卡 剩 2|沒額度|我的AI（辦公室）|不限|')
  assert.match(html, /aria-expanded="true"/)
  assert.match(html, /<li class="off room-cards-row">/)
  const none = await renderToString(Vue.createSSRApp(Opened, { rows: [] }))
  assert.match(none, /這個群組裡還沒有要用卡片的 AI/)
})

test('#5902 「可用額度」真的按下去才開清單；開著時按 Esc、點元件外面（訊息區）都會關，點清單裡面不關', async () => {
  const { mountComponent, assertNoEl } = await import('../helpers/render.mjs')
  const { AsnRoomCards } = await import('../../ui/lib/rooms/room-cards.mjs')
  const rows = roomCardRows(CARDS, MEMBERS)
  const m = mountComponent(AsnRoomCards, { rows })
  try {
    const btn = () => m.find('.room-cards-btn')
    const outside = m.document.createElement('div')
    outside.className = 'msgs'
    m.document.body.appendChild(outside)
    assertNoEl(m, '.room-cards-list', '還沒按')
    await m.trigger(btn(), 'click')
    assert.ok(m.find('.room-cards-list'), '按下去要開清單')
    assert.equal(btn().getAttribute('aria-expanded'), 'true')
    await m.trigger(m.find('.room-cards-row'), 'pointerdown')
    assert.ok(m.find('.room-cards-list'), '點清單裡面不關')
    await m.trigger(m.document.body, 'keydown', { key: 'Enter' })
    assert.ok(m.find('.room-cards-list'), '別的鍵不關')
    await m.trigger(m.document.body, 'keydown', { key: 'Escape' })
    assertNoEl(m, '.room-cards-list', 'Esc 要關')
    await m.trigger(btn(), 'click')
    assert.ok(m.find('.room-cards-list'), '再按一次又開')
    await m.trigger(outside, 'pointerdown')
    assertNoEl(m, '.room-cards-list', '點訊息區要關')
    await m.trigger(btn(), 'click')
    await m.trigger(btn(), 'click')
    assertNoEl(m, '.room-cards-list', '再按一次「可用額度」照樣收起')
    await m.trigger(outside, 'pointerdown')
    await m.trigger(btn(), 'click')
    assert.ok(m.find('.room-cards-list'), '關著時點外面不影響下一次開')
  } finally { m.unmount() }
})
