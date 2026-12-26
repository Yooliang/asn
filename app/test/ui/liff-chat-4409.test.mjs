import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { liffRoute } from '../../ui/lib/liff/liff-route.mjs'
import { LIFF_PANE_PROPS, LIFF_ROOM_POLL_MS, LIFF_ROOM_TICK_MS, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { createBackend, signedOutError } from '../../ui/lib/web/web-backend.mjs'
import { WEB_UNSUPPORTED_CODE } from '../../ui/lib/web/web-errors.mjs'
import { ROOM_POLL_MS, roomLog } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { autoAvatarDataUrl } from '../../ui/lib/avatar/avatar.mjs'

const BASE = 'https://relay.example/functions/v1/relay'
const REQ = '11111111-2222-4333-8444-555555555555'
const ATT = '99999999-8888-4777-8666-555555555555'
const ui = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
const session = () => ({ deviceId: () => 'D'.repeat(32), token: () => 'tok', signedIn: () => true, setToken() {}, clearToken() {} })
const tick = () => new Promise(r => setTimeout(r, 0))

const ME = '~u:aaaa'
const room = (extra = {}) => ({ id: 'r1', name: '案子', members: [{ member: ME }, { member: 'n1~阿華', display_label: '小幫手 · 阿華的 AI' }], mine: [{ member: ME, unread: 1 }], last_seq: 2, read_seq: 1, last_at: '2026-12-24T01:00:00Z', ...extra })
const MSGS = [
  { seq: 1, from: ME, relation: 'mine', body: '請幫我看一下', at: '2026-12-24T00:59:00Z' },
  { seq: 2, from: 'n1~阿華', from_name: '小幫手', from_display_label: '小幫手 · 阿華的 AI', from_kind: 'ai', body: '好，我看看', at: '2026-12-24T01:00:00Z' },
]

function relay(routes) {
  const seen = []
  const fetchFn = async (url, init) => {
    const u = new URL(url)
    const action = u.searchParams.get('action')
    const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) : null
    seen.push({ action, body, query: Object.fromEntries(u.searchParams) })
    const r = typeof routes[action] === 'function' ? await routes[action](body, u) : routes[action]
    if (!r) throw new Error(`沒有準備 ${action}`)
    const status = r.status ?? 200
    return { ok: status < 300, status, json: async () => r.body, text: async () => JSON.stringify(r.body) }
  }
  const backend = createBackend({ base: BASE, session: session(), fetchFn, log: () => {} })
  return { seen, backend, fetchFn }
}

function world(routes, { shown = () => true } = {}) {
  const r = relay(routes)
  const host = createLiffHost({ backend: r.backend, login: { renew: async () => ({ ok: false, reason: 'unusable' }) }, base: BASE })
  const timers = []
  let clock = 1_000_000
  const app = createLiffApp({ hostCall: host.invoke, nav: () => {}, log: () => {}, every: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, screen: { visible: () => shown() }, now: () => clock })
  return { ...r, app, timers, advance: ms => { clock += ms } }
}

const actions = w => w.seen.map(s => s.action)

test('#4409 對話頁：群組網址打開那個群組的對話，讀最近的訊息並標已讀；發話者照後台的標示（AI 是「夥伴名 · 某某的 AI」）', async () => {
  const w = world({ room_list: { body: { rooms: [room()] } }, room_read: { body: { messages: MSGS } } })
  assert.equal(await w.app.open(liffRoute('/c/r1')), 'room')
  assert.deepEqual(actions(w), ['room_list', 'room_read'])
  assert.equal(w.seen[1].query.room, 'r1')
  assert.equal(w.seen[1].query.mark, '1')
  const v = w.app.roomView()
  assert.equal(v.friend.nick, '案子')
  assert.equal(v.friend.room, true)
  assert.deepEqual(v.log.map(m => [m.k, m.who, m.text]), [['me', '', '請幫我看一下'], ['them', '小幫手 · 阿華的 AI', '好，我看看']])
  assert.equal(v.card, null)
  assert.equal(v.bar, null)
})

test('#4409 對話頁：看不見頁面時讀進來的不標已讀', async () => {
  const w = world({ room_list: { body: { rooms: [room()] } }, room_read: { body: { messages: MSGS } } }, { shown: () => false })
  await w.app.open(liffRoute('/c/r1'))
  assert.equal(w.seen[1].query.mark, undefined)
})

test('#4409 對話頁：發言用本人身分打 room_post，送完重讀；失敗時對話底部那一條講白話、對話尾端留一行，不靜默', async () => {
  let posts = 0
  const w = world({
    room_list: { body: { rooms: [room()] } },
    room_read: { body: { messages: MSGS } },
    room_post: () => (++posts === 1 ? { body: { seq: 3 } } : { status: 429, body: { error: 'rate_limited' } }),
  })
  await w.app.open(liffRoute('/c/r1'))
  assert.equal(await w.app.send('收到', { replySeq: 2 }), true)
  const post = w.seen.find(s => s.action === 'room_post')
  const { client_id, ...sent } = post.body
  assert.deepEqual(sent, { room: 'r1', body: '收到', reply_to: 2 })
  assert.match(client_id, /^[0-9a-f-]{36}$/)
  assert.equal(w.app.roomView().bar, null)
  assert.equal(await w.app.send('再一次'), false)
  const v = w.app.roomView()
  assert.equal(v.bar.phase, 'failed')
  assert.match(v.bar.text, /^訊息沒有送到：發言太頻繁了（每小時有上限），晚點再試。$/)
  assert.match(v.log.at(-1).text ?? v.log.at(-1).body ?? '', /訊息沒有送到：發言太頻繁了/)
  assert.ok(v.bar.seq > 0)
  w.app.state.bar = null
  await w.app.send('第三次')
  assert.ok(w.app.roomView().bar.seq > v.bar.seq, '同一句再失敗一次也要再顯示')
})

test('#4409 對話頁：傳照片走附件上傳再用本人身分發言；失敗講白話；沒有群組的附件（寄信）一律不支援', async () => {
  const puts = []
  const w = world({
    room_list: { body: { rooms: [room()] } },
    room_read: { body: { messages: MSGS } },
    attach_init: { body: { id: ATT, upload_url: 'https://relay.example/storage/v1/upload/x' } },
    attach_commit: { body: { ok: true } },
    room_post: { body: { seq: 3 } },
  })
  const orig = w.fetchFn
  globalThis.fetch = async (url, init) => { if (init?.method === 'PUT') { puts.push(url); return { ok: true, status: 200 } } return orig(url, init) }
  try {
    await w.app.open(liffRoute('/c/r1'))
    const webp = Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2]).toString('base64')
    const done = []
    assert.equal(await w.app.attach({ kind: 'image', name: 'a.webp', data: webp, width: 10, height: 10 }, '看這張', r => done.push(r)), true)
    assert.deepEqual(done, [{ ok: true, error: '' }])
    assert.deepEqual(actions(w).slice(2, 5), ['attach_init', 'attach_commit', 'room_post'])
    assert.deepEqual(puts, ['https://relay.example/storage/v1/upload/x'])
    const post = w.seen.find(s => s.action === 'room_post')
    const { client_id, ...sent } = post.body
    assert.deepEqual(sent, { room: 'r1', body: post.body.body, attachment_ids: [ATT] })
    assert.match(client_id, /^[0-9a-f-]{36}$/)
    assert.equal(await w.app.attach({ kind: 'image', name: 'a.webp', data: '' }, '', r => done.push(r)), false)
    assert.equal(done[1].ok, false)
    assert.match(w.app.roomView().bar.text, /^沒有傳出去：/)
  } finally { delete globalThis.fetch }
  const host = createLiffHost({ backend: { call: async () => { throw new Error('不該打到後台') } }, login: { renew: async () => ({ ok: false }) }, base: BASE })
  await assert.rejects(host.invoke('relay_send_attachment', { payload: { kind: 'image', name: 'a.webp', data: 'AAAA', to: 'n1' } }), e => e.message.includes(WEB_UNSUPPORTED_CODE))
})

test('#4409 對話頁：附件上傳途中憑證過期，先重新換證再試一次', async () => {
  const calls = []
  let n = 0
  const backend = { call: async action => { calls.push(action); if (action === 'attach_url' && n++ === 0) throw signedOutError(); return { url: 'https://relay.example/storage/v1/x', mime: 'image/webp', name: 'a.webp' } } }
  let renews = 0
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
  const host = createLiffHost({ backend, login: { renew: async () => { renews++; return { ok: true } } }, base: BASE, fetchFn: async () => ({ ok: true, status: 200, arrayBuffer: async () => webp.buffer }) })
  const r = await host.invoke('relay_attachment_fetch', { id: ATT })
  assert.match(r.data_url, /^data:image\/webp;base64,/)
  assert.deepEqual([calls, renews], [['attach_url', 'attach_url'], 1])
})

test('#4409 對話頁：AI 要執行時跳出執行卡送出畫面；送出打 group_card_submit，略過不打後台', async () => {
  const req = { id: REQ, summary: '整理報表', ai_name: '小幫手', exec: 2, expires_at: '2099-01-01T00:00:00Z' }
  let reads = 0
  const w = world({
    room_list: { body: { rooms: [room()] } },
    room_read: () => ({ body: { messages: MSGS, my_card_requests: reads++ === 0 ? [req] : [] } }),
    group_card_submit: { body: { ok: true } },
  })
  await w.app.open(liffRoute('/c/r1'))
  const card = w.app.roomView().card
  assert.equal(card.request.id, REQ)
  assert.equal(card.busy, false)
  assert.equal(await w.app.cardSubmit(REQ, true), true)
  const sent = w.seen.find(s => s.action === 'group_card_submit')
  assert.deepEqual(sent.body, { room: 'r1', id: REQ, submit: true })
  assert.equal(w.app.roomView().card, null)

  const s = world({ room_list: { body: { rooms: [room()] } }, room_read: { body: { messages: MSGS, my_card_requests: [req] } } })
  await s.app.open(liffRoute('/c/r1'))
  s.app.cardSkip(REQ)
  assert.equal(s.app.roomView().card, null)
  await s.app.open({ kind: 'list' })
  await s.app.open(liffRoute('/c/r1'))
  assert.equal(s.app.roomView().card.request.id, REQ, '關掉後再進來會再問一次')
  assert.ok(!actions(s).includes('group_card_submit'))
})

test('#4409 對話頁：停在對話頁時照定時查詢的出口每隔一段時間看有沒有新訊息；看不見頁面不打後台；被移出就換無法使用頁', async () => {
  assert.equal(LIFF_ROOM_POLL_MS, ROOM_POLL_MS)
  let rooms = [room()]
  let shown = true
  const w = world({ room_list: () => ({ body: { rooms } }), room_read: { body: { messages: MSGS } } }, { shown: () => shown })
  await w.app.open(liffRoute('/c/r1'))
  assert.deepEqual(w.timers.map(t => t.ms), [LIFF_ROOM_TICK_MS])
  await w.app.open(liffRoute('/c/r1'))
  assert.equal(w.timers.length, 1, '同一個計時器，不重複開')
  const before = w.seen.length
  await w.timers[0].fn()
  assert.equal(w.seen.length, before, '剛讀過，時間還沒到不打')
  w.advance(ROOM_POLL_MS)
  shown = false
  assert.equal(await w.app.poll.tick(), false)
  assert.equal(w.seen.length, before, '看不見不打')
  shown = true
  rooms = [room({ last_seq: 3 })]
  assert.equal(await w.app.poll.tick(), true)
  assert.deepEqual(actions(w).slice(before), ['room_list', 'room_read'])
  w.advance(ROOM_POLL_MS)
  rooms = []
  await w.app.poll.tick()
  assert.deepEqual([w.app.state.page, w.app.state.text], ['unusable', LIFF_TEXT.unusable])
  const n = w.seen.length
  w.advance(ROOM_POLL_MS)
  await w.app.poll.tick()
  assert.equal(w.seen.length, n, '無法使用頁不再打後台')
  const list = world({ room_list: { body: { rooms: [room()] } } })
  await list.app.open(liffRoute('/'))
  const k = list.seen.length
  list.advance(ROOM_POLL_MS)
  await list.app.poll.tick()
  assert.equal(list.seen.length, k, '在清單頁不輪詢')
})

test('#4409 對話頁：清單讀不到時群組網址停在清單給重試，不當成被移出', async () => {
  const w = world({ room_list: { status: 500, body: {} } })
  assert.equal(await w.app.open(liffRoute('/c/r1')), 'list')
  assert.equal(w.app.state.list, 'unreadable')
})

test('#4409 LIFF 主機：執行卡送出照網頁的群組動作打到後台', async () => {
  const seen = []
  const host = createLiffHost({ backend: { call: async (action, options) => { seen.push([action, options.body]); return { ok: true } } }, login: { renew: async () => ({ ok: false }) } })
  await host.invoke('relay_group', { action: 'group_card_submit', body: { room: 'r1', id: REQ, submit: false } })
  assert.deepEqual(seen, [['group_card_submit', { room: 'r1', id: REQ, submit: false }]])
  await assert.rejects(host.invoke('relay_group', { action: 'group_confirm_decide', body: {} }), e => e.message.includes(WEB_UNSUPPORTED_CODE))
})

test('#4409 對話頁畫面：用共用的對話窗格（手機窄版、Enter 不送出、不畫額度列），標題列放群組名，沒有返回鍵', async () => {
  assert.equal(LIFF_PANE_PROPS.phone, true)
  assert.equal(LIFF_PANE_PROPS.noBar, true)
  assert.equal(LIFF_PANE_PROPS.enterSends, false)
  assert.equal(LIFF_PANE_PROPS.usageBar, false)
  const tpl = ui('lib/liff/liff-app.mjs')
  assert.match(tpl, /<chat-pane :friend="room\.friend" :log="room\.log" v-bind="LIFF_PANE_PROPS"/)
  assert.match(tpl, /:room-card="room\.card"/)
  assert.match(tpl, /@group-card-submit=/)
  assert.match(tpl, /:op-note="room\.bar"/)
  assert.doesNotMatch(tpl, /show-back|@back=/)
  assert.match(ui('pages/liff/liff.js'), /parts: LIFF_PARTS/)
  const html = ui('pages/liff/liff.html')
  for (const css of ['parts/style-shell.css', 'parts/style-chat-media.css', 'themes/base/mobile.css']) assert.ok(html.includes(`href="../../${css}"`), css)
  assert.match(html, /<link id="narrow-phone-css" rel="stylesheet" href="\.\.\/\.\.\/themes\/base\/mobile\.css" media="not all">/)
  assert.match(ui('parts/liff.css'), /\.liff-room\{height:100vh;height:100dvh;min-height:0\}/)
})

test('#4409 載入：對話窗格這類只在瀏覽器用的元件由入口頁交給 mountLiff 註冊', async () => {
  const registered = []
  const Vue = { reactive: x => x, createApp: () => ({ component: (tag, c) => registered.push([tag, c.name]), mount: () => {} }) }
  const page = { location: { pathname: '/' }, history: { pushState() {}, replaceState() {} }, addEventListener() {} }
  const m = mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall: async () => ({ rooms: [] }), page, parts: { 'chat-pane': { name: 'ChatPane' } }, log: () => {} })
  assert.equal(await m.done, true)
  assert.deepEqual(registered, [['chat-pane', 'ChatPane']])
})

test('#4409 回到前景：頁面重新看得見時馬上看一次有沒有新訊息（照定時查詢的出口，30 秒內不重打）；手機窄版樣式一開始就啟用', async () => {
  const subs = { vis: [], focus: [] }
  let visible = true
  const calls = []
  const Vue = { reactive: x => x, createApp: () => ({ component() {}, mount() {} }) }
  const page = { location: { pathname: '/c/r1' }, history: { pushState() {}, replaceState() {} }, addEventListener() {} }
  const hostCall = async (cmd, args) => { calls.push([cmd, args?.mark]); return cmd === 'relay_rooms' ? { rooms: [room()] } : { messages: MSGS } }
  const screen = { visible: () => visible, onVisibility: fn => subs.vis.push(fn), onFocus: fn => subs.focus.push(fn) }
  const m = mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall, page, screen, log: () => {} })
  await m.done
  assert.equal(m.app.state.page, 'room')
  assert.deepEqual(calls, [['relay_rooms', undefined], ['relay_room_read', true]])
  assert.equal(subs.vis.length, 1)
  assert.equal(subs.focus.length, 1)
  visible = false
  subs.vis[0]()
  await tick()
  assert.equal(calls.length, 2, '藏起來不打')
  visible = true
  await m.app.poll.wake(true)
  assert.equal(calls[2][0], 'relay_rooms', '回到前景補看一次')
  const js = ui('pages/liff/liff.js')
  assert.match(js, /^setNarrowPhoneCss\(true\)$/m)
  assert.match(js, /screen: pageScreen/)
})

test('#4409 對話頁畫出來：標題列是群組名，下面是共用對話窗格與兩則訊息', async () => {
  const Vue = globalThis.Vue ?? (globalThis.Vue = await import('vue'))
  const { renderToString } = await import('vue/server-renderer')
  const { LiffApp } = await import('../../ui/lib/liff/liff-app.mjs')
  const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
  const w = world({ room_list: { body: { rooms: [room({ name: '案子<b>' })] } }, room_read: { body: { messages: MSGS } } })
  await w.app.open(liffRoute('/c/r1'))
  const vm = Vue.createSSRApp(LiffApp, { app: w.app })
  vm.component('chat-pane', ChatPane)
  const html = await renderToString(vm)
  assert.match(html, /<main class="liff liff-room">(<!--\[-->)?<header class="liff-bar"><h1 class="liff-title">案子&lt;b&gt;<\/h1><\/header><div class="chat-stack m-chat is-room liff-chat"><div class="pane chatpane/)
  assert.match(html, /請幫我看一下[\s\S]*小幫手 · 阿華的 AI[\s\S]*好，我看看/)
  assert.doesNotMatch(html, /type="checkbox"/)
})

test('#4409 對話頁：打開時讀不到訊息，在原位說讀不到（後台出錯、斷線各講各的白話）並給重試；重試讀到就換回對話', async () => {
  let fail = 'http'
  const read = () => {
    if (fail === 'http') return { status: 500, body: {} }
    if (fail === 'net') throw new TypeError('Failed to fetch')
    return { body: { messages: MSGS } }
  }
  const w = world({ room_list: { body: { rooms: [room()] } }, room_read: read })
  assert.equal(await w.app.open(liffRoute('/c/r1')), 'room')
  let v = w.app.roomView()
  assert.deepEqual([v.chat, v.note, v.log.length], ['unreadable', '群組暫時無法使用，晚點再試。', 0])
  fail = 'net'
  await w.app.retryRoom()
  v = w.app.roomView()
  assert.deepEqual([v.chat, v.note], ['unreadable', '連不上 ASN，請檢查網路。'])
  fail = ''
  await w.app.retryRoom()
  v = w.app.roomView()
  assert.deepEqual([v.chat, v.log.length, v.bar], ['ready', 2, null])

  const p = world({ room_list: { body: { rooms: [room()] } }, room_read: () => (fail === 'http' ? { status: 500, body: {} } : { body: { messages: MSGS } }) })
  fail = 'http'
  await p.app.open(liffRoute('/c/r1'))
  assert.equal(p.app.roomView().chat, 'unreadable')
  fail = ''
  p.advance(ROOM_POLL_MS)
  await p.app.poll.tick()
  assert.deepEqual([p.app.roomView().chat, p.app.roomView().log.length], ['ready', 2], '停在頁上，下一輪讀到就自己換回對話')
})

test('#4409 對話頁畫出來：讀不到時原位是讀不到的說明加重試鈕，不是空白的對話', async () => {
  const Vue = globalThis.Vue ?? (globalThis.Vue = await import('vue'))
  const { renderToString } = await import('vue/server-renderer')
  const { LiffApp } = await import('../../ui/lib/liff/liff-app.mjs')
  const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
  const w = world({ room_list: { body: { rooms: [room()] } }, room_read: { status: 500, body: {} } })
  await w.app.open(liffRoute('/c/r1'))
  const vm = Vue.createSSRApp(LiffApp, { app: w.app })
  vm.component('chat-pane', ChatPane)
  const html = await renderToString(vm)
  assert.match(html, /<h1 class="liff-title">案子<\/h1>/)
  assert.match(html, /群組暫時無法使用，晚點再試。/)
  assert.match(html, /重試/)
  assert.doesNotMatch(html, /chatpane/)
})

test('#4409 對話頁：停在對話頁時輪詢讀清單或讀訊息失敗，對話底部那一條講一聲，舊訊息留著；恢復後清掉', async () => {
  let list = 'ok'
  let read = 'ok'
  let rooms = [room()]
  const w = world({
    room_list: () => (list === 'ok' ? { body: { rooms } } : { status: 500, body: {} }),
    room_read: () => (read === 'ok' ? { body: { messages: MSGS } } : { status: 500, body: {} }),
  })
  await w.app.open(liffRoute('/c/r1'))
  assert.equal(w.app.roomView().bar, null)
  list = 'bad'
  w.advance(ROOM_POLL_MS)
  await w.app.poll.tick()
  let v = w.app.roomView()
  assert.deepEqual([v.chat, v.log.length, v.bar?.phase, v.bar?.text], ['ready', 2, 'failed', '群組暫時讀不到。'])
  const seq = v.bar.seq
  w.advance(ROOM_POLL_MS)
  await w.app.poll.tick()
  assert.equal(w.app.roomView().bar.seq, seq, '同一句還在，不重講')
  list = 'ok'
  read = 'bad'
  rooms = [room({ last_seq: 3 })]
  w.advance(ROOM_POLL_MS)
  await w.app.poll.tick()
  v = w.app.roomView()
  assert.deepEqual([v.log.length, v.bar?.text], [2, '群組暫時無法使用，晚點再試。'])
  read = 'ok'
  w.advance(ROOM_POLL_MS)
  await w.app.poll.tick()
  assert.equal(w.app.roomView().bar, null)
})

test('#4409 對話頁：讀訊息失敗後，就算沒有新訊息，下一輪也重讀一次，讀到就清掉底部那一條', async () => {
  let read = 'ok'
  const w = world({
    room_list: { body: { rooms: [room({ mine: [{ member: ME, unread: 0 }] })] } },
    room_read: () => (read === 'ok' ? { body: { messages: MSGS } } : { status: 500, body: {} }),
  })
  await w.app.open(liffRoute('/c/r1'))
  read = 'bad'
  await w.app.retryRoom()
  assert.equal(w.app.roomView().bar?.text, '群組暫時無法使用，晚點再試。')
  read = 'ok'
  const n = w.seen.length
  w.advance(ROOM_POLL_MS)
  await w.app.poll.tick()
  assert.deepEqual(actions(w).slice(n), ['room_list', 'room_read'])
  assert.equal(w.app.roomView().bar, null)
})

test('#7548 自己說的話旁邊有大頭貼，跟別人看到我的是同一張', async () => {
  const w = world({ room_list: { body: { rooms: [room()] } }, room_read: { body: { messages: MSGS } } })
  await w.app.open(liffRoute('/c/r1'))
  const seenByOthers = roomLog([{ ...MSGS[0], relation: 'member' }], [], [])[0].av
  const { meAv } = w.app.roomView()
  assert.match(meAv, /^data:image\/svg\+xml/)
  assert.equal(meAv, autoAvatarDataUrl(seenByOthers))
  assert.match(ui('lib/liff/liff-app.mjs'), /:me-av="room\.meAv"/)
})
