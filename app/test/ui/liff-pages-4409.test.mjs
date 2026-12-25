import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { liffPath, liffRoute } from '../../ui/lib/liff/liff-route.mjs'
import { LIFF_DEAD_INVITE, LIFF_LIST_EMPTY, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { LIFF_INVITE_PATH, LIFF_ROOM_PATH, groupErrorText } from '../../ui/lib/rooms/groups.mjs'

const BASE = 'https://relay.example/functions/v1/relay'
const CODE = 'Abcdefgh12345678_-xy'
const ui = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')

const session = () => ({ deviceId: () => 'D'.repeat(32), token: () => 'tok', signedIn: () => true, setToken() {}, clearToken() {} })

function relay(routes) {
  const seen = []
  const fetchFn = async (url, init) => {
    const action = new URL(url).searchParams.get('action')
    const body = init.body ? JSON.parse(init.body) : null
    seen.push({ action, body })
    const r = typeof routes[action] === 'function' ? await routes[action](body) : routes[action]
    if (!r) throw new Error(`沒有準備 ${action}`)
    const status = r.status ?? 200
    return { ok: status < 300, status, json: async () => r.body, text: async () => JSON.stringify(r.body) }
  }
  const backend = createBackend({ base: BASE, session: session(), fetchFn, log: () => {} })
  const login = { renew: async () => ({ ok: false, reason: 'unusable' }) }
  return { seen, invoke: createLiffHost({ backend, login }).invoke }
}

function world(routes, { log = () => {} } = {}) {
  const r = relay(routes)
  const paths = []
  const app = createLiffApp({ hostCall: r.invoke, nav: (p, o) => paths.push([p, o?.replace === true]), log })
  return { ...r, app, paths }
}

const ROOMS = { body: { rooms: [{ id: 'r1', name: '案子', members: [{ member: '~u:a' }, { member: '~u:b' }], mine: [{ member: '~u:a', unread: 2 }], last_body: '好', last_from_name: '小明', last_seq: 3, read_seq: 1, last_at: '2026-12-23T01:00:00Z' }] } }

test('#4409 路由：根是清單、/i/〈邀請碼〉是邀請、/c/〈群組代號〉是群組，其他一律不認', () => {
  assert.deepEqual(liffRoute('/'), { kind: 'list' })
  assert.deepEqual(liffRoute(''), { kind: 'list' })
  assert.deepEqual(liffRoute(`${LIFF_INVITE_PATH}${CODE}`), { kind: 'invite', id: CODE })
  assert.deepEqual(liffRoute(`${LIFF_ROOM_PATH}r_1-x/`), { kind: 'room', id: 'r_1-x' })
  for (const bad of ['/c/', '/c/../x', '/i/short', '/c/a/b', '/photo', '/pages/liff/liff.html', `/i/${CODE}/x`]) assert.deepEqual(liffRoute(bad), { kind: 'unknown' }, bad)
  assert.equal(LIFF_ROOM_PATH, '/c/')
  assert.equal(liffPath({ kind: 'room', id: 'r1' }), '/c/r1')
  assert.equal(liffPath({ kind: 'invite', id: CODE }), `/i/${CODE}`)
  assert.equal(liffPath({ kind: 'room', id: '../x' }), '/')
  assert.equal(liffPath({ kind: 'list' }), '/')
})

test('#4409 加入頁：預覽成功停在加入頁；按加入才送，加入後換成群組網址、不留加入頁在上一頁', async () => {
  const w = world({
    group_invite_preview: { body: { kind: 'room', room_name: '案子', inviter_name: '阿明', expires_at: '2026-12-24T00:00:00Z' } },
    group_invite_accept: { body: { room_id: 'r1' } },
    room_list: ROOMS,
    room_read: { body: { messages: [] } },
  })
  assert.equal(await w.app.open(liffRoute(`/i/${CODE}`)), 'invite')
  assert.match(w.app.flow.state.join.lead, /阿明 邀請你加入群組「案子」/)
  assert.deepEqual(w.seen.map(s => s.action), ['group_invite_preview'])
  await w.app.join()
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(w.seen.map(s => s.action), ['group_invite_preview', 'group_invite_accept', 'room_list', 'room_read'])
  assert.deepEqual(w.seen[1].body, { code: CODE })
  assert.deepEqual(w.paths, [['/c/r1', true]])
  assert.equal(w.app.state.page, 'room')
  assert.deepEqual(w.app.state.rooms.map(r => [r.id, r.name, r.count, r.unread, r.last]), [['r1', '案子', 2, 2, '小明：好']])
})

test('#4409 加入頁：同一個人再點已加入的邀請，直接換到那個群組', async () => {
  const w = world({ group_invite_preview: { body: { joined: true, room_id: 'r1' } }, room_list: ROOMS, room_read: { body: { messages: [] } } })
  await w.app.open(liffRoute(`/i/${CODE}`))
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(w.paths, [['/c/r1', true]])
  assert.equal(w.app.state.page, 'room')
})

test('#4409 邀請失效、用過、撤銷、找不到：顯示無法使用頁；連不上只在加入頁說明、可以重試', async () => {
  assert.deepEqual([...LIFF_DEAD_INVITE], ['invalid_invite', 'invite_used', 'invite_expired', 'invite_revoked', 'not_found'])
  for (const [status, code] of [[404, 'invalid_invite'], [409, 'invite_used'], [410, 'invite_expired'], [409, 'invite_revoked'], [404, 'not_found'], [410, '']]) {
    const w = world({ group_invite_preview: { status, body: { error: code } } })
    assert.equal(await w.app.open(liffRoute(`/i/${CODE}`)), 'unusable', code)
    assert.equal(w.app.state.text, LIFF_TEXT.unusable)
  }
  let n = 0
  const w = world({ group_invite_preview: () => (n++ === 0 ? { status: 503, body: { error: 'unavailable' } } : { body: { kind: 'room', room_name: '案子', inviter_name: '阿明' } }) })
  assert.equal(await w.app.open(liffRoute(`/i/${CODE}`)), 'invite')
  assert.equal(w.app.flow.state.join, null)
  assert.ok(w.app.flow.state.error)
  await w.app.flow.lookup()
  assert.ok(w.app.flow.state.join)
})

test('#4409 邀請在按重試或按加入時才失效：一樣換成無法使用頁，不留在加入頁', async () => {
  let n = 0
  const r = world({ group_invite_preview: () => (n++ === 0 ? { status: 503, body: { error: 'unavailable' } } : { status: 409, body: { error: 'invite_used' } }) })
  assert.equal(await r.app.open(liffRoute(`/i/${CODE}`)), 'invite')
  await r.app.flow.lookup()
  assert.deepEqual([r.app.state.page, r.app.state.text], ['unusable', LIFF_TEXT.unusable])
  const a = world({ group_invite_preview: { body: { kind: 'room', room_name: '案子', inviter_name: '阿明' } }, group_invite_accept: { status: 410, body: { error: 'invite_expired' } } })
  assert.equal(await a.app.open(liffRoute(`/i/${CODE}`)), 'invite')
  await a.app.join()
  assert.deepEqual([a.app.state.page, a.app.state.text], ['unusable', LIFF_TEXT.unusable])
  assert.deepEqual(a.paths, [])
  const busy = world({ group_invite_preview: { body: { kind: 'room', room_name: '案子', inviter_name: '阿明' } }, group_invite_accept: { status: 503, body: { error: 'unavailable' } } })
  await busy.app.open(liffRoute(`/i/${CODE}`))
  await busy.app.join()
  assert.equal(busy.app.state.page, 'invite', '連不上不算失效，留在加入頁')
  assert.ok(busy.app.flow.state.error)
})

test('#4409 清單：讀到就列、空的說明沒有群組、讀不到給重試；群組網址開對話頁', async () => {
  const w = world({ room_list: ROOMS, room_read: { body: { messages: [] } } })
  assert.equal(await w.app.open(liffRoute('/c/r1')), 'room')
  assert.equal(w.app.state.list, 'ready')
  const e = world({ room_list: { body: { rooms: [] } } })
  await e.app.open(liffRoute('/'))
  assert.deepEqual([e.app.state.list, e.app.state.rooms], ['ready', []])
  assert.equal(LIFF_LIST_EMPTY, '還沒有加入任何協作群組')
  const logs = []
  let n = 0
  const f = world({ room_list: () => (n++ === 0 ? { status: 500, body: {} } : ROOMS) }, { log: (...a) => logs.push(a.join(' ')) })
  await f.app.open(liffRoute('/'))
  assert.equal(f.app.state.list, 'unreadable')
  assert.match(logs.join('\n'), /讀不到群組清單/)
  await f.app.loadRooms()
  assert.equal(f.app.state.list, 'ready')
})

test('#4409 認不得的網址與換不到憑證：顯示無法使用頁，之後不再跳回別頁', async () => {
  const w = world({ room_list: { status: 401, body: { error: 'unauthorized' } } })
  assert.equal(await w.app.open(liffRoute('/photo')), 'unusable')
  let n = 0
  const v = world({ room_list: () => (n++ === 0 ? { status: 401, body: { error: 'unauthorized' } } : ROOMS) })
  await v.app.open(liffRoute('/'))
  assert.equal(v.app.state.page, 'unusable')
  assert.equal(v.app.state.text, LIFF_TEXT.unusable)
  assert.equal(await v.app.open(liffRoute('/')), 'unusable')
  assert.equal(n, 1)
})

const fakeVue = () => {
  const mounted = []
  return { mounted, reactive: x => x, createApp: (comp, props) => ({ mount: el => mounted.push({ comp: comp.name, el, props }) }) }
}
const fakePage = path => {
  const pushed = []
  const listeners = {}
  return {
    pushed,
    listeners,
    location: { get pathname() { return path } },
    history: { pushState: (_s, _t, p) => { pushed.push(['push', p]); path = p }, replaceState: (_s, _t, p) => { pushed.push(['replace', p]); path = p } },
    addEventListener: (k, fn) => { listeners[k] = fn },
  }
}

test('#4409 載入畫面：LINE 身分和要去的頁面都確定前不掛畫面（不先閃清單）；換不到身分直接掛無法使用頁', async () => {
  let ok
  const login = { boot: () => new Promise(r => { ok = r }) }
  let rooms
  const invoke = async cmd => { if (cmd === 'relay_rooms') return new Promise(r => { rooms = r }); throw new Error(cmd) }
  const Vue = fakeVue()
  const page = fakePage('/')
  const m = mountLiff({ Vue, login, hostCall: invoke, page, log: () => {} })
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(Vue.mounted, [])
  ok({ ok: true })
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(Vue.mounted, [], '清單還沒讀到，仍停在載入畫面')
  rooms({ rooms: [] })
  assert.equal(await m.done, true)
  assert.deepEqual(Vue.mounted.map(x => [x.comp, x.el]), [['LiffApp', '#app']])
  assert.equal(m.app.state.page, 'list')

  const V2 = fakeVue()
  const m2 = mountLiff({ Vue: V2, login: { boot: async () => ({ ok: false, reason: 'busy' }) }, hostCall: invoke, page: fakePage('/'), log: () => {} })
  assert.equal(await m2.done, true)
  assert.deepEqual([m2.app.state.page, m2.app.state.text], ['unusable', LIFF_TEXT.busy])

  const V3 = fakeVue()
  const m3 = mountLiff({ Vue: V3, login: { boot: async () => ({ ok: false, reason: 'redirecting' }) }, hostCall: invoke, page: fakePage('/'), log: () => {} })
  assert.equal(await m3.done, false, '轉去 LINE 登入時停在載入畫面')
})

test('#4409 上一頁：瀏覽器退回時照網址換頁', async () => {
  const Vue = fakeVue()
  const page = fakePage('/c/r1')
  const invoke = async () => ({ rooms: [{ id: 'r1', name: '案子' }] })
  const m = mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall: invoke, page, log: () => {} })
  await m.done
  page.history.pushState(null, '', '/')
  await page.listeners.popstate()
  assert.equal(m.app.state.page, 'list')
})

test('#4409 頁面檔：固定現代版、不載外觀切換；啟動畫面照網頁版手機寬度那份；加入內容和對話框共用同一份', () => {
  const html = ui('pages/liff/liff.html')
  assert.match(html, /<html lang="zh-Hant" data-skin="modern">/)
  assert.doesNotMatch(html, /skin-boot\.js|aero\.css|line\/line\.css/)
  const splash = /<div id="splash"[^>]*>.*?<\/div>/.exec(html)?.[0]
  assert.equal(splash, /<div id="splash"[^>]*>.*?<\/div>/.exec(ui('pages/list/list.html'))?.[0])
  assert.match(html, /<div id="app" v-cloak><\/div>\n<div id="splash"/)
  for (const f of ['lib/rooms/group-sheet.mjs', 'lib/liff/liff-app.mjs']) assert.match(ui(f), /<invite-preview\b/, f)
  assert.doesNotMatch(ui('lib/rooms/group-sheet.mjs'), /s\.join\.lead/)
  assert.equal(groupErrorText('invite_used'), '這個邀請已經被使用過了。')
})

const render = async app => {
  const Vue = globalThis.Vue ?? (globalThis.Vue = await import('vue'))
  const { renderToString } = await import('vue/server-renderer')
  const { LiffApp } = await import('../../ui/lib/liff/liff-app.mjs')
  return renderToString(Vue.createSSRApp(LiffApp, { app }))
}

test('#4409 畫出來：加入頁有標題、邀請說明、隱私說明與加入鈕；無法使用頁置中一句、沒有標題列；清單列出群組或說明沒有', async () => {
  const w = world({ group_invite_preview: { body: { kind: 'room', room_name: '案子<b>', inviter_name: '阿明' } }, room_list: ROOMS })
  await w.app.open(liffRoute(`/i/${CODE}`))
  let html = await render(w.app)
  assert.match(html, /<h1 class="liff-title">加入群組<\/h1>/)
  assert.match(html, /阿明 邀請你加入群組「案子&lt;b&gt;」/)
  assert.match(html, /群組內的人與他們的 AI 都看得到你在群組說的話/)
  assert.match(html, /<footer class="liff-foot"><button type="button" class="asn-btn lv-primary">(<!--\[-->)?加入群組/)
  assert.doesNotMatch(html, /type="checkbox"/)

  const u = world({})
  await u.app.open(liffRoute('/photo'))
  html = await render(u.app)
  assert.match(html, /<div class="liff-g"><p class="asn-status k-empty" role="status">(<!---->)?<span>無法使用，請聯絡邀請你的人<\/span>/)
  assert.doesNotMatch(html, /liff-bar/)

  const l = world({ room_list: ROOMS })
  await l.app.open(liffRoute('/'))
  html = await render(l.app)
  assert.match(html, /<h1 class="liff-title">協作群組<\/h1>/)
  assert.match(html, /class="room-btn"[\s\S]*案子[\s\S]*\(2 人\)[\s\S]*小明：好[\s\S]*<span class="unread" aria-label="2 則未讀">2<\/span>/)
  const e = world({ room_list: { body: { rooms: [] } } })
  await e.app.open(liffRoute('/'))
  assert.match(await render(e.app), /還沒有加入任何協作群組/)
})

test('#4409 清單：離開或被移出的群組排在後面、標「已移出」、用離開時的名字；打開它的網址是無法使用頁', async () => {
  const left = { body: { ...ROOMS.body, left_rooms: [{ id: 'r9', name: '舊案子', left_at: '2026-12-22T00:00:00Z' }, { id: 'r1', name: '重複', left_at: '2026-12-21T00:00:00Z' }, { name: '沒有代號' }] } }
  const w = world({ room_list: left })
  await w.app.open(liffRoute('/'))
  assert.deepEqual(w.app.state.left, [{ id: 'r9', name: '舊案子' }])
  const html = await render(w.app)
  assert.match(html, /案子[\s\S]*<button class="room-btn liff-left"[^>]*>[\s\S]*舊案子[\s\S]*已移出/)
  const gone = world({ room_list: left })
  assert.equal(await gone.app.open(liffRoute('/c/r9')), 'unusable')
  assert.equal(gone.app.state.text, LIFF_TEXT.unusable)
  const unknown = world({ room_list: left })
  assert.equal(await unknown.app.open(liffRoute('/c/nope')), 'unusable')
  const ok = world({ room_list: left, room_read: { body: { messages: [] } } })
  assert.equal(await ok.app.open(liffRoute('/c/r1')), 'room')
  const empty = world({ room_list: { body: { rooms: [], left_rooms: [{ id: 'r9', name: '舊案子' }] } } })
  await empty.app.open(liffRoute('/'))
  assert.doesNotMatch(await render(empty.app), /還沒有加入任何協作群組/)
})

test('#4409 頁面檔：畫面用到的元件根元素都有樣式檔定義（清單列 .room-btn 在 group.css）', () => {
  const html = ui('pages/liff/liff.html')
  const sheets = [...html.matchAll(/<link rel="stylesheet" href="\.\.\/\.\.\/([^"]+)">/g)].map(m => ui(m[1])).join('\n')
  for (const root of ['.room-btn', '.asn-status', '.asn-note', '#splash', '.liff-bar']) {
    assert.match(sheets, new RegExp(`(^|})${root.replace('.', '\\.')}\\{display:`, 'm'), `${root} 沒有版面樣式`)
  }
  assert.match(sheets, /(^|})\.asn-btn\{/m, '.asn-btn 沒有樣式')
})
