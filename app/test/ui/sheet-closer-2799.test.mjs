import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { chatNav, initialNav, offlineNav } from '../../ui/lib/mobile/mobile.mjs'
import { createMobileNav } from '../../ui/lib/mobile/mobile-nav.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const V = probe.Vue
const { createSheetCloser, SHEET_CLOSE_WAITS } = await import('../../ui/lib/mobile/sheet-closer.mjs')
after(() => { delete globalThis.history; probe.unmount() })

const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await V.nextTick() } }

function makeRig() {
  const entries = [{ state: initialNav() }]; let idx = 0; const queue = []
  const history = {
    pushState(s) { entries.splice(idx + 1); entries.push({ state: structuredClone(s) }); idx = entries.length - 1 },
    replaceState(s) { entries[idx] = { state: structuredClone(s) } },
    back() { queue.push(-1) },
    go(d) { if (d) queue.push(d) },
  }
  const nav = V.reactive(initialNav()), st = { fourth: null }
  const real = createMobileNav({ history, nav, st })
  let held = false, waits = 0; const waiters = []
  const fourthNav = { ...real, busy: () => held || real.busy(), whenSettled: () => { waits++; if (!held) return real.whenSettled(); return new Promise(r => waiters.push(r)) } }
  const flush = () => { while (queue.length) { const d = queue.shift(); const to = Math.max(0, Math.min(entries.length - 1, idx + d)); if (to === idx) continue; idx = to; fourthNav.onPop(structuredClone(entries[idx].state)) } }
  fourthNav.go(chatNav())   // 進到一則對話
  Object.defineProperty(globalThis, 'history', { value: history, configurable: true, writable: true })
  return {
    nav, fourthNav, go: fourthNav.go, flush, waits: () => waits, pending: () => queue.length, depth: () => idx,
    hold: () => { held = true }, release: () => { held = false; for (const f of waiters.splice(0)) f() },
    press: () => { history.back(); flush() }, stack: () => entries.slice(0, idx + 1).map(e => e.state),
  }
}

const noGhost = (R, sheet) => assert.equal(R.stack().filter(s => s.sheet === sheet).length, 0, '沒有殘留的抽屜記錄')

function mountCloser() {
  const R = makeRig()
  const who = V.ref('M2/p1'), gone = V.ref(false)
  const closer = createSheetCloser({ sheet: 'offline', nav: R.nav, fourthNav: R.fourthNav, who: () => who.value, gone: () => gone.value })
  V.watch([who, gone], () => closer.autoClose())
  const open = () => R.go(offlineNav())
  return { R, who, gone, closer, open }
}

test('⑤ 共用函式（離線名單）：來源消失時導覽忙，忙完補收，不留幽靈記錄；沒開著或在忙時 close 回 false', async () => {
  const { R, gone, closer, open } = mountCloser()
  assert.equal(closer.close(), false, '抽屜沒開著：不動作'); assert.equal(R.pending(), 0)
  open(); assert.equal(R.nav.sheet, 'offline'); assert.equal(R.depth(), 2)
  R.hold(); gone.value = true; await settle()
  assert.equal(R.nav.sheet, 'offline', '忙的時候收不掉'); assert.equal(R.pending(), 0); assert.equal(R.waits(), 1); assert.equal(closer.close(), false, '忙的時候 close 回 false')
  R.release(); await settle()
  assert.equal(R.pending(), 1, '忙完補收'); R.flush(); await settle()
  assert.deepEqual([R.nav.sheet, R.nav.chat], ['', true]); assert.equal(R.depth(), 1); noGhost(R, 'offline')
})

test('⑥ 共用函式：一直忙，最多等 SHEET_CLOSE_WAITS 輪就不再等；本人按一次返回鍵清乾淨', async () => {
  const { R, gone, open } = mountCloser()
  open(); R.hold(); gone.value = true; await settle()
  for (let i = 0; i < SHEET_CLOSE_WAITS + 3; i++) { R.release(); R.hold(); await settle() }   // 忙完又馬上忙
  assert.equal(R.waits(), SHEET_CLOSE_WAITS, '一共只問了 SHEET_CLOSE_WAITS 次'); assert.equal(R.pending(), 0); assert.equal(R.nav.sheet, 'offline')
  R.press(); await settle(); assert.equal(R.nav.sheet, ''); assert.equal(R.depth(), 1)
})

test('⑦ 共用函式：來源連續變動（連續觸發）只掛一條等待；補收只退一筆', async () => {
  const { R, who, gone, closer, open } = mountCloser()
  open(); R.hold(); gone.value = true; await settle()
  for (let i = 2; i <= SHEET_CLOSE_WAITS + 3; i++) { who.value = 'M2/p' + i; await settle() }   // 每一次都過時、都收不掉
  closer.autoClose(); closer.autoClose(); await settle()
  assert.equal(R.waits(), 1, '連續觸發好幾次，等導覽結束只掛一條'); assert.equal(R.pending(), 0)
  R.release(); await settle()
  assert.equal(R.pending(), 1, '忙完補收一次'); assert.equal(R.waits(), 1, '補收之後沒有再多問')
  R.flush(); await settle(); assert.equal(R.depth(), 1); assert.equal(R.nav.chat, true); noGhost(R, 'offline')
})

test('⑨ 共用函式：建構時抽屜就已經開著（重整後還原的那一筆），當時還沒有對象，之後對象出現就收起', async () => {
  const R = makeRig()
  R.go(offlineNav()); await settle()   // 抽屜先開著，共用函式後建立（跟重整後頁面重新載入的順序一樣）
  assert.equal(R.nav.sheet, 'offline'); assert.equal(R.depth(), 2)
  const who = V.ref(''), gone = V.ref(false)   // 當時對話還沒載入，沒有對象
  const closer = createSheetCloser({ sheet: 'offline', nav: R.nav, fourthNav: R.fourthNav, who: () => who.value, gone: () => gone.value })
  V.watch([who, gone], () => closer.autoClose())
  await settle(); assert.equal(R.pending(), 0, '對象還是空的：不動作'); assert.equal(R.nav.sheet, 'offline')
  who.value = 'M2/p1'; await settle()   // 之後對象載入了：這一筆還原的抽屜不是替這位開的，要收
  assert.equal(R.pending(), 1, '建構時就開著的抽屜也記下了「當時沒有對象」，對象出現就收')
  R.flush(); await settle()
  assert.deepEqual([R.nav.sheet, R.nav.chat], ['', true], '回到對話那一筆'); assert.equal(R.depth(), 1); noGhost(R, 'offline')
})

test('⑩ 共用函式：isClosing() 叫了退之後為 true，記錄退完後回 false（群組點成員要跳時靠它判斷名單正在收）', async () => {
  const { R, closer, open } = mountCloser()
  assert.equal(closer.isClosing(), false, '還沒開、沒叫退')
  open(); assert.equal(closer.isClosing(), false, '開著但沒叫退')
  assert.equal(closer.close(), true); assert.equal(R.pending(), 1)
  assert.equal(closer.isClosing(), true, '返回已經叫了、記錄還沒退完')
  R.flush(); await settle()
  assert.equal(R.nav.sheet, ''); assert.equal(closer.isClosing(), false, '記錄退完，旗標清掉；再開再關又能叫退')
  open(); assert.equal(closer.close(), true); assert.equal(closer.isClosing(), true)
  R.flush(); await settle(); assert.equal(closer.isClosing(), false); assert.equal(R.depth(), 1)
})
