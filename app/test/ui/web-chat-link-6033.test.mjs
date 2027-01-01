import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHAT_LINK_KEY, CHAT_NOT_FOUND, CHAT_OPEN_FAILED, chatLinkOf, cleanedChatUrl, openChatLinkWhenReady, pendingChatLink, resolveChatLink, takeChatLink, withoutChatParam } from '../../ui/lib/web/web-chat-link.mjs'

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
const PID = 'p_0123456789abcdef0123'
const GID = 'g0123456789ab'
const ARCHIVED_PID = 'p_1111111111aaaaaaaaaa'
const ASN_PID = 'p_2222222222bbbbbbbbbb'
const FRIENDS = [
  { id: 'N1/p_aaaaaaaaaaaaaaaaaaaa', name: '小明', engine: 'claude', archived: false },
  { id: `N2/${PID}`, name: '雯雯', engine: 'claude', archived: false },
  { id: `N2/${ARCHIVED_PID}`, name: '舊助理', engine: 'gemini', archived: true },
  { id: `N2/${ASN_PID}`, name: 'ASN', engine: 'asn', archived: false },
]
const memStore = () => {
  const m = new Map()
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m }
}

test('#6033 網址的 ?chat=：讀得到、去頭尾空白；拿掉它時登入回來的 state、code 保留', () => {
  assert.equal(chatLinkOf(`?chat=${PID}`), PID)
  assert.equal(chatLinkOf(`?chat=%20${GID}%20`), GID)
  assert.equal(chatLinkOf('?x=1'), null)
  assert.equal(withoutChatParam(`?chat=${PID}`), '')
  assert.equal(withoutChatParam(`?state=s1&chat=${PID}&code=c2`), '?state=s1&code=c2')
  assert.equal(cleanedChatUrl({ pathname: '/', search: `?chat=${PID}&x=1`, hash: '#top' }), '/?x=1#top')
  assert.equal(cleanedChatUrl({ pathname: '/pages/list/list.html', search: `?chat=${PID}`, hash: '' }), '/pages/list/list.html')
})

test('#6033 一打開就把對話參數收進分頁暫存、網址列清掉它；格式不對的也收（之後照找不到說明），原文寫進記錄', () => {
  const storage = memStore(), urls = [], logs = []
  assert.equal(takeChatLink({ search: `?chat=${PID}`, storage, replace: u => urls.push(u), log: (...a) => logs.push(a.join(' ')) }), PID)
  assert.deepEqual(urls, [''])
  assert.equal(storage.getItem(CHAT_LINK_KEY), PID)
  const bad = memStore()
  takeChatLink({ search: '?chat=<script>', storage: bad, replace: u => urls.push(u), log: (...a) => logs.push(a.join(' ')) })
  assert.equal(bad.getItem(CHAT_LINK_KEY), '<script>')
  assert.ok(logs.some(l => l.includes('格式不對') && l.includes('<script>')), logs.join('\n'))
  const empty = memStore()
  takeChatLink({ search: '?chat=', storage: empty, replace: u => urls.push(u), log: () => {} })
  assert.equal(empty.getItem(CHAT_LINK_KEY), '')
  assert.deepEqual(urls, ['', '', ''], '格式不對的也從網址列清掉')
  assert.equal(takeChatLink({ search: '?state=s1', storage: memStore(), replace: () => assert.fail('沒有對話參數就不動網址列') }), null)
  takeChatLink({ search: `?chat=${PID}`, storage: null, replace: () => {}, log: (...a) => logs.push(a.join(' ')) })
  assert.ok(logs.some(l => l.includes('分頁暫存打不開')), '暫存打不開要寫記錄，不默默丟掉')
})

test('#6033 還沒登入：登入回來的那一次網址沒有 ?chat=，暫存裡的對話參數還在', () => {
  const storage = memStore()
  takeChatLink({ search: `?chat=${PID}`, storage, replace: () => {} })
  takeChatLink({ search: '?state=s1&code=c2', storage, replace: () => {} })
  assert.equal(pendingChatLink(storage), PID)
})

test('#6033 夥伴用夥伴代號、群組用群組代號找到同一個對話；找不到回空字串', () => {
  const ids = { friends: FRIENDS, roomIds: [`room:${GID}`] }
  assert.equal(resolveChatLink(PID, ids), `N2/${PID}`)
  assert.equal(resolveChatLink(GID, ids), `room:${GID}`)
  assert.equal(resolveChatLink('gffffffffffff', ids), '')
  assert.equal(resolveChatLink('<script>', ids), '')
  assert.equal(resolveChatLink('p_ffffffffffffffffffff', ids), '')
  assert.equal(resolveChatLink('', ids), '')
})

test('#6033 已封存的夥伴、名單不列的 ASN 視窗：網址帶它的代號也找不到', () => {
  const ids = { friends: FRIENDS, roomIds: [] }
  assert.equal(resolveChatLink(ARCHIVED_PID, ids), '')
  assert.equal(resolveChatLink(ASN_PID, ids), '')
})

function harness(link, { friends = false, rooms = false, open = null } = {}) {
  const storage = memStore()
  if (link !== null) storage.setItem(CHAT_LINK_KEY, link)
  const st = { friends, rooms, opened: [], failed: [], logs: [], listeners: [] }
  openChatLinkWhenReady({
    storage, friendsReady: () => st.friends, roomsReady: () => st.rooms, open: open ?? (id => st.opened.push(id)), fail: t => st.failed.push(t),
    ids: () => ({ friends: FRIENDS, roomIds: st.rooms ? [`room:${GID}`] : [] }),
    on: fn => st.listeners.push(fn), log: (...a) => st.logs.push(a.join(' ')),
  })
  const fire = () => { for (const fn of st.listeners) fn() }
  const settle = () => new Promise(r => setTimeout(r, 0))
  return { storage, st, fire, settle }
}

test('#6033 群組連結：名單和群組都載完才開，走名單點選同一個開對話出口；只開一次，暫存清掉', async () => {
  const h = harness(GID)
  h.fire()
  h.st.friends = true; h.fire()
  await h.settle()
  assert.deepEqual(h.st.opened, [], '群組還沒載完先不開')
  h.st.rooms = true
  h.fire(); h.fire()
  await h.settle()
  assert.deepEqual(h.st.opened, [`room:${GID}`])
  assert.equal(h.storage.getItem(CHAT_LINK_KEY), null)
})

test('#6033 群組清單讀取失敗（還沒載好）：不開、不說找不到、暫存留著；重抓成功後才開', async () => {
  const h = harness(GID, { friends: true, rooms: false })
  h.fire()
  await h.settle()
  assert.deepEqual([h.st.opened, h.st.failed], [[], []])
  assert.equal(h.storage.getItem(CHAT_LINK_KEY), GID)
  h.st.rooms = true; h.fire()
  await h.settle()
  assert.deepEqual(h.st.opened, [`room:${GID}`])
})

test('#6033 夥伴連結只等名單，不被群組卡住', async () => {
  const h = harness(PID, { friends: true, rooms: false })
  await h.settle()
  assert.deepEqual(h.st.opened, [`N2/${PID}`])
})

test('#6033 找不到那個對話、或網址的代號格式不對：白話說找不到，原文寫進記錄，不開任何對話', async () => {
  for (const link of ['p_ffffffffffffffffffff', ARCHIVED_PID, ASN_PID, '<script>', '']) {
    const h = harness(link, { friends: true, rooms: true })
    await h.settle()
    assert.deepEqual(h.st.opened, [], link)
    assert.deepEqual(h.st.failed, [CHAT_NOT_FOUND], link)
    assert.ok(h.st.logs.some(l => l.includes('找不到')), h.st.logs.join('\n'))
    assert.equal(h.storage.getItem(CHAT_LINK_KEY), null)
  }
})

test('#6033 開對話出錯：白話說沒能打開，原文寫進記錄', async () => {
  const h = harness(PID, { friends: true, open: () => { throw new Error('視窗開不了') } })
  await h.settle()
  assert.deepEqual(h.st.failed, [CHAT_OPEN_FAILED])
  assert.ok(h.st.logs.some(l => l.includes('視窗開不了')), h.st.logs.join('\n'))
})

test('#6033 網頁的頁面介面：換網址時可以給網址與記錄狀態，不給照舊清成只剩路徑', async () => {
  const { browserPage } = await import('../../ui/shells/web-page.mjs')
  const calls = []
  const win = { location: { pathname: '/', search: '?chat=x', hash: '#h' }, history: { state: { k: 1 }, replaceState: (...a) => calls.push(a) } }
  const page = browserPage(win)
  page.clean()
  page.clean('/?a=1#h', page.state())
  assert.deepEqual(calls, [[null, '', '/'], [{ k: 1 }, '', '/?a=1#h']])
  assert.equal(page.hash(), '#h')
})

test('#6033 網址沒帶對話參數：什麼都不做', async () => {
  const h = harness(null, { friends: true, rooms: true })
  h.fire()
  await h.settle()
  assert.deepEqual([h.st.opened, h.st.failed], [[], []])
})

test('#6033 接線：網頁一啟動就收參數，清單頁只在網頁版、用 openChat 開', () => {
  const boot = read('../../ui/lib/web/web-boot.mjs')
  assert.match(boot, /takeChatLink\(\{ search: page\.search\(\), storage: page\.session, replace: \(\) => page\.clean\(cleanedChatUrl\(\{ pathname: page\.pathname\(\), search: page\.search\(\), hash: page\.hash\(\) \}\), page\.state\(\)\) \}\)/)
  assert.match(read('../../ui/pages/list/list.js'), /pushLog\(NOTICE_ID\)\nsync\(\)\nopenFirstChats\(\)\n/)
  const list = read('../../ui/pages/list/open-first-chats.mjs')
  assert.match(list, /if \(isWeb && !info\.shot\) openChatLinkWhenReady\(\{\n    storage: sessionStore\(\), open: openChat,/)
  assert.match(list, /friendsReady: \(\) => core\.rosterLoaded === true, roomsReady: \(\) => hub\.st\.loaded === true && !hub\.st\.err,/)
  assert.match(list, /ids: \(\) => \(\{ friends: \[\.\.\.core\.friends\.values\(\)\], roomIds: roomFriends\.value\.map\(r => r\.id\) \}\),/)
  assert.match(list, /on: fn => \{ core\.on\('state', fn\); watch\(\(\) => \[hub\.st\.loaded, hub\.st\.err\], fn\) \}/)
})
