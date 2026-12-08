// #2836 手機群組離線名單：那一筆記錄在 popstate 回來前只退一次，不管是關閉、自動收起還是點底部分頁；
// 連帶守設備詳情連按兩次夥伴列只推一筆跳轉記錄。
// 走真的 createMobileNav 與 createSheetCloser，假的只有瀏覽記錄（照瀏覽器：back／go 非同步，popstate 要等 flush）。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { createMobileNav } from '../../ui/lib/mobile/mobile-nav.mjs'
import { HOME_TAB, chatNav, initialNav, offlineNav, tabNav } from '../../ui/lib/mobile/mobile.mjs'
import { PAGE_TAB, acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'

// 收起函式用全域 Vue：掛一個探針讓整個檔案都有 globalThis.Vue
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const V = probe.Vue
const { createSheetCloser } = await import('../../ui/lib/mobile/sheet-closer.mjs')
after(() => { delete globalThis.history; probe.unmount() })

function harness() {
  const entries = [initialNav()]
  let idx = 0
  const queue = []
  const history = {
    get state() { return entries[idx] },
    pushState(s) { entries.splice(idx + 1); entries.push(structuredClone(s)); idx = entries.length - 1 },
    replaceState(s) { entries[idx] = structuredClone(s) },
    back() { queue.push(-1) },
    go(d) { if (d) queue.push(d) },
  }
  Object.defineProperty(globalThis, 'history', { value: history, configurable: true, writable: true })
  const nav = V.reactive(initialNav()), st = { fourth: null }
  const r = createMobileNav({ history, nav, st })
  const flush = () => { while (queue.length) { const to = Math.max(0, idx + queue.shift()); if (to === idx) continue; idx = to; r.onPop(structuredClone(entries[idx])) } }
  return { r, nav, st, history, flush, asked: () => queue.length, at: () => idx, sheets: () => entries.slice(0, idx + 1).filter(s => s.sheet).length }
}

// 在群組對話裡把離線名單打開（跟畫面一樣：收起走共用的 createSheetCloser）
function openList() {
  const h = harness()
  const offline = createSheetCloser({ sheet: 'offline', nav: h.nav, fourthNav: h.r, who: () => 'room/1', gone: () => false })
  h.r.go(chatNav())
  h.r.go(offlineNav())
  assert.deepEqual([h.nav.sheet, h.at()], ['offline', 2])
  return { ...h, offline }
}

test('#2836 名單已經在收時點別的分頁：只退一筆，收完停在點的那一頁', () => {
  const h = openList()
  h.offline.close()
  h.r.goTab('list')
  assert.equal(h.asked(), 1, '只叫了一次退記錄')
  h.flush()
  assert.deepEqual([h.nav.tab, h.nav.sheet, h.sheets()], ['list', '', 0])
  assert.equal(h.r.busy(), false, '導覽沒有卡在忙')
})

test('#2836 點目前分頁收名單之後、退完前又點外面：只退一筆，人還在對話裡', () => {
  const h = openList()
  h.r.goTab(HOME_TAB)
  h.offline.close()
  h.r.goTab(HOME_TAB)
  assert.equal(h.asked(), 1)
  h.flush()
  assert.deepEqual([h.nav.tab, h.nav.sheet, h.nav.chat, h.at()], [HOME_TAB, '', true, 1])
})

test('#2836 點目前分頁收名單之後、退完前改點別的分頁：只退一筆，停在後點的那一頁', () => {
  const h = openList()
  h.r.goTab(HOME_TAB)
  h.r.goTab('list')
  assert.equal(h.asked(), 1)
  h.flush()
  assert.deepEqual([h.nav.tab, h.nav.sheet, h.sheets()], ['list', '', 0])
})

test('#2836 名單沒在收時點別的分頁照舊：退掉名單那一筆再切過去；收完可以再開再收', () => {
  const h = openList()
  h.r.goTab('list')
  assert.equal(h.asked(), 1)
  h.flush()
  assert.deepEqual([h.nav.tab, h.nav.sheet, h.sheets()], ['list', '', 0])
  h.r.openChat(); h.flush()
  h.r.go(offlineNav())
  assert.equal(h.offline.close(), true, '上一次收完，旗標已經放掉')
  h.flush()
  assert.deepEqual([h.nav.tab, h.nav.sheet], [HOME_TAB, ''])
})

// 頁面的函式掛不起來（use-chats.mjs 吃整支 boot），所以切出原始碼那一段、給它真的導覽來跑
function pageFunctions(h) {
  const js = jsSource('ui/pages/m/m.js')
  const src = js.slice(js.indexOf('function openChat(id)'), js.indexOf('// 對話左上「返回」'))
  assert.match(src, /function openDeviceBuddy/)
  const lastChat = { value: '' }
  const jumps = []
  const make = new Function('core', 'dropPageJump', 'lastChat', 'banner', 'fourthNav', 'fourthSt', 'nav', 'PAGE_TAB', 'HOME_TAB', 'tabNav', 'history', 'setMemberJump', `${src}\nreturn { openDeviceBuddy }`)
  const fns = make({ friends: new Map([['M2/p1', {}], ['M2/p2', {}]]) }, () => {}, lastChat, { value: null }, h.r, h.st, h.nav, PAGE_TAB, HOME_TAB, tabNav, h.history, v => { if (v) jumps.push(v) })
  return { ...fns, jumps, lastChat }
}

test('#2836 設備詳情同一瞬間連按兩次夥伴列：只推一筆跳轉記錄，按一次返回就回到那一筆', async () => {
  const h = harness()
  h.r.openPage(acctPage('M2'))
  const page = pageFunctions(h)
  const first = page.openDeviceBuddy('M2/p1')
  const second = page.openDeviceBuddy('M2/p1')
  h.flush()
  await Promise.all([first, second])
  assert.equal(page.jumps.length, 1)
  assert.equal(h.history.state.jumpBack, true)
  h.history.back(); h.flush()
  assert.notEqual(h.history.state.jumpBack, true, '腳下不再是另一筆跳轉記錄')
})

test('#2836 內頁退完前連點兩位不同夥伴：後點的贏，只推一筆', async () => {
  const h = harness()
  h.r.openPage(acctPage('M2'))
  const page = pageFunctions(h)
  const taps = [page.openDeviceBuddy('M2/p1'), page.openDeviceBuddy('M2/p2')]
  h.flush()
  await Promise.all(taps)
  assert.deepEqual([page.lastChat.value, page.jumps.map(j => j.to)], ['M2/p2', ['M2/p2']])
})

// 名單裡點成員：同樣切出原始碼（等名單收完才跳的那兩行＋openMember），配真的收起函式
function memberFunctions(h) {
  const js = jsSource('ui/pages/m/m.js')
  const wait = js.slice(js.indexOf('let afterOffline = null'), js.indexOf('watch([() => !!chatOffline.value'))
  const open = js.slice(js.indexOf('function openMember'), js.indexOf('// 「N 人離線」名單的一列'))
  const lastChat = { value: 'room/1' }
  const make = new Function('watch', 'nav', 'memberFriendId', 'core', 'fourthNav', 'HOME_TAB', 'lastChat', 'history', 'setMemberJump', 'banner', 'tabNav', 'offline', 'closeOffline', `${wait}\n${open}\nreturn { openMember }`)
  return { ...make(V.watch, h.nav, () => 'M2/p1', { friends: new Map() }, h.r, HOME_TAB, lastChat, h.history, () => {}, { value: null }, tabNav, h.offline, h.offline.close), lastChat }
}

test('#2836 名單裡點了成員、退完前改點別的分頁：只退一筆，停在那一頁、不再跳到成員', async () => {
  const stay = openList()
  const control = memberFunctions(stay)
  control.openMember('k')
  stay.flush(); await V.nextTick()
  assert.equal(control.lastChat.value, 'M2/p1', '對照：沒點分頁時會跳到成員')

  const h = openList()
  const page = memberFunctions(h)
  page.openMember('k')
  h.r.goTab('list')
  assert.equal(h.asked(), 1)
  h.flush(); await V.nextTick()
  assert.deepEqual([h.nav.tab, h.nav.sheet, page.lastChat.value], ['list', '', 'room/1'])
})
