import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createNarrowBack, NARROW_CHAT, NARROW_TAB_MARK, PHONE_HOLD_MARK } from '../../ui/lib/roster/narrow-back.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { createHangUpOnBack } from '../../ui/lib/mobile/phone-call.mjs'
import { pageTabs } from '../../ui/lib/roster/dims.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function fakeHistory() {
  const stack = [null]
  const queue = []
  let at = 0, pop = () => {}
  const go = n => {
    queue.push(() => {
      const to = at + n
      if (to < 0 || to >= stack.length) return
      at = to
      pop(stack[at])
    })
  }
  return {
    get state() { return stack[at] },
    get depth() { return at },
    pushState: s => { stack.splice(at + 1, stack.length, s); at++ },
    replaceState: s => { stack[at] = s },
    back: () => go(-1),
    forward: () => go(1),
    go,
    onPop: f => { pop = f },
    flush() { while (queue.length) queue.shift()() },
  }
}

function rig({ narrow = true, phone = true } = {}) {
  const history = fakeHistory()
  const env = { narrow, showList: false, sheet: '', tab: 'partners', wentHome: 0 }
  const fourthSt = narrowFourthState()
  let fourth = null
  const back = createNarrowBack({
    history, isNarrow: () => env.narrow, column: () => (env.narrow ? (env.showList ? 'list' : 'chat') : ''), hasChat: () => true,
    showList: () => { env.showList = true }, showChat: () => { env.showList = false }, setSheet: s => { env.sheet = s }, phone: () => phone,
    releaseFourth: () => fourth.release(),
  })
  fourth = createNarrowFourth({ history, st: fourthSt, isNarrow: () => env.narrow, column: () => (env.narrow ? (env.showList ? 'list' : 'chat') : ''), showList: () => { env.showList = true }, phone: () => phone })
  back.useTabs({ top: () => env.tab, goHome: () => { env.wentHome++; env.tab = 'partners' }, others: { busy: () => false, whenSettled: async () => {} } })
  const blocked = () => env.sheet !== '' || back.busy()
  const hangUp = () => createHangUpOnBack({ history, blocked, ensureRecord: () => back.hold(), restores: () => env.narrow })
  const call = hangUp()
  const key = hangUp()
  history.onPop(state => {
    if (key.swallow()) return
    if (call.swallow()) return
    back.onPop(state)
    fourth.onPop(state)
  })
  const rotate = to => { env.narrow = to; if (to) env.showList = false; back.relayout(); history.flush() }
  const press = () => { history.back(); history.flush() }
  const startCall = () => {
    const seen = { hung: 0 }
    seen.end = call.hold(() => { seen.hung++; seen.end() })
    history.flush()
    return seen
  }
  return { history, env, back, fourth, fourthSt, call, key, rotate, press, startCall }
}

test('#3186 手機轉寬：窄版的對話欄記錄收掉，按返回不會白按一下', () => {
  const r = rig()
  r.back.enter()
  assert.equal(r.history.depth, 1)
  r.rotate(false)
  assert.equal(r.history.depth, 0)
  assert.equal(r.back.pushed(), false)
})

test('#3186 手機轉寬：跳到別人對話的兩筆記錄一起收掉', () => {
  const r = rig()
  r.back.enter()
  assert.equal(r.back.jump('a', 'b'), true)
  assert.equal(r.history.depth, 2)
  r.rotate(false)
  assert.equal(r.history.depth, 0)
  assert.equal(r.back.jumped(), null)
})

test('#3186 手機轉回窄：停在對話欄就補回記錄，按返回回名單', () => {
  const r = rig()
  r.back.enter()
  r.rotate(false)
  r.rotate(true)
  assert.equal(r.history.depth, 1)
  assert.equal(r.history.state.asnNarrow, NARROW_CHAT)
  r.press()
  assert.equal(r.env.showList, true)
  assert.equal(r.history.depth, 0)
})

test('#3186 手機轉寬時抽屜開著：返回先收抽屜，壓在下面的欄位記錄跟著收掉', () => {
  const r = rig()
  r.back.enter()
  r.back.pushSheet('usage')
  r.rotate(false)
  assert.equal(r.history.depth, 2)
  r.press()
  assert.equal(r.env.sheet, '')
  assert.equal(r.history.depth, 0)
  assert.equal(r.env.showList, false)
})

test('#3186 手機寬版開著抽屜時轉窄：收掉抽屜後補回對話欄記錄', () => {
  const r = rig({ narrow: false })
  r.back.pushSheet('usage')
  r.rotate(true)
  r.press()
  assert.equal(r.env.sheet, '')
  assert.equal(r.history.state.asnNarrow, NARROW_CHAT)
  assert.equal(r.history.depth, 1)
})

test('#3186 手機轉寬：「設定」分頁的返回記錄收掉，停在原分頁不跳回夥伴', () => {
  const r = rig()
  r.env.showList = true
  r.env.tab = 'settings'
  r.back.syncTab()
  assert.equal(r.history.state[NARROW_TAB_MARK], true)
  r.rotate(false)
  assert.equal(r.history.depth, 0)
  assert.equal(r.env.wentHome, 0)
  assert.equal(r.env.tab, 'settings')
})

test('#3186 手機轉寬：第四欄頁面的記錄收掉，不把頁面推回去，也記得剛才那一頁', () => {
  const r = rig()
  r.env.showList = true
  assert.equal(r.fourth.open({ kind: 'acct', tab: 'devices' }), true)
  assert.ok(r.history.depth > 0)
  r.rotate(false)
  assert.equal(r.history.depth, 0)
  assert.equal(r.fourthSt.viewing, false)
  assert.ok(r.fourthSt.fourth)
})

test('#3186 通話中轉寬：返回＝掛斷，之後不留按了沒反應的一筆', () => {
  const r = rig()
  r.back.enter()
  const c = r.startCall()
  r.rotate(false)
  assert.equal(r.history.depth, 1)
  assert.equal(r.history.state[PHONE_HOLD_MARK], true)
  r.press()
  assert.equal(c.hung, 1)
  assert.equal(r.history.depth, 0)
  assert.equal(r.back.pushed(), false)
})

test('#3186 寬版通話中轉窄再按鈕掛斷：人留在對話，不被踢回名單', () => {
  const r = rig({ narrow: false })
  const c = r.startCall()
  r.rotate(true)
  assert.equal(r.history.depth, 1)
  c.end()
  r.history.flush()
  assert.equal(r.env.showList, false)
  assert.equal(r.history.state.asnNarrow, NARROW_CHAT)
})

test('#3186 寬版通話中同時掛著金鑰：返回先問金鑰，通話那一筆還在', () => {
  const r = rig({ narrow: false })
  const c = r.startCall()
  let asked = 0
  const offKey = r.key.hold(() => { asked++; offKey() })
  assert.equal(r.history.depth, 1)
  r.press()
  assert.equal(asked, 1)
  assert.equal(c.hung, 0)
  assert.equal(r.history.depth, 1)
  r.press()
  assert.equal(c.hung, 1)
  assert.equal(r.history.depth, 0)
})

test('#3186 寬版金鑰先收掉、通話還在：返回仍是掛斷', () => {
  const r = rig({ narrow: false })
  const c = r.startCall()
  const offKey = r.key.hold(() => {})
  offKey()
  r.history.flush()
  assert.equal(r.history.depth, 1)
  r.press()
  assert.equal(c.hung, 1)
})

test('#3186 電腦拉寬視窗：不動返回記錄', () => {
  const r = rig({ phone: false })
  r.back.enter()
  r.rotate(false)
  assert.equal(r.history.depth, 1)
})

const F = (id, node) => ({ id, node, device: node, status: 'online', unread: 0, archived: false, kind: 'pc', engine: 'claude' })
const tabKeys = (friends, extra = {}) => pageTabs(friends, 'device', { selfNode: 'P', nodeOrder: ['P', 'A'], ...extra }).all.map(t => t.key)

test('#3186 寬版手機：自己那台沒有夥伴就不列頁籤；有夥伴、只剩自己、或沒要求時照列', () => {
  const others = [F('partner-a', 'A')]
  assert.deepEqual(tabKeys(others), ['P', 'A'])
  assert.deepEqual(tabKeys(others, { hideEmptySelf: true }), ['A'])
  assert.deepEqual(tabKeys([F('partner-p', 'P'), ...others], { hideEmptySelf: true }), ['P', 'A'])
  assert.deepEqual(tabKeys([], { hideEmptySelf: true, nodeOrder: ['P'] }), ['P'])
  const status = pageTabs(others, 'status', { selfNode: 'P', hideEmptySelf: true }).all.map(t => t.key)
  assert.deepEqual(status, pageTabs(others, 'status', { selfNode: 'P' }).all.map(t => t.key))
})

test('#3186 守門：只有手機的寬版要求不列本機頁籤，窄版照舊', () => {
  assert.equal(capsAndroid.hideOwnDeviceTab, true)
  assert.equal(capsDesktop.hideOwnDeviceTab, false)
  assert.equal(capsWeb.hideOwnDeviceTab, false)
  assert.match(read('../../ui/pages/list/ads-terms.mjs'), /hideEmptySelf: caps\.hideOwnDeviceTab && !isNarrow\(\{ mode: ui\.mode, width: win\.width \}\)/)
})

test('#3186 守門：沒有宣傳內容時「開始」頁不畫輪播與翻頁鈕，改寫一句怎麼開始', () => {
  const html = read('../../ui/pages/list/list.html')
  assert.match(html, /<div class="pane home-pane" v-if="view === 'home' && ads\.length">\s*<div class="hero"/)
  assert.match(html, /<div class="pane home-pane" v-else-if="view === 'home'"><asn-status kind="empty" text="從左邊選一位夥伴開始對話。"><\/asn-status><\/div>/)
})

test('#3186 守門：名單頁的 resize 有叫返回記錄重整，第四欄交給它收', () => {
  const roster = read('../../ui/pages/list/core-roster.mjs')
  assert.match(roster, /releaseFourth: \(\) => narrowFourth\.release\(\),/)
  const root = new URL('../../ui/', import.meta.url)
  const callers = fs.readdirSync(root, { recursive: true }).map(String).filter(n => /\.m?js$/.test(n) && !n.startsWith('vendor'))
    .flatMap(n => (fs.readFileSync(new URL(n.replaceAll('\\', '/'), root), 'utf8').match(/(narrowFourth|fourth)\.release\(/g) ?? []).map(() => n.replaceAll('\\', '/')))
  assert.deepEqual(callers, ['pages/list/core-roster.mjs'], '不問就收第四欄只給版面寬窄切換用，別處要走 leave')
  assert.ok(roster.indexOf("onDesktopResize({ win, pane, mode: ui.mode }, viewWidth())") < roster.indexOf("window.addEventListener('resize', () => narrowBack.relayout())"), '寬度先更新，再重整返回記錄')
})
