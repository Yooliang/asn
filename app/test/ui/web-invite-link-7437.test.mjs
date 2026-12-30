import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { reactive } from 'vue'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createInviteHold } from '../../ui/lib/rooms/invite-hold.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { WEB_LOCAL_COMMANDS, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'
import { INVITE_LINK_KEY, cleanedInviteUrl, createInviteBox, inviteParamOf, pendingInviteLink, takeInviteLink, withoutInviteParam } from '../../ui/lib/web/web-invite-link.mjs'
import { CHAT_LINK_KEY, cleanedChatUrl, takeChatLink } from '../../ui/lib/web/web-chat-link.mjs'
import { OPENED_OUTSIDE_KEY, takeOpenedOutside } from '../../ui/lib/web/in-app-browser.mjs'
import { inAppView } from '../../ui/pages/list/web-login-mount.mjs'
import { AsnWebLoginGate } from '../../ui/parts/web-login-gate.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')
const CODE = 'AbCdEf0123456789_-xyz'
const memStore = () => {
  const m = new Map()
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m }
}
const memory = () => ({ getItem: () => null, setItem: () => {}, removeItem: () => {} })

function openPage(search, storage) {
  const urls = [], logs = []
  const box = createInviteBox({ storage, log: (...a) => logs.push(a.join(' ')) })
  const code = takeInviteLink({ search, box, replace: u => urls.push(u), log: (...a) => logs.push(a.join(' ')) })
  return { box, code, urls, logs }
}

async function listStarts(box) {
  const calls = []
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    if (args?.action === 'group_invite_preview') return { kind: 'room', room_name: '讀書會', inviter_name: '阿明', expires_at: '2026-12-25T08:00:00Z' }
    return {}
  }
  const host = createWebHost({ storage: memory(), invites: box })
  const flow = createGroupFlow({ api: createGroupApi(invoke), copy: async () => {}, openRoom: () => {}, refreshRooms: async () => {}, getFriends: () => [], getRoom: () => null, logOf: () => [], reactive, web: true })
  const hold = createInviteHold({ reactive, isMain: () => true, open: c => flow.openJoin(c), takePending: () => host.invoke('invite_pending'), log: () => {} })
  hold.receive(await host.invoke('invite_pending'))
  for (let i = 0; i < 5; i++) await Promise.resolve()
  await new Promise(r => setTimeout(r, 0))
  return { flow, calls, host }
}

test('#7437 已登入：網址帶 ?invite= 打開名單就跳「加入群組」確認框，寫誰邀請、哪個群組、何時到期，按下才加入', async () => {
  const storage = memStore()
  const { box, code } = openPage(`?invite=${CODE}`, storage)
  assert.equal(code, CODE)
  const { flow, calls } = await listStarts(box)
  assert.equal(flow.state.view, 'join')
  assert.equal(flow.state.step, 'preview')
  assert.equal(flow.state.code, CODE)
  assert.match(flow.state.join.lead, /阿明 邀請你加入群組「讀書會」/)
  assert.ok(flow.state.join.expiresAt > 0, '確認框要有到期時間')
  assert.ok(calls.some(([, a]) => a?.action === 'group_invite_preview'), '先查邀請內容')
  assert.ok(!calls.some(([, a]) => a?.action === 'group_invite_accept'), '還沒按就不加入')
})

test('#7437 網頁指令表：invite_pending 改由網頁自己回答（取走分頁暫存的邀請），不再回不支援', async () => {
  assert.ok(WEB_LOCAL_COMMANDS.includes('invite_pending'))
  assert.ok(!WEB_UNSUPPORTED_COMMANDS.includes('invite_pending'))
  assert.equal(await createWebHost({ storage: memory() }).invoke('invite_pending'), null, '沒帶邀請回空的')
})

test('#7437 沒登入：登入跳轉回來那一次網址沒有 ?invite=，分頁暫存裡的邀請還在，登入後打開同一個確認框', async () => {
  const storage = memStore()
  openPage(`?invite=${CODE}`, storage)
  const back = openPage('?state=s1&code=c2', storage)
  assert.equal(back.code, null)
  assert.deepEqual(back.urls, [], '登入回來的 state、code 不動')
  assert.equal(storage.getItem(INVITE_LINK_KEY), CODE)
  const { flow } = await listStarts(back.box)
  assert.equal(flow.state.view, 'join')
  assert.equal(flow.state.code, CODE)
})

test('#7437 沒登入、新帳號：登入卡片與取名都在名單開始前擋住，取邀請的那一段要等它們過了才跑', () => {
  const prefs = read('app/ui/pages/list/startup-prefs.mjs')
  const open = read('app/ui/pages/list/chat-open.mjs')
  assert.match(open, /from '\.\/startup-prefs\.mjs'/, '開對話那一段要等啟動設定（登入、取名）跑完才載入')
  assert.match(open, /linkApi\.invitePending\(\)\.then\(onInviteCode\)/)
  const login = prefs.indexOf('await mountWebLogin()'), name = prefs.indexOf('await mountWebName('), firstExport = prefs.indexOf('export const meStore')
  assert.ok(login > 0 && name > login && firstExport > name, '先登入、再取名（或跳過），之後才往下載入名單')
  const boot = read('app/ui/lib/web/web-boot.mjs')
  assert.match(boot, /createWebHost\(\{[^}]*\binvites,/)
  assert.match(boot, /takeInviteLink\(\{ search: page\.search\(\), box: invites/)
})

test('#7437 只問一次：取過就清掉，重新整理（新的一頁、同一個分頁暫存）不再跳', async () => {
  const storage = memStore()
  const first = openPage(`?invite=${CODE}`, storage)
  assert.equal(first.box.take(), CODE)
  assert.equal(first.box.take(), null)
  const reload = openPage('', storage)
  const { flow } = await listStarts(reload.box)
  assert.equal(flow.state.view, '', '重新整理不再開框')
})

test('#7437 網址列的邀請碼一打開就拿掉，其他參數與 # 保留', () => {
  const { urls } = openPage(`?invite=${CODE}&chat=g0123456789ab`, memStore())
  assert.deepEqual(urls, ['?chat=g0123456789ab'])
  assert.equal(inviteParamOf(`?x=1&invite=${CODE}`), CODE)
  assert.equal(inviteParamOf('?x=1'), null)
  assert.equal(withoutInviteParam(`?state=s1&invite=${CODE}&code=c2`), '?state=s1&code=c2')
  assert.equal(cleanedInviteUrl({ pathname: '/', search: `?invite=${CODE}`, hash: '#top' }), '/#top')
})

test('#7437 碼的格式不對（不完整、亂打）當作沒帶：不存、不開框，記錄只寫長度不寫內容', async () => {
  for (const bad of ['AbCd123', '<script>alert(1)</script>xxxxxxxx', '']) {
    const storage = memStore()
    const { box, code, urls, logs } = openPage(`?invite=${encodeURIComponent(bad)}`, storage)
    assert.equal(code, null)
    assert.equal(urls.length, 1, '格式不對的也從網址列拿掉')
    assert.equal(storage.getItem(INVITE_LINK_KEY), null)
    assert.ok(logs.some(l => l.includes('格式不對') && l.includes(`長度 ${bad.length}`)), logs.join('\n'))
    if (bad) assert.ok(logs.every(l => !l.includes(bad)), '記錄不能寫邀請碼內容')
    const { flow } = await listStarts(box)
    assert.equal(flow.state.view, '')
  }
})

test('#7437 分頁暫存被改成亂碼：取出來也照邀請碼格式擋掉', () => {
  const storage = memStore()
  storage.setItem(INVITE_LINK_KEY, 'bad code')
  assert.equal(createInviteBox({ storage }).take(), null)
  assert.equal(storage.getItem(INVITE_LINK_KEY), null)
})

test('#7437 官網邀請頁：按法寫現在的畫面（名單上的「＋」→「加入群組」），不再寫群組分頁', () => {
  const html = read('site_official/public/i/index.html')
  assert.match(html, /「＋」→「加入群組」/)
  assert.ok(!html.includes('群組分頁'))
})

const LINE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.9.1'
const SAFARI_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const PID = 'p_0123456789abcdef0123'
const livePage = (href, session = memStore()) => {
  const u = new URL(href)
  return {
    session, href: () => u.href, origin: () => u.origin, pathname: () => u.pathname, search: () => u.search, hash: () => u.hash, state: () => null,
    clean: url => { const n = new URL(url, u.origin); u.pathname = n.pathname; u.search = n.search; u.hash = n.hash },
  }
}
const bootBody = () => {
  const m = /\nif \(page\) \{\n([\s\S]*?)\n\}/.exec(read('app/ui/lib/web/web-boot.mjs'))
  assert.ok(m, 'web-boot 要有開頁時收網址參數的那一段')
  return m[1]
}
function boot(page) {
  const invites = createInviteBox({ storage: page.session })
  new Function('page', 'login', 'stopIosFocusZoom', 'invites', 'takeChatLink', 'cleanedChatUrl', 'takeInviteLink', 'cleanedInviteUrl', 'takeOpenedOutside', bootBody())({ onStorage: () => {}, onOnline: () => {}, ...page }, { storageChanged() {}, networkBack() {} }, () => {}, invites, takeChatLink, cleanedChatUrl, takeInviteLink, cleanedInviteUrl, takeOpenedOutside)
  return invites
}

test('#7437 #7380 在 LINE 裡點邀請連結：「改用 Safari 或 Chrome 打開」的網址帶著邀請碼與對話；換過去後網址列都拿掉、邀請收進暫存、確認框照常跳', async () => {
  const line = livePage(`https://web.myasn.app/?invite=${CODE}&chat=${PID}`)
  boot(line)
  assert.equal(line.href(), 'https://web.myasn.app/', 'LINE 裡一打開，網址列的邀請碼與對話就拿掉')
  assert.equal(pendingInviteLink(line.session), CODE)
  assert.equal(pendingInviteLink(line.session), CODE, '登入頁只看不清掉')
  const left = []
  const m = mountComponent(AsnWebLoginGate, { start: async () => {}, inApp: inAppView({ ua: LINE_UA, page: line }), leave: url => left.push(url) })
  try { await m.trigger(m.findByText('改用 Safari 或 Chrome 打開'), 'click') } finally { m.unmount() }
  assert.equal(left.length, 1)
  const out = new URL(left[0])
  assert.equal(out.searchParams.get('invite'), CODE)
  assert.equal(out.searchParams.get('chat'), PID)
  assert.equal(out.searchParams.get('openExternalBrowser'), '1')
  assert.equal(line.session.getItem(INVITE_LINK_KEY), CODE, 'LINE 那一頁的暫存不動')

  const safari = livePage(left[0])
  const box = boot(safari)
  assert.equal(safari.href(), 'https://web.myasn.app/', '換過去後網址列的邀請碼、對話、換瀏覽器記號都拿掉')
  assert.equal(safari.session.getItem(INVITE_LINK_KEY), CODE)
  assert.equal(safari.session.getItem(CHAT_LINK_KEY), PID)
  assert.equal(safari.session.getItem(OPENED_OUTSIDE_KEY), '1')
  assert.equal(inAppView({ ua: SAFARI_UA, page: safari }), null, '到了 Safari 登入頁照舊')
  const { flow } = await listStarts(box)
  assert.equal(flow.state.view, 'join')
  assert.equal(flow.state.step, 'preview')
  assert.equal(flow.state.code, CODE)
})

test('#7437 #7380 LINE 沒換出去（帶著參數又回到 LINE 裡）：「複製網址」的網址也帶著邀請碼與對話', async () => {
  const line = livePage(`https://web.myasn.app/?invite=${CODE}&chat=${PID}`)
  boot(line)
  line.clean(`/?openExternalBrowser=1&invite=${CODE}&chat=${PID}`)
  boot(line)
  assert.equal(line.href(), 'https://web.myasn.app/')
  const copied = []
  const m = mountComponent(AsnWebLoginGate, { start: async () => {}, inApp: inAppView({ ua: LINE_UA, page: line }), copy: async t => { copied.push(t) } })
  try {
    const shown = new URL(m.find('.login-url').textContent.trim())
    await m.trigger(m.findByText('複製網址'), 'click')
    await m.nextTick()
    assert.equal(copied.length, 1)
    for (const u of [shown, new URL(copied[0])]) {
      assert.equal(u.searchParams.get('invite'), CODE)
      assert.equal(u.searchParams.get('chat'), PID)
      assert.equal(u.searchParams.has('openExternalBrowser'), false)
    }
  } finally { m.unmount() }
})

test('#7437 #7380 登入頁讀暫存的邀請：沒有、亂碼、讀不到都當沒有，不帶進網址', () => {
  assert.equal(pendingInviteLink(memStore()), null)
  assert.equal(pendingInviteLink(null), null)
  const bad = memStore()
  bad.setItem(INVITE_LINK_KEY, 'bad code')
  assert.equal(pendingInviteLink(bad), null)
  assert.equal(bad.getItem(INVITE_LINK_KEY), 'bad code', '只看不清')
  const logs = []
  assert.equal(pendingInviteLink({ getItem: () => { throw new Error('blocked') } }, (...a) => logs.push(a.join(' '))), null)
  assert.ok(logs.some(l => l.includes('網址帶的邀請讀不到')))
  const line = livePage('https://web.myasn.app/', bad)
  const view = inAppView({ ua: LINE_UA, page: line })
  assert.equal(new URL(view.openUrl).searchParams.has('invite'), false)
})

test('#7437 #7380 web-boot 開頁先收對話與邀請碼，最後才收換瀏覽器的記號', () => {
  const body = bootBody()
  const chat = body.indexOf('takeChatLink('), invite = body.indexOf('takeInviteLink('), outside = body.indexOf('takeOpenedOutside(')
  assert.ok(chat >= 0 && invite > chat && outside > invite, body)
})
