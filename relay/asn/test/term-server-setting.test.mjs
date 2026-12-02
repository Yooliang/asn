// 設定頁「夥伴共用同一個終端服務」開關（#868）：文字用使用者的話（不出現技術名詞）、被系統設定固定時反灰、
// 改了還沒生效要提示重開、非 Windows 不顯示；改設定只存檔，不動已開著的夥伴。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { readModule } from './helpers/rs-module.mjs'
import { fileURLToPath } from 'node:url'
import * as Vue from 'vue'
import { renderToString as ssrRender } from 'vue/server-renderer'
// 共用元件的插槽會在輸出裡留下片段標記，比對畫面文字前先拿掉
const renderToString = async app => (await ssrRender(app)).replace(/<!--\[-->|<!--\]-->/g, '')
import { SETTING_OPS, SettingsPanel } from '../ui/lib/settings-panel.mjs'
import { termFetchLine, safeLibName, termFetchMissingLibNote, TERM_FETCH_FAIL_NOTES, TERM_FETCH_FETCHING_NOTE, TERM_FETCH_RETRYABLE, termServerNote, TERM_SERVER_LOCKED_NOTE, TERM_SERVER_OFF_NOTE, TERM_SERVER_ON_NOTE, TERM_SERVER_RESTART_NOTE } from '../ui/lib/term-server-setting.mjs'

const base = () => ({
  closeTo: 'tray', trayOk: true, autostart: { supported: true, on: false, busy: false },
  accounts: { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', trustOwn: false, remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } },
})
const bridge = (o = {}) => ({ enabled: true, running: true, legacy: false, takeoverAllowed: false, remoteLaunch: false, autoResume: true, error: '', busy: false, confirm: false, termServerSupported: true, termServer: true, termServerActive: true, termServerLocked: false, ...o })
const render = async st => {
  globalThis.Vue = Vue
  return renderToString(Vue.createSSRApp({ render: () => Vue.h(SettingsPanel, { st, catKey: 'window' }) }))
}
const ALL_TEXT = [TERM_SERVER_ON_NOTE, TERM_SERVER_OFF_NOTE, TERM_SERVER_RESTART_NOTE, TERM_SERVER_LOCKED_NOTE].join('')

test('說明文字：不出現技術名詞，講清楚關掉會怎樣', () => {
  for (const bad of ['mux', 'MUX', 'WezTerm', 'wezterm', '環境變數', 'ASN_TERM', 'server', '伺服器']) {
    assert.ok(!ALL_TEXT.includes(bad), `給使用者看的字不要出現「${bad}」`)
  }
  assert.ok(TERM_SERVER_OFF_NOTE.includes('各自開一扇視窗') && TERM_SERVER_OFF_NOTE.includes('ASN 重開時夥伴不會繼續留著'), '關掉會怎樣要寫清楚')
  assert.ok(TERM_SERVER_RESTART_NOTE.includes('重開 ASN 後生效') && TERM_SERVER_RESTART_NOTE.includes('已開著的夥伴不會被搬動'), '什麼時候生效、已開著的夥伴怎麼樣')
})

test('說明：一般只講開與關；設定和這次啟動不同才加「重開後生效」', () => {
  const same = termServerNote({ termServer: true, termServerActive: true, termServerLocked: false })
  assert.ok(same.includes(TERM_SERVER_ON_NOTE) && same.includes(TERM_SERVER_OFF_NOTE) && !same.includes('重開 ASN 後生效'))
  const offNow = termServerNote({ termServer: false, termServerActive: true, termServerLocked: false })
  assert.ok(offNow.includes(TERM_SERVER_RESTART_NOTE), '剛關掉、這次還在用：要重開才生效')
  const onNow = termServerNote({ termServer: true, termServerActive: false, termServerLocked: false })
  assert.ok(onNow.includes(TERM_SERVER_RESTART_NOTE), '剛打開、這次沒在用：也要重開才生效')
  const offSame = termServerNote({ termServer: false, termServerActive: false, termServerLocked: false })
  assert.ok(!offSame.includes('重開 ASN 後生效'), '關著而且這次也沒用：沒有待生效的變更')
})

test('被系統設定固定：寫「已由系統設定固定」，不講重開（改了也沒用）', () => {
  const s = termServerNote({ termServer: true, termServerActive: false, termServerLocked: true })
  assert.ok(s.includes(TERM_SERVER_LOCKED_NOTE) && !s.includes('重開 ASN 後生效'))
  assert.equal(termServerNote(null), '')
})

test('畫面：Windows 顯示開關；固定時停用；其他平台不顯示', async () => {
  const on = await render({ ...base(), bridge: bridge() })
  assert.ok(on.includes('夥伴共用同一個終端服務'), on.slice(0, 200))
  assert.ok(/aria-label="夥伴共用同一個終端服務"/.test(on) && !/disabled[^>]*aria-label="夥伴共用同一個終端服務"|aria-label="夥伴共用同一個終端服務"[^>]*disabled/.test(on.replace(/<small[\s\S]*?<\/small>/g, '')), '一般狀態可以按')
  const locked = await render({ ...base(), bridge: bridge({ termServer: false, termServerActive: false, termServerLocked: true }) })
  const box = locked.match(/<input[^>]*aria-label="夥伴共用同一個終端服務"[^>]*>/)?.[0] ?? ''
  assert.ok(box.includes('disabled'), '被系統設定固定：反灰：' + box)
  assert.ok(locked.includes('已由系統設定固定'))
  const other = await render({ ...base(), bridge: bridge({ termServerSupported: false }) })
  assert.ok(!other.includes('夥伴共用同一個終端服務'), '非 Windows 不顯示')
})

test('畫面：忙碌時也停用，避免連按', async () => {
  const html = await render({ ...base(), bridge: bridge({ busy: true }) })
  assert.ok((html.match(/<input[^>]*aria-label="夥伴共用同一個終端服務"[^>]*>/)?.[0] ?? '').includes('disabled'))
})

test('接線：指令在清單裡、樞紐會分派、前端只呼叫存檔的命令', () => {
  assert.ok(SETTING_OPS.includes('bridge-term-server'), 'SETTING_OPS 要有這個指令（樞紐要接得住）')
  const list = fs.readFileSync(new URL('../ui/list.js', import.meta.url), 'utf8')
  assert.ok(list.includes("case 'bridge-term-server': await setBridgeTermServer(value === true); break"))
  assert.ok(list.includes('bridgeApi.setTermServer(on)'))
  assert.ok(fs.readFileSync(new URL('../ui/lib/tauri.mjs', import.meta.url), 'utf8').includes("invoke('bridge_set_term_server', { on })"))
  const rust = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  assert.ok(rust.includes('fn bridge_set_term_server') && rust.includes('bridge_set_term_server, bridge_retry_term_fetch, startup_info'), '命令要註冊')
})

test('守門：改設定只存檔，不動執行中的終端服務（已開著的夥伴不被搬動或關掉）', () => {
  const rust = fs.readFileSync(new URL('../src-tauri/src/bridge/mod.rs', import.meta.url), 'utf8')
  const f = rust.split('pub fn set_term_server(')[1].split('pub fn set_unaddressed_to')[0]
  assert.ok(f.includes('update_settings(') && f.includes('term_server_locked()'), '存檔，而且被固定時拒絕')
  // 只擋明確的服務操作；讀 win_term 的「被固定」旗標是必要的（所以不能擋 term::）
  assert.ok(!/set_use_mux|kill_tree|\.stop\(|stop_if_empty|reclaim|LiveTerms|mux_handle/.test(f), '這個函式不碰執行中的終端服務：' + f)
  const cmd = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8').split('fn bridge_set_term_server(')[1].split('}')[0]
  assert.ok(!/set_use_mux|kill_tree|stop\(/.test(cmd), '命令只存檔')
})

test('背景還有夥伴：關著、重開過、服務裡還有人，要明說人數和怎麼管理；數不出人數也要提示', () => {
  const st = (o = {}) => ({ termServer: false, termServerActive: false, termServerLocked: false, termServerBackground: 0, ...o })
  assert.ok(termServerNote(st({ termServerBackground: 3 })).includes('還有 3 位夥伴在背景跑'), '寫人數')
  assert.ok(termServerNote(st({ termServerBackground: 3 })).includes('請打開這個開關並重開 ASN'), '寫怎麼管理')
  const unknown = termServerNote(st({ termServerBackground: -1 }))
  assert.ok(unknown.includes('還有夥伴在背景跑') && !/\d 位/.test(unknown.replace(/重開 ASN/g, '')), '數不出人數：提示在、不寫數字：' + unknown)
  assert.ok(!termServerNote(st({ termServerBackground: 0 })).includes('沒有在管它們'), '沒有夥伴：不提示')
  assert.ok(!termServerNote(st({ termServerBackground: null })).includes('沒有在管它們'), '沒有這個欄位（舊後端）：不提示')
  // 剛關掉、還沒重開：這次還在管它們，不算背景
  assert.ok(!termServerNote(st({ termServerActive: true, termServerBackground: 3 })).includes('沒有在管它們'))
  // 開著而且這次有在用：一定看得到，不提示
  assert.ok(!termServerNote(st({ termServer: true, termServerActive: true, termServerBackground: 3 })).includes('沒有在管它們'))
  // 固定關著：開關開不了，不能叫人去打開；只說有幾位
  const locked = termServerNote(st({ termServerLocked: true, termServerBackground: 2 }))
  assert.ok(locked.includes('還有 2 位夥伴在背景跑') && !locked.includes('請打開這個開關'), locked)
  for (const bad of ['mux', 'WezTerm', '環境變數', 'ASN_TERM']) assert.ok(!locked.includes(bad) && !unknown.includes(bad))
})

test('守門：背景夥伴人數真的有人去查、真的帶進狀態、畫面真的用它（否則提示永遠不出現，其他測試還是綠）', () => {
  const rust = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  assert.ok(rust.includes('launch::term::start_background_partner_watch(terms.clone())'), '啟動時要開背景查詢')
  const bridge = fs.readFileSync(new URL('../src-tauri/src/bridge/mod.rs', import.meta.url), 'utf8')
  assert.ok(bridge.includes('term_server_background: crate::launch::term::background_partners_cached()'), 'Status 要帶出人數')
  const list = fs.readFileSync(new URL('../ui/list.js', import.meta.url), 'utf8')
  assert.ok(list.includes('termServerBackground: Number.isInteger(s.term_server_background)'), '前端要收這個欄位')
  const term = readModule(fileURLToPath(new URL('../src-tauri/src/launch/term.rs', import.meta.url)))
  const watch = term.split('pub fn start_background_partner_watch(')[1].split(/\r?\n\}\r?\n/)[0]
  assert.ok(watch.includes('terms.use_mux') && watch.includes('background_partners()'), '這次有在管服務就不查；否則查')
  // 起背景執行緒本身會用到 spawn，其餘不能有動服務與夥伴的操作
  assert.ok(!/kill_tree|kill-pane|\.stop\(|stop_if_empty/.test(watch), '只讀，不動服務與夥伴')
})

// ---- Linux 按需取得終端程式（#893）：取得中／失敗的一句話、重試鈕、不洩漏技術細節 ----
const fetchSt = (o = {}) => ({ termServer: true, termServerActive: false, termServerLocked: false, termFetch: '', termFetchKind: '', ...o })

test('取得狀態：每種原因各有一句給使用者的話；沒事、開關關著都不顯示', () => {
  assert.deepEqual(termFetchLine(fetchSt()), { text: '', canRetry: false })
  assert.deepEqual(termFetchLine(fetchSt({ termFetch: 'fetching' })), { text: TERM_FETCH_FETCHING_NOTE, canRetry: false })
  assert.deepEqual(Object.keys(TERM_FETCH_FAIL_NOTES).sort(), ['disk', 'mismatch', 'network', 'other', 'unrunnable', 'unsupported'], '和後端的原因分類一一對應')
  for (const [kind, text] of Object.entries(TERM_FETCH_FAIL_NOTES)) {
    assert.deepEqual(termFetchLine(fetchSt({ termFetch: 'failed', termFetchKind: kind })), { text, canRetry: TERM_FETCH_RETRYABLE.includes(kind) }, kind)
  }
  assert.equal(termFetchLine(fetchSt({ termFetch: 'failed', termFetchKind: 'disk' })).text, '終端程式取得失敗：磁碟空間不夠，請清出空間後按重試。')
  assert.equal(termFetchLine(fetchSt({ termFetch: 'failed', termFetchKind: '沒看過的' })).text, TERM_FETCH_FAIL_NOTES.other, '不認得的分類當其他')
  assert.equal(termFetchLine(fetchSt({ termServer: false, termFetch: 'failed', termFetchKind: 'disk' })).text, '', '開關關著不顯示')
  assert.equal(termFetchLine(null).text, '')
})

test('取得狀態：重試只給重試有機會成功的；不支援、跑不起來的不給', () => {
  for (const kind of ['network', 'disk', 'mismatch', 'other']) assert.equal(termFetchLine(fetchSt({ termFetch: 'failed', termFetchKind: kind })).canRetry, true, kind)
  for (const kind of ['unsupported', 'unrunnable']) assert.equal(termFetchLine(fetchSt({ termFetch: 'failed', termFetchKind: kind })).canRetry, false, kind)
})

test('取得狀態的文字：不出現網址、雜湊、錯誤碼、技術名詞', () => {
  const all = [TERM_FETCH_FETCHING_NOTE, ...Object.values(TERM_FETCH_FAIL_NOTES)].join('')
  for (const bad of ['http', 'github', 'sha', 'SHA', '雜湊', 'mux', 'tar', 'xz', 'statvfs', 'HTTP', '錯誤碼', '.tar', '://']) {
    assert.ok(!all.includes(bad), `給使用者看的字不要出現「${bad}」`)
  }
  assert.ok(!/\d{3}/.test(all), '不出現數字錯誤碼')
})

test('畫面：Linux 找不到 wezterm 但能自動取得時，開關照樣顯示；失敗訊息與重試鈕在開關底下', async () => {
  const failed = await render({ ...base(), bridge: bridge({ termServerSupported: true, termServer: true, termFetch: 'failed', termFetchKind: 'disk' }) })
  assert.ok(failed.includes('夥伴共用同一個終端服務'))
  assert.ok(failed.includes('終端程式取得失敗：磁碟空間不夠，請清出空間後按重試。'), failed.slice(0, 300))
  assert.ok(/<button[^>]*>重試<\/button>/.test(failed), '有重試鈕')
  const busy = await render({ ...base(), bridge: bridge({ termServerSupported: true, termServer: true, termFetch: 'fetching', busy: true }) })
  assert.ok(busy.includes(TERM_FETCH_FETCHING_NOTE) && !busy.includes('>重試<'), '取得中不給重試')
  const unsupported = await render({ ...base(), bridge: bridge({ termServerSupported: true, termServer: true, termFetch: 'failed', termFetchKind: 'unsupported' }) })
  assert.ok(unsupported.includes(TERM_FETCH_FAIL_NOTES.unsupported) && !unsupported.includes('>重試<'))
  const clean = await render({ ...base(), bridge: bridge({ termServerSupported: true, termServer: true }) })
  assert.ok(!clean.includes('終端程式取得') && !clean.includes('>重試<'), 'Windows／沒事時畫面不變')
  const off = await render({ ...base(), bridge: bridge({ termServerSupported: true, termServer: false, termFetch: 'failed', termFetchKind: 'disk' }) })
  assert.ok(!off.includes('終端程式取得失敗'), '開關關著不顯示')
})

test('畫面：重試鈕在忙碌時停用，避免連按', async () => {
  const html = await render({ ...base(), bridge: bridge({ termServerSupported: true, termServer: true, termFetch: 'failed', termFetchKind: 'network', busy: true }) })
  const btn = html.match(/<button[^>]*>重試<\/button>/)?.[0] ?? ''
  assert.ok(btn.includes('disabled'), btn)
})

test('接線：重試指令在清單裡、樞紐會分派、後端命令有註冊；狀態欄位有帶到畫面', () => {
  assert.ok(SETTING_OPS.includes('bridge-term-fetch-retry'))
  const list = fs.readFileSync(new URL('../ui/list.js', import.meta.url), 'utf8')
  assert.ok(list.includes("case 'bridge-term-fetch-retry': await retryBridgeTermFetch(); break"))
  assert.ok(list.includes('bridgeApi.retryTermFetch()'))
  assert.ok(fs.readFileSync(new URL('../ui/lib/tauri.mjs', import.meta.url), 'utf8').includes("invoke('bridge_retry_term_fetch')"))
  assert.ok(list.includes("termFetch: typeof s.term_fetch === 'string'") && list.includes("termFetchKind: typeof s.term_fetch_kind === 'string'"), '後端的狀態欄位要讀進畫面')
  assert.ok(list.includes('termFetch: bridge.termFetch, termFetchKind: bridge.termFetchKind'), '設定頁快照要帶這兩個欄位')
  const rust = fs.readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  const cmd = rust.split('fn bridge_retry_term_fetch(')[1].split('}')[0]
  assert.ok(cmd.includes('retry_term_fetch()') && !/set_use_mux|kill_tree|stop\(/.test(cmd), '命令只在背景重新取得，不碰執行中的終端服務')
  const mod = fs.readFileSync(new URL('../src-tauri/src/bridge/mod.rs', import.meta.url), 'utf8')
  assert.ok(mod.includes('pub term_fetch: String') && mod.includes('pub term_fetch_kind: String'))
})

// ---- 缺少的系統函式庫要點名（#893 第 5 張） ----
test('跑不起來而且知道缺哪個函式庫：點名、可以重試；沒有名稱用原本那句', () => {
  const r = termFetchLine(fetchSt({ termFetch: 'failed', termFetchKind: 'unrunnable', termFetchDetail: 'libssl.so.3' }))
  assert.equal(r.text, '終端程式取得失敗：缺少系統函式庫 libssl.so.3，請用套件管理員安裝後按重試。')
  assert.equal(r.canRetry, true, '裝好函式庫之後重試有機會成功')
  assert.deepEqual(termFetchLine(fetchSt({ termFetch: 'failed', termFetchKind: 'unrunnable', termFetchDetail: '' })), { text: TERM_FETCH_FAIL_NOTES.unrunnable, canRetry: false })
  assert.deepEqual(termFetchLine(fetchSt({ termFetch: 'failed', termFetchKind: 'unrunnable' })), { text: TERM_FETCH_FAIL_NOTES.unrunnable, canRetry: false })
  // 細節只對「跑不起來」有意義，其他分類帶了也不顯示
  assert.equal(termFetchLine(fetchSt({ termFetch: 'failed', termFetchKind: 'disk', termFetchDetail: 'libssl.so.3' })).text, TERM_FETCH_FAIL_NOTES.disk)
  assert.equal(termFetchMissingLibNote('libz.so.1'), '終端程式取得失敗：缺少系統函式庫 libz.so.1，請用套件管理員安裝後按重試。')
})

test('函式庫名稱：前端再過濾一次，怪字、路徑、過長都不能進畫面', () => {
  for (const ok of ['libssl.so.3', 'libz.so.1', 'libstdc++.so.6', 'ld-linux-x86-64.so.2']) assert.equal(safeLibName(ok), ok)
  for (const bad of ['', '/usr/lib/libssl.so.3', 'libssl.so.3 && rm -rf', '<b>x</b>', 'lib\nssl', '-lib', '.so', 'a'.repeat(41), null, undefined, 3, {}]) assert.equal(safeLibName(bad), '', String(bad))
  const evil = termFetchLine(fetchSt({ termFetch: 'failed', termFetchKind: 'unrunnable', termFetchDetail: '<script>alert(1)</script>' }))
  assert.equal(evil.text, TERM_FETCH_FAIL_NOTES.unrunnable, '不合格式就當沒有名稱')
  assert.ok(!evil.text.includes('<script>'))
})

test('畫面：缺函式庫時顯示名稱與重試鈕；名稱裡的特殊字元會被當成沒有', async () => {
  const html = await render({ ...base(), bridge: bridge({ termServerSupported: true, termServer: true, termFetch: 'failed', termFetchKind: 'unrunnable', termFetchDetail: 'libssl.so.3' }) })
  assert.ok(html.includes('缺少系統函式庫 libssl.so.3，請用套件管理員安裝後按重試。'), html.slice(0, 300))
  assert.ok(/<button[^>]*>重試<\/button>/.test(html))
  const evil = await render({ ...base(), bridge: bridge({ termServerSupported: true, termServer: true, termFetch: 'failed', termFetchKind: 'unrunnable', termFetchDetail: 'x"><img src=x>' }) })
  assert.ok(!evil.includes('<img') && !evil.includes('缺少系統函式庫 x'), '怪字不進畫面')
})

test('接線：細節欄位從後端讀進畫面、帶進設定頁快照；後端只放過濾過的名稱', () => {
  const list = fs.readFileSync(new URL('../ui/list.js', import.meta.url), 'utf8')
  assert.ok(list.includes("termFetchDetail: typeof s.term_fetch_detail === 'string'"))
  assert.ok(list.includes('termFetchDetail: bridge.termFetchDetail'))
  const mod = fs.readFileSync(new URL('../src-tauri/src/bridge/mod.rs', import.meta.url), 'utf8')
  assert.ok(mod.includes('pub term_fetch_detail: String') && mod.includes('term_fetch_detail: fetch.detail.clone()'))
})

test('啟動方式會讓夥伴跟著 ASN 一起關閉時：設定頁用人話說明並教怎麼恢復，不出現技術名詞（含三種原因）', async () => {
  const { termServerWhyLine, TERM_SERVER_WHY_HINT } = await import('../ui/lib/term-server-setting.mjs')
  // 原因的三種寫法照抄 Rust 的 mux_after_job（測試守著兩邊一致）
  const rs = fs.readFileSync(new URL('../src-tauri/src/launch/mux.rs', import.meta.url), 'utf8')
  const takes = '這次的啟動方式會讓夥伴跟著 ASN 一起關閉，所以夥伴開在一般視窗'
  const unknown = '查不到這次的啟動方式會不會讓夥伴跟著 ASN 一起關閉，保險起見，夥伴開在一般視窗'
  const more = '。先前開的夥伴還在背景跑，這次切不到前景；用平常的方式重開 ASN 就能接回'
  for (const t of [takes, unknown, more]) assert.ok(rs.includes(t), t)
  for (const why of [takes, unknown, takes + more, unknown + more]) {
    const line = termServerWhyLine({ termServer: true, termServerWhy: why })
    assert.ok(line.startsWith(why), why)
    assert.ok(!/工作群組|旗標|Job|TakesMuxDown|mux/.test(line), line)
    assert.equal(line.includes(TERM_SERVER_WHY_HINT), !why.includes('重開'), '原因已經教了重開就不重複')
    const html = await render({ ...base(), bridge: bridge({ termServer: true, termServerWhy: why }) })
    assert.ok(html.includes(line), '畫面照這一行顯示')
  }
  assert.ok(!TERM_SERVER_WHY_HINT.includes('就會回到'), '不打包票（查不到的情況重開也不一定回得去）')
  // 開關關著、沒有原因：不顯示
  assert.equal(termServerWhyLine({ termServer: false, termServerWhy: takes }), '')
  assert.equal(termServerWhyLine({ termServer: true, termServerWhy: '' }), '')
  assert.ok(!(await render({ ...base(), bridge: bridge({ termServer: false, termServerWhy: takes }) })).includes(takes), '自己關了開關就不講')
  // 接線
  const brs = fs.readFileSync(new URL('../src-tauri/src/bridge/mod.rs', import.meta.url), 'utf8')
  assert.ok(brs.includes('term_server_why: crate::launch::term::mux_off_reason()'))
  const js = fs.readFileSync(new URL('../ui/list.js', import.meta.url), 'utf8')
  assert.ok(js.includes("termServerWhy: typeof s.term_server_why === 'string' ? s.term_server_why : ''") && js.includes('termServerWhy: bridge.termServerWhy'))
})
