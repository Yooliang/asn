// #2737／#2738 手機看遠端終端：按鍵區網址長鈕的「多個連結」抽屜，開著是一筆瀏覽記錄、系統返回鍵只關抽屜（照用量條 #2708 的做法）。
// 真的掛載：真的 ChatPane（按鍵區與 urlRow 是它算的）＋真的 use-urls-sheet.mjs＋真的導覽（createMobileNav，假的瀏覽記錄、返回鍵要手動放行 popstate）＋
// m.html 裡真的抽屜標記（從原文切下來當樣板，不另抄一份）。開網址走主機接縫（假的 invoke 收 open_link），不開真瀏覽器。
// 導覽忙（正在退記錄、等 popstate）時的行為見 ⑦、⑧：忙是手動撥的（makeRig 的 hold／release，原因寫在那裡），其餘都是真的導覽。
// 真機（Android 系統返回鍵、手勢返回）不在這裡驗；真瀏覽器的 history.back 在冒煙探測 termKeys。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { chatNav, initialNav, opsNav, urlsNav } from '../../ui/lib/mobile/mobile.mjs'
import { createMobileNav } from '../../ui/lib/mobile/mobile-nav.mjs'
import { makeHost, setHost, host as originalHost } from '../../ui/lib/core/host.mjs'

// ChatPane 與 use-urls-sheet 的模組在載入時不碰 Vue，但元件編譯與 composable 執行時要有全域 Vue：先借一次掛載的環境載入
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { useUrlsSheet, URLS_TEXT, AUTO_CLOSE_WAITS } = await import('../../ui/pages/m/use-urls-sheet.mjs')
const { CONFIRM_NO_DEFAULT } = await import('../../ui/lib/core/ui-kit.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const A = 'https://claude.ai/oauth/authorize?code=true&state=s'
const B = 'https://platform.claude.com/code/session_01AbCdEf'
const C = 'https://console.anthropic.com/settings/keys'
const screen = (...urls) => ({ text: urls.map((u, i) => `步驟 ${i + 1}\r\n  ${u}\r\n`).join('\r\n'), cols: 200 })
const PID = n => 'p_' + String(n).repeat(20)
const F = (o = {}) => ({ id: 'M2/p1', node: 'M2', agent: 'a', nick: '小乙', engine: 'claude', status: 'idle', partnerId: PID('a'), device: '家用機', ...o })

// m.html 裡網址清單抽屜的原文標記（到下一個抽屜的註解為止）；樣板拿它，抽屜標記改了這裡跟著變
const html = read('ui/pages/m/m.html')
const DRAWER = (() => { const i = html.indexOf(`<div class="m-ops" v-if="nav.sheet === 'urls' && urlsSheetView"`); return html.slice(i, html.indexOf('<!-- 重新登入 Claude 的專屬抽屜', i)) })()

// 假的瀏覽記錄＋真的導覽：back() 先排進佇列，flush() 才算 popstate 回來（跟瀏覽器一樣非同步）。
// 導覽的「忙」（pending，正在退記錄、等 popstate）是真導覽的狀態；但真導覽在抽屜開著時進不了忙（goTab／openChat／openPage 遇到 nav.sheet 都直接不動），
// 所以要測「忙的時候發生的事」只能讓忙可以手動撥：hold() 開始忙、release() 結束並叫醒等著的人（跟 whenSettled 的約定一樣）；waits＝一共問過幾次 whenSettled
function makeRig(V) {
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
  const hold = () => { held = true }
  const release = () => { held = false; for (const f of waiters.splice(0)) f() }
  const flush = () => { while (queue.length) { const d = queue.shift(); const to = Math.max(0, Math.min(entries.length - 1, idx + d)); if (to === idx) continue; idx = to; fourthNav.onPop(structuredClone(entries[idx].state)) } }
  fourthNav.go(chatNav())   // 進到一則對話
  return { nav, fourthNav, go: fourthNav.go, history, flush, hold, release, waits: () => waits, pending: () => queue.length, press: () => { history.back(); flush() }, depth: () => idx, stack: () => entries.slice(0, idx + 1).map(e => e.state) }
}

// 外殼：跟 m.js 接法一樣——窗格用 ref 拿、@urls-open 接 openUrls、抽屜用 m.html 原文標記
let R = null, paneRef = null, sheet = null
const Host = {
  components: { ChatPane },
  props: ['friend'],
  setup(props) {
    const V = globalThis.Vue
    const chatPaneEl = V.ref(null); paneRef = chatPaneEl
    const chatFriend = V.computed(() => props.friend)
    sheet = useUrlsSheet({ chatFriend, chatPaneEl, nav: R.nav, go: R.go, fourthNav: R.fourthNav })
    const hub = { subscribe: () => () => {}, readyFor: async () => {}, emit() {} }
    const remoteViewApi = { available: async () => true, start: async () => ({ id: 'rv1', expires_s: 9999 }), stop: async () => {}, pause: async () => {} }
    return { chatPaneEl, nav: R.nav, remoteViewApi, hub, ...sheet }
  },
  template: `<div class="host"><chat-pane ref="chatPaneEl" :friend="friend" :log="[]" :no-bar="true" self-node="M1" :remote-view-api="remoteViewApi" :event-hub="hub" :view-active="true" @urls-open="openUrls"></chat-pane>${DRAWER}</div>`,
}

// 掛載一個「在對話頁、看著遠端終端、畫面上有 urls」的手機頁；回 { m, props, R, opens }
async function setup(...urls) {
  const opens = []
  setHost(makeHost({ core: { invoke: async (cmd, args) => { if (cmd === 'open_link') opens.push(args.url) } } }))
  globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} }   // 假 xterm：真的載入器在測試環境載不到
  const V = probe.Vue
  R = makeRig(V)
  Object.defineProperty(globalThis, 'history', { value: R.history, configurable: true, writable: true })
  let props
  const m = mountComponent(Host, V2 => (props = V2.reactive({ friend: F() })))
  await settle(m)
  paneRef.value.remoteOn = true; await settle(m)
  paneRef.value.onRemoteScreen(screen(...urls)); await settle(m)
  const end = () => { m.unmount(); delete globalThis.history; delete globalThis.Terminal; setHost(originalHost) }
  return { m, props, R, opens, end }
}
const rows = m => m.findAll('.m-ops-item')
const drawer = m => m.find('.m-ops')
const tapLong = async m => { await m.trigger(m.find('.m-term-login'), 'click'); await settle(m) }
const press = async (t) => { t.R.press(); await settle(t.m) }

test('樣板：抽屜標記取自 m.html（標題、完整網址一列一個、取消用共用的 CONFIRM_NO_DEFAULT），沒有新增 class', () => {
  assert.ok(DRAWER.length > 200 && DRAWER.includes('urlsSheetView.items'), '抽屜標記有取到')
  assert.equal(URLS_TEXT.cancel, CONFIRM_NO_DEFAULT); assert.equal(URLS_TEXT.cancel, '取消'); assert.equal(URLS_TEXT.title, '要開哪個連結？')
  assert.deepEqual(urlsNav(), { tab: 'chats', sheet: 'urls', chat: true })
})

test('① 看遠端終端、畫面上有兩個以上網址：按長鈕開抽屜＝導覽進到 urls、瀏覽記錄多一筆；抽屜裡一列一個網址、有取消', async () => {
  const t = await setup(A, B, C)
  try {
    const { m, R } = t
    assert.equal(paneRef.value.keyRowShown, true); assert.equal(paneRef.value.urlRow.kind, 'many'); assert.equal(paneRef.value.urlRow.count, 3)
    assert.equal(drawer(m), null, '還沒按之前抽屜沒開'); assert.equal(R.depth(), 1)
    await tapLong(m)
    assert.deepEqual([R.nav.tab, R.nav.sheet, R.nav.chat], ['chats', 'urls', true]); assert.equal(R.depth(), 2, '開抽屜＝多推一筆記錄')
    assert.deepEqual(R.stack().at(-1), urlsNav(), '那一筆記錄是網址清單層')
    assert.ok(drawer(m), '抽屜升起')
    assert.equal(m.find('.m-ops-h').textContent, '要開哪個連結？')
    assert.deepEqual(rows(m).map(r => r.textContent), ['claude.ai/oauth/authorize', 'platform.claude.com/code/session_01AbCdEf', 'console.anthropic.com/settings/keys'], '一列一個網址（完整網域加路徑、問號後面不顯示）')
    assert.equal(m.find('.m-ops-cancel').textContent, '取消')
    assert.deepEqual(t.opens, [], '開抽屜不會開網址')
  } finally { t.end() }
})

test('② 返回鍵：只關抽屜、記錄退一筆、還在同一個對話；③ 再按一次返回鍵才離開對話', async () => {
  const t = await setup(A, B)
  try {
    const { m, R } = t
    await tapLong(m); assert.equal(R.depth(), 2)
    R.history.back(); assert.equal(R.pending(), 1, '返回鍵是非同步的：叫了退，記錄還沒退完'); assert.ok(R.nav.sheet === 'urls')
    R.flush(); await settle(m)
    assert.equal(drawer(m), null, '抽屜收起'); assert.deepEqual([R.nav.tab, R.nav.sheet, R.nav.chat], ['chats', '', true], '回到對話頁（沒有離開對話）'); assert.equal(R.depth(), 1)
    assert.ok(m.find('.m-term-keys'), '按鍵區還在'); assert.deepEqual(t.opens, [], '沒有開任何網址')
    await press(t)
    assert.equal(R.nav.chat, false, '第二次返回鍵才離開對話（回對話清單）'); assert.equal(R.depth(), 0)
    // 離開對話後重新進來再開：照樣只多一筆記錄、一次返回就收乾淨，沒有殘留（nav.sheet 回到空的）
    R.go(chatNav()); await settle(m)
    assert.equal(R.nav.chat, true); assert.equal(R.nav.sheet, ''); assert.equal(R.depth(), 1)
    await tapLong(m)
    assert.equal(R.nav.sheet, 'urls'); assert.equal(R.depth(), 2, '重新進來再開：記錄只多一筆'); assert.equal(R.stack().filter(s => s.sheet === 'urls').length, 1); assert.ok(drawer(m), '抽屜升起')
    await press(t)
    assert.equal(drawer(m), null); assert.deepEqual([R.nav.tab, R.nav.sheet, R.nav.chat], ['chats', '', true], '一次返回就收起、還在同一個對話'); assert.equal(R.depth(), 1)
    assert.equal(R.stack().filter(s => s.sheet === 'urls').length, 0, '沒有殘留的網址清單記錄')
  } finally { t.end() }
})

test('④ 點某一列：抽屜收起、記錄只退一筆、網址只開一次且就是那一個；連點同一列或另一列也不會多退、多開', async () => {
  const t = await setup(A, B, C)
  try {
    const { m, R } = t
    await tapLong(m)
    await m.trigger(rows(m)[1], 'click')
    assert.deepEqual(t.opens, [B], '點下去當下就開了那一個網址（不等記錄退完，也不漏開）')
    assert.equal(R.pending(), 1, '叫了退一筆')
    await m.trigger(rows(m)[1], 'click'); await m.trigger(rows(m)[2], 'click')   // 記錄還沒退完時又點（連點）
    assert.deepEqual(t.opens, [B], '連點不會多開'); assert.equal(R.pending(), 1, '連點不會多叫一次退（否則會把人退出對話）')
    R.flush(); await settle(m)
    assert.equal(drawer(m), null); assert.deepEqual([R.nav.sheet, R.nav.chat], ['', true], '收起之後還在同一個對話'); assert.equal(R.depth(), 1, '記錄只退了一筆')
    assert.deepEqual(t.opens, [B], '退完之後網址仍只開過一次')
    // 收起後可以再開、再點另一列
    await tapLong(m); assert.equal(R.depth(), 2); await m.trigger(rows(m)[0], 'click'); R.flush(); await settle(m)
    assert.deepEqual(t.opens, [B, A], '第二輪點第一列開的是第一個網址'); assert.equal(R.depth(), 1)
  } finally { t.end() }
})

test('⑤ 點遮罩（抽屜外面）或取消鈕：抽屜收起、記錄退一筆、不開任何網址；點抽屜裡面不算點遮罩', async () => {
  for (const how of ['遮罩', '取消鈕']) {
    const t = await setup(A, B)
    try {
      const { m, R } = t
      await tapLong(m); assert.equal(R.depth(), 2)
      if (how === '遮罩') { await m.trigger(m.find('.m-ops-panel'), 'click'); assert.equal(R.pending(), 0, '點到抽屜裡面不會收起'); assert.ok(drawer(m)); await m.trigger(drawer(m), 'click') }
      else await m.trigger(m.find('.m-ops-cancel'), 'click')
      assert.equal(R.pending(), 1, how + '：叫了退一筆')
      R.flush(); await settle(m)
      assert.equal(drawer(m), null, how); assert.deepEqual([R.nav.sheet, R.nav.chat], ['', true]); assert.equal(R.depth(), 1); assert.deepEqual(t.opens, [], how + '：不開網址')
      // 遮罩點兩下、取消鈕點兩下（記錄還沒退完）也只退一筆
    } finally { t.end() }
  }
  const t = await setup(A, B)
  try {
    await tapLong(t.m); await t.m.trigger(t.m.find('.m-ops-cancel'), 'click'); await t.m.trigger(drawer(t.m), 'click'); await t.m.trigger(t.m.find('.m-ops-cancel'), 'click')
    assert.equal(t.R.pending(), 1, '連點取消與遮罩只叫一次退'); t.R.flush(); await settle(t.m)
    assert.equal(t.R.depth(), 1); assert.equal(t.R.nav.chat, true)
  } finally { t.end() }
})

test('⑥ 抽屜開著時：網址變成不到兩個、換了對話對象、遠端畫面結束（按鍵區收起）→ 自動收起（退一筆記錄），不開網址', async () => {
  // 網址變少
  let t = await setup(A, B, C)
  try {
    await tapLong(t.m); assert.equal(t.R.depth(), 2)
    paneRef.value.onRemoteScreen(screen(A)); await settle(t.m)   // 剩一個（長鈕變成直接開）
    assert.equal(paneRef.value.urlRow.kind, 'one'); assert.equal(t.R.pending(), 1, '自動叫了退一筆')
    t.R.flush(); await settle(t.m)
    assert.equal(drawer(t.m), null); assert.deepEqual([t.R.nav.sheet, t.R.nav.chat], ['', true]); assert.equal(t.R.depth(), 1); assert.deepEqual(t.opens, [])
  } finally { t.end() }
  // 畫面上網址都沒了
  t = await setup(A, B)
  try {
    await tapLong(t.m); paneRef.value.onRemoteScreen({ text: '登入完成\r\n', cols: 200 }); await settle(t.m)
    assert.equal(t.R.pending(), 1); t.R.flush(); await settle(t.m); assert.equal(drawer(t.m), null); assert.equal(t.R.depth(), 1)
  } finally { t.end() }
  // 換了對話對象
  t = await setup(A, B)
  try {
    await tapLong(t.m); t.props.friend = F({ id: 'M2/p2', partnerId: PID('b'), nick: '小丙' }); await settle(t.m)
    assert.equal(t.R.pending(), 1, '換了夥伴自動叫了退一筆'); t.R.flush(); await settle(t.m)
    assert.equal(drawer(t.m), null); assert.equal(t.R.depth(), 1); assert.equal(t.R.nav.chat, true)
  } finally { t.end() }
  // 遠端畫面結束
  t = await setup(A, B)
  try {
    await tapLong(t.m); paneRef.value.remoteOn = false; await settle(t.m)
    assert.equal(paneRef.value.keyRowShown, false); assert.equal(t.R.pending(), 1, '按鍵區收起自動叫了退一筆')
    t.R.flush(); await settle(t.m); assert.equal(drawer(t.m), null); assert.equal(t.R.depth(), 1)
  } finally { t.end() }
})

test('⑦ 抽屜已經開著再叫 openUrls（連點長鈕、事件重複）不會再推記錄；別的浮層開著時、導覽忙時、沒有兩個網址時也不開', async () => {
  let t = await setup(A, B)
  try {
    await tapLong(t.m); assert.equal(t.R.depth(), 2)
    sheet.openUrls(); sheet.openUrls(); await settle(t.m)
    assert.equal(t.R.depth(), 2, '記錄只多一筆'); assert.equal(t.R.stack().filter(s => s.sheet === 'urls').length, 1)
    t.R.press(); await settle(t.m); assert.equal(t.R.depth(), 1, '一次返回就收起，沒有殘留的第二筆')
  } finally { t.end() }
  // 別的浮層開著：不疊上去
  t = await setup(A, B)
  try {
    t.R.go(opsNav()); await settle(t.m); assert.equal(t.R.depth(), 2)
    sheet.openUrls(); await settle(t.m)
    assert.equal(t.R.depth(), 2); assert.equal(t.R.nav.sheet, 'ops')
  } finally { t.end() }
  // 畫面上只有一個網址：長鈕直接開，不開抽屜；強行叫 openUrls 也不開
  t = await setup(A)
  try {
    assert.equal(paneRef.value.urlRow.kind, 'one'); await tapLong(t.m)
    assert.deepEqual(t.opens, [A], '一個網址直接開'); assert.equal(drawer(t.m), null); assert.equal(t.R.depth(), 1, '沒有推記錄')
    sheet.openUrls(); await settle(t.m); assert.equal(t.R.depth(), 1)
  } finally { t.end() }
  // 收起之後可以再開
  t = await setup(A, B)
  try {
    await tapLong(t.m); await press(t); await tapLong(t.m)
    assert.equal(t.R.depth(), 2); assert.ok(drawer(t.m)); await press(t); assert.equal(drawer(t.m), null)
  } finally { t.end() }
  // 導覽忙：長鈕按了不開（不推記錄），忙完再按才開
  t = await setup(A, B)
  try {
    t.R.hold(); await tapLong(t.m)
    assert.equal(t.R.depth(), 1, '忙的時候不推記錄'); assert.equal(t.R.nav.sheet, ''); assert.equal(drawer(t.m), null)
    t.R.release(); await tapLong(t.m)
    assert.equal(t.R.depth(), 2); assert.equal(t.R.nav.sheet, 'urls'); assert.ok(drawer(t.m))
    // 抽屜開著、導覽忙：closeUrls／取消鈕／點某一列都不動作（不叫退、不開網址），抽屜照樣開著；忙完再按才收
    t.R.hold()
    assert.equal(sheet.closeUrls(), false, '忙的時候 closeUrls 回 false')
    await t.m.trigger(t.m.find('.m-ops-cancel'), 'click'); await t.m.trigger(rows(t.m)[0], 'click')
    assert.equal(t.R.pending(), 0, '忙的時候不叫退'); assert.deepEqual(t.opens, [], '沒能收起就不開網址'); assert.ok(drawer(t.m), '抽屜還開著（來源還在，看得見、按得到）')
    t.R.release(); await t.m.trigger(t.m.find('.m-ops-cancel'), 'click')
    assert.equal(t.R.pending(), 1); t.R.flush(); await settle(t.m)
    assert.equal(drawer(t.m), null); assert.equal(t.R.depth(), 1)
  } finally { t.end() }
})

// #2738 一審：抽屜來源消失（網址變少、換對象、按鍵區收起）時恰好導覽忙，closeUrls 不動作，抽屜因為來源沒了早已看不見、沒人會再去點它，
// 那一筆 'urls' 記錄就留成幽靈（要多按一次返回鍵才消）。現在忙的時候等導覽結束再收一次（whenSettled，不輪詢）
test('⑧ 來源消失時導覽剛好忙：忙完補收、不留幽靈記錄；補收前被合法重新打開的不誤收；最多等 AUTO_CLOSE_WAITS 輪', async () => {
  // 網址變少
  let t = await setup(A, B, C)
  try {
    await tapLong(t.m); assert.equal(t.R.depth(), 2)
    t.R.hold(); paneRef.value.onRemoteScreen(screen(A)); await settle(t.m)
    assert.equal(drawer(t.m), null, '來源沒了，抽屜已經看不見'); assert.equal(t.R.nav.sheet, 'urls', '忙的時候收不掉'); assert.equal(t.R.pending(), 0, '忙的時候不叫退')
    assert.equal(t.R.waits(), 1, '掛了一次等導覽結束')
    t.R.release(); await settle(t.m)
    assert.equal(t.R.pending(), 1, '忙完補收：叫了退一筆')
    t.R.flush(); await settle(t.m)
    assert.deepEqual([t.R.nav.sheet, t.R.nav.chat], ['', true], '沒有殘留，還在同一個對話'); assert.equal(t.R.depth(), 1); assert.equal(t.R.stack().filter(s => s.sheet === 'urls').length, 0)
    assert.deepEqual(t.opens, [])
  } finally { t.end() }
  // 遠端畫面結束（按鍵區收起）
  t = await setup(A, B)
  try {
    await tapLong(t.m); t.R.hold(); paneRef.value.remoteOn = false; await settle(t.m)
    assert.equal(paneRef.value.keyRowShown, false); assert.equal(t.R.nav.sheet, 'urls'); assert.equal(t.R.pending(), 0)
    t.R.release(); await settle(t.m); assert.equal(t.R.pending(), 1); t.R.flush(); await settle(t.m)
    assert.equal(t.R.nav.sheet, ''); assert.equal(t.R.depth(), 1)
  } finally { t.end() }
  // 換了對話對象
  t = await setup(A, B)
  try {
    await tapLong(t.m); t.R.hold(); t.props.friend = F({ id: 'M2/p2', partnerId: PID('b'), nick: '小丙' }); await settle(t.m)
    assert.equal(t.R.nav.sheet, 'urls'); assert.equal(t.R.pending(), 0)
    t.R.release(); await settle(t.m); assert.equal(t.R.pending(), 1); t.R.flush(); await settle(t.m)
    assert.equal(t.R.nav.sheet, ''); assert.equal(t.R.depth(), 1); assert.equal(t.R.nav.chat, true)
  } finally { t.end() }
  // 補收前被合法重新打開的不誤收：來源沒了（忙，掛著等）→ 本人按返回鍵退掉那筆 → 來源回來 → 忙完的同一刻本人又開了抽屜
  t = await setup(A, B, C)
  try {
    await tapLong(t.m); t.R.hold(); paneRef.value.onRemoteScreen(screen(A)); await settle(t.m)
    t.R.press(); await settle(t.m); assert.equal(t.R.nav.sheet, ''); assert.equal(t.R.depth(), 1, '返回鍵先把幽靈記錄退掉了')
    paneRef.value.onRemoteScreen(screen(A, B, C)); await settle(t.m)
    t.R.release(); sheet.openUrls(); await settle(t.m)
    assert.equal(t.R.nav.sheet, 'urls', '新開的抽屜沒被補收誤收'); assert.equal(t.R.pending(), 0); assert.equal(t.R.depth(), 2); assert.ok(drawer(t.m))
    await press(t); assert.equal(t.R.depth(), 1); assert.equal(drawer(t.m), null)
  } finally { t.end() }
  // 有上限：一直忙（忙完又馬上忙），只等 AUTO_CLOSE_WAITS 輪，不無限等；用完之後仍收不掉（本人下一次按返回鍵會把它退掉）
  t = await setup(A, B)
  try {
    await tapLong(t.m); t.R.hold(); paneRef.value.onRemoteScreen(screen(A)); await settle(t.m)
    for (let i = 0; i < AUTO_CLOSE_WAITS + 3; i++) { t.R.release(); t.R.hold(); await settle(t.m) }
    assert.equal(t.R.waits(), AUTO_CLOSE_WAITS, '一共只問了 AUTO_CLOSE_WAITS 次'); assert.equal(t.R.pending(), 0); assert.equal(t.R.nav.sheet, 'urls')
    t.R.press(); await settle(t.m); assert.equal(t.R.nav.sheet, ''); assert.equal(t.R.depth(), 1, '本人按一次返回鍵就清乾淨')
  } finally { t.end() }
})

test('接線（讀原文）：m.js 把 nav／go／fourthNav 傳給 use-urls-sheet 並回傳給 m.html；窗格 @urls-open 接 openUrls；返回鍵靠 history.back 退記錄', () => {
  const js = read('ui/pages/m/m.js'), sheetSrc = read('ui/pages/m/use-urls-sheet.mjs')
  assert.match(js, /import \{ useUrlsSheet \} from '\.\/use-urls-sheet\.mjs'/)
  assert.match(js, /useUrlsSheet\(\{ chatFriend, chatPaneEl, nav, go, fourthNav \}\)/)
  assert.match(js, /urlsSheetView, openUrls, closeUrls, pickUrlsRow, URLS_TEXT, avOf,/, '回傳給 m.html')
  const tag = html.slice(html.indexOf('<chat-pane v-if="chatFriend"'), html.indexOf('</chat-pane>', html.indexOf('<chat-pane v-if="chatFriend"')))
  assert.match(tag, /ref="chatPaneEl"/); assert.match(tag, /@usage-open="openUsage" @urls-open="openUrls"/)
  assert.doesNotMatch(html.slice(html.indexOf('<chat-pane v-if="noticeChat"')).split('</chat-pane>')[0], /urls-open/, '通知分頁不看終端，不接')
  assert.match(sheetSrc, /go\(urlsNav\(\)\)/); assert.match(sheetSrc, /history\.back\(\)/)
  assert.match(sheetSrc, /watch\(\[urlsSheetView, \(\) => chatFriend\.value\?\.id\], \(\) => autoClose\(\)\)/, '來源沒了或換了對象都走同一個自動收起')
  assert.match(sheetSrc, /fourthNav\.whenSettled\(\)\.then\(\(\) => autoClose\(left - 1\)\)/, '導覽忙時等導覽結束再收，不用計時輪詢')
  assert.doesNotMatch(sheetSrc, /setTimeout|setInterval/, '補收不靠計時器輪詢')
})
