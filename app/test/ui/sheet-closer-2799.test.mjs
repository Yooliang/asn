// #2799 手機底部抽屜的收起：用量抽屜（真的 use-usage-sheet.mjs）與它們共用的 createSheetCloser（離線名單那一份用的就是它，名單頁面本身掛不起來，所以直接測 createSheetCloser）。
// 掛真的用量抽屜＋真的導覽（createMobileNav，假的瀏覽記錄、返回鍵要手動放行 popstate）；窗格只給最小的假物件（usageV），畫面沒有變，所以不掛 ChatPane、也不看標記。
// 導覽忙：抽屜開著時真導覽進不了忙（goTab／openChat／openPage 遇到 nav.sheet 都直接不動），所以「抽屜已開著、這時導覽忙」只能手動撥（hold／release，原因同 urls-sheet-back-2738.test.mjs）。
// 下面的 makeRig 是那支測試同名函式的精簡版（那份是檔內函式、沒有共用出口）。多個連結抽屜（use-urls-sheet.mjs）先寫了同一套，自己的守門在 urls-sheet-back-2738.test.mjs。
// 真機返回鍵不在這裡驗；真瀏覽器的 history.back 在冒煙探測。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { chatNav, initialNav, offlineNav, usageNav } from '../../ui/lib/mobile/mobile.mjs'
import { createMobileNav } from '../../ui/lib/mobile/mobile-nav.mjs'

// 用量抽屜 composable 與共用收起函式用全域 Vue：掛著一個探針，整個檔案都有 globalThis.Vue（最後卸載）
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const V = probe.Vue
const { createSheetCloser, SHEET_CLOSE_WAITS } = await import('../../ui/lib/mobile/sheet-closer.mjs')
const { useUsageSheet } = await import('../../ui/pages/m/use-usage-sheet.mjs')
after(() => { delete globalThis.history; probe.unmount() })

const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await V.nextTick() } }
const F = (o = {}) => ({ id: 'M2/p1', nick: '小乙', room: false, ...o })

// 假的瀏覽記錄＋真的導覽：back() 先排進佇列，flush() 才算 popstate 回來（跟瀏覽器一樣非同步）。
// hold() 開始忙、release() 結束並叫醒等著的人（跟 whenSettled 的約定一樣）；waits＝一共問過幾次 whenSettled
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

// 在對話裡掛上真的用量抽屜（使用者按用量列＝openUsage；按關閉鈕＝closeUsage）
function mountUsage() {
  const R = makeRig()
  const friend = V.ref(F())
  const chatPaneEl = V.ref({ usageV: { rows: [] }, usageSinceReset() {} })
  const sheet = useUsageSheet({ chatFriend: friend, chatPaneEl, nav: R.nav, go: R.go, fourthNav: R.fourthNav, usageBar: V.ref(true), opsTransport: { partnerUsageSince: async () => ({}) } })
  return { R, friend, sheet }
}
const noGhost = (R, sheet) => assert.equal(R.stack().filter(s => s.sheet === sheet).length, 0, '沒有殘留的抽屜記錄')

test('① 用量抽屜開著、換了對象時導覽剛好忙：先不動，忙完補收，記錄回到對話那一筆、不留幽靈記錄', async () => {
  const { R, friend, sheet } = mountUsage()
  sheet.openUsage()
  assert.deepEqual([R.nav.tab, R.nav.sheet, R.nav.chat], ['chats', 'usage', true]); assert.equal(R.depth(), 2, '開抽屜＝多推一筆記錄')
  R.hold(); friend.value = F({ id: 'M2/p2', nick: '小丙' }); await settle()
  assert.equal(R.nav.sheet, 'usage', '忙的時候收不掉'); assert.equal(R.pending(), 0, '忙的時候沒有叫退'); assert.equal(R.waits(), 1, '掛了一次等導覽結束')
  assert.equal(sheet.closeUsage(), false, '忙的時候按關閉也不動作'); assert.equal(R.pending(), 0)
  R.release(); await settle()
  assert.equal(R.pending(), 1, '忙完補收：叫了退一筆')
  R.flush(); await settle()
  assert.deepEqual([R.nav.tab, R.nav.sheet, R.nav.chat], ['chats', '', true], '回到對話那一筆（還在對話裡）'); assert.equal(R.depth(), 1); noGhost(R, 'usage')
})

test('② 用量抽屜按了關閉、記錄還沒退完時又換了對象：只退一筆，人還在對話裡；連按關閉也只退一筆；收完可以再開再關', async () => {
  const { R, friend, sheet } = mountUsage()
  sheet.openUsage(); assert.equal(R.depth(), 2)
  assert.equal(sheet.closeUsage(), true, '按關閉：真的叫了退'); assert.equal(R.pending(), 1, '返回是非同步的：叫了退、記錄還沒退完')
  assert.equal(sheet.closeUsage(), false, '已經在收，再按不動作'); assert.equal(R.pending(), 1)
  friend.value = F({ id: 'M2/p2', nick: '小丙' }); await settle()   // popstate 還沒回來，換對象的自動收起又來了
  assert.equal(R.pending(), 1, '自動收起看到已經在收，不再退一次（否則會把人退出對話）')
  R.flush(); await settle()
  assert.equal(R.depth(), 1, '記錄只退了一筆，停在對話'); assert.equal(R.nav.chat, true, '沒有退到對話清單'); assert.equal(R.nav.sheet, ''); noGhost(R, 'usage')
  sheet.openUsage(); assert.equal(R.depth(), 2, '收完可以再開'); assert.equal(sheet.closeUsage(), true, '收完之後的已在收旗標有清掉，關閉又能叫退')
  R.flush(); await settle(); assert.equal(R.depth(), 1)
})

test('③ 補收前抽屜被合法重新打開（開給新對象）：等完再判斷一次，新開的不被誤收', async () => {
  const { R, friend, sheet } = mountUsage()
  sheet.openUsage(); R.hold(); friend.value = F({ id: 'M2/p2', nick: '小丙' }); await settle()
  assert.equal(R.waits(), 1, '換了對象、導覽忙：掛了一次等導覽結束'); assert.equal(R.nav.sheet, 'usage')
  R.press(); await settle(); assert.equal(R.nav.sheet, ''); assert.equal(R.depth(), 1, '本人按返回鍵先把那一筆退掉了')
  R.release(); sheet.openUsage(); await settle()   // 忙完的同一刻，本人替新對象又開了抽屜
  assert.equal(R.waits(), 1, '等待結束後判斷：新開的抽屜不過時，不再掛第二次')
  assert.equal(R.nav.sheet, 'usage', '新開的抽屜沒被補收誤收'); assert.equal(R.pending(), 0); assert.equal(R.depth(), 2)
  assert.equal(sheet.closeUsage(), true); R.flush(); await settle(); assert.equal(R.depth(), 1); noGhost(R, 'usage')
})

test('④ 還是同一位、但用量變成不可用（對話變成群組）：抽屜收起', async () => {
  const { R, friend, sheet } = mountUsage()
  sheet.openUsage(); friend.value = F({ room: true }); await settle()   // 代號沒變，只有「用量可用」變了
  assert.equal(sheet.usageAvailable.value, false); assert.equal(R.pending(), 1, '用量不可用也自動收起')
  R.flush(); await settle(); assert.equal(R.depth(), 1); assert.equal(R.nav.chat, true); noGhost(R, 'usage')
})

test('⑧ 抽屜不是按鈕開的（瀏覽記錄前進、重整後還原的那一筆）：照樣記下當時的對象，換了對象就收起', async () => {
  const { R, friend, sheet } = mountUsage()
  R.go(usageNav()); await settle()   // 不經 openUsage，直接讓 nav.sheet 變成 'usage'
  assert.equal(R.nav.sheet, 'usage'); assert.equal(R.depth(), 2)
  friend.value = F({ id: 'M2/p2', nick: '小丙' }); await settle()
  assert.equal(R.pending(), 1, '換了對象就收，不管抽屜是怎麼開出來的（以前「換對象就收」對每條路徑都成立）')
  R.flush(); await settle(); assert.equal(R.depth(), 1); assert.equal(R.nav.chat, true); noGhost(R, 'usage')
  assert.equal(sheet.closeUsage(), false, '收完了，沒有開著的抽屜')
})

// 共用函式直接測（離線名單用 sheet: 'offline'；名單頁面掛不起來，行為都在 createSheetCloser 裡）。來源有沒有了用旗標切；觸發自動收起的 watch 跟呼叫端一樣接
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
