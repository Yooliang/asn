// #3132 手機：設備詳情點夥伴進對話，返回兩次 App 直接結束。
// 手機外殼的返回鍵先問 WebView 有沒有上一筆可退，沒有就結束 App；而「按返回的當下」才推出來的記錄，會讓底下那幾筆被返回鍵跳過。
// 這裡的假瀏覽記錄照這條規則做；導覽走真的 createMobileNav，點夥伴與 popstate 的程式從手機頁原始碼切出來跑。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { createMobileNav } from '../../ui/lib/mobile/mobile-nav.mjs'
import { HOME_TAB, initialNav, tabNav } from '../../ui/lib/mobile/mobile.mjs'
import { PAGE_TAB, acctPage, openFourth, samePage } from '../../ui/lib/mobile/mobile-fourth.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const V = probe.Vue
after(() => probe.unmount())

const cut = (js, from, to) => js.slice(js.indexOf(from), js.indexOf(to))

function phone() {
  const js = jsSource('ui/pages/m/m.js')
  const memory = cut(js, 'let memberJump = null', 'export const me =').replace(/^export /gm, '')
  const popstate = cut(js, "window.addEventListener('popstate'", 'export const go = next')
  const open = cut(js, 'function openChat(id)', '// 對話左上「返回」')

  const entries = [{ state: initialNav(), skipped: false }]
  let idx = 0, tapped = true, onPopstate = null
  const queue = []
  const history = {
    get state() { return entries[idx].state },
    pushState(s) {
      if (!tapped) entries[idx].skipped = true   // 返回之後、人還沒點之前推的：腳下這一筆之後會被返回鍵跳過
      entries.splice(idx + 1); entries.push({ state: structuredClone(s), skipped: false }); idx++
    },
    replaceState(s) { entries[idx].state = structuredClone(s) },
    back() { queue.push(-1) },
    go(d) { if (d) queue.push(d) },
  }
  const fire = () => onPopstate({ state: structuredClone(entries[idx].state) })
  const flush = () => { while (queue.length) { const to = Math.max(0, idx + queue.shift()); if (to === idx) continue; idx = to; fire() } }

  const nav = V.reactive(initialNav()), fourthSt = V.reactive({ fourth: null }), lastChat = V.ref('')
  let page = null
  const fourthNav = createMobileNav({ history, nav, st: fourthSt, jumpAlive: () => page.jumpAlive() })
  const env = {
    history, fourthNav, fourthSt, nav, lastChat, samePage, openFourth, PAGE_TAB, HOME_TAB, tabNav,
    window: { addEventListener: (_, fn) => { onPopstate = fn } },
    watch: (source, run) => V.watch(source, run, { flush: 'sync' }),
    core: { friends: new Map([['M2/p1', {}], ['M2/p2', {}]]) },
    banner: { value: null },
  }
  page = new Function(...Object.keys(env), `const callOn = { value: false }, liveCall = null, keyBackGuard = () => false\n${memory}\n${popstate}\n${open}\nreturn { openChat, openDeviceBuddy, jumpAlive }`)(...Object.values(env))

  const tap = act => { tapped = true; const r = act(); flush(); return r }
  // 系統返回鍵：沒有可以退的那一筆＝App 結束
  const press = () => {
    let to = idx - 1
    while (to >= 0 && entries[to].skipped) to--
    if (to < 0) return 'exit'
    idx = to; tapped = false; fire(); flush()
    return nav.tab === PAGE_TAB ? `page:${fourthSt.fourth.page.node}` : nav.tab
  }
  return { ...page, fourthNav, nav, tap, press, at: () => idx }
}

// 從某個分頁進設備清單、開 M2 的詳情、點一位夥伴
async function jumpFrom(p, tab) {
  if (tab !== HOME_TAB) p.tap(() => p.fourthNav.goTab(tab))
  p.tap(() => p.fourthNav.openPage(acctPage()))
  p.tap(() => p.fourthNav.pushLayer(acctPage('M2')))
  await p.tap(() => p.openDeviceBuddy('M2/p1'))
}

test('#3132 設定 → 設備 → 詳情 → 點夥伴 → 返回：一路退回詳情、設備清單、設定、對話，最後才離開', async () => {
  const p = phone()
  await jumpFrom(p, 'me')
  assert.equal(p.nav.tab, HOME_TAB, '停在對話分頁')
  assert.deepEqual([p.press(), p.press(), p.press(), p.press(), p.press()], ['page:M2', 'page:', 'me', HOME_TAB, 'exit'])
})

test('#3136 內頁切到對話再點回第四格：退到頭回原分頁、再退回對話，不提早結束', () => {
  const p = phone()
  p.tap(() => p.fourthNav.goTab('me'))
  p.tap(() => p.fourthNav.openPage(acctPage()))
  p.tap(() => p.fourthNav.goTab(HOME_TAB))
  p.tap(() => p.fourthNav.goTab(PAGE_TAB))
  assert.deepEqual([p.press(), p.press(), p.press()], ['me', HOME_TAB, 'exit'])
})

test('#3132 從對話分頁進設備頁的同一條路', async () => {
  const p = phone()
  await jumpFrom(p, HOME_TAB)
  assert.deepEqual([p.press(), p.press(), p.press(), p.press()], ['page:M2', 'page:', HOME_TAB, 'exit'])
})

test('#3132 回到詳情後再點另一位：記錄不累積', async () => {
  const p = phone()
  await jumpFrom(p, 'me')
  const depth = p.at()
  p.press()
  await p.tap(() => p.openDeviceBuddy('M2/p2'))
  assert.equal(p.at(), depth)
  assert.equal(p.press(), 'page:M2')
})

test('#3132 跳轉後改從名單開對話：鋪的那幾筆一次退到最底層，返回照舊', async () => {
  const p = phone()
  await jumpFrom(p, 'me')
  p.tap(() => p.fourthNav.goTab('list'))
  p.tap(() => p.openChat('M2/p2'))
  assert.deepEqual([p.nav.tab, p.at(), p.fourthNav.busy()], [HOME_TAB, 0, false])
})
