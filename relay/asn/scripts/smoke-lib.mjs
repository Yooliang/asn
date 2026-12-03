// 啟動冒煙測試的純邏輯：參數、入口頁清單、假 Tauri 回應表、瀏覽器尋找、掛上判斷。
// smoke-ui.mjs 負責真的起伺服器與無頭瀏覽器；這裡不碰程序與網路，方便單元測試。
// 假資料、情境表、假後端與注入頁面的原始碼已搬到 smoke-fixtures.mjs、smoke-scenarios.mjs、smoke-inject.mjs（#2479 清債），這裡用 export * 原樣轉出。
// 探測檔不要 import 這支，也不要 import 那三支：這支載入時會等探測登記表。
import fs from 'node:fs'
import path from 'node:path'
import { SCENARIOS } from './smoke-scenarios.mjs'
export { aboutProbeSource } from './smoke-probes/aboutCheck.mjs'
export { barProbeSource } from './smoke-probes/bar.mjs'
export { cameraProbeSource } from './smoke-probes/camera.mjs'
export { devbtnProbeSource } from './smoke-probes/devbtn.mjs'
export { devMoreProbeSource } from './smoke-probes/devMore.mjs'
export { devSelProbeSource } from './smoke-probes/devSel.mjs'
export { dnoticeProbeSource } from './smoke-probes/dnotice.mjs'
export { dtabsProbeSource } from './smoke-probes/dtabs.mjs'
export { fpMarkProbeSource } from './smoke-probes/fpMark.mjs'
export { gjumpProbeSource } from './smoke-probes/gjump.mjs'
export { gofflineProbeSource } from './smoke-probes/goffline.mjs'
export { groupProbeSource } from './smoke-probes/group.mjs'
export { lineDeskProbeSource } from './smoke-probes/lineDesk.mjs'
export { lineMProbeSource } from './smoke-probes/lineM.mjs'
export { lineTimesProbeSource } from './smoke-probes/lineTimes.mjs'
export { lineUiProbeSource } from './smoke-probes/lineUi.mjs'
export { listTrimProbeSource } from './smoke-probes/listTrim.mjs'
export { macctBackProbeSource } from './smoke-probes/macctBack.mjs'
export { mattachProbeSource } from './smoke-probes/mattach.mjs'
export { mcardsProbeSource } from './smoke-probes/mcards.mjs'
export { mchatProbeSource } from './smoke-probes/mchat.mjs'
export { mchatBackProbeSource } from './smoke-probes/mchatBack.mjs'
export { mchatEmptyProbeSource } from './smoke-probes/mchatEmpty.mjs'
export { mcloudProbeSource } from './smoke-probes/mcloud.mjs'
export { mdevsheetProbeSource } from './smoke-probes/mdevsheet.mjs'
export { menuIconsProbeSource } from './smoke-probes/menuIcons.mjs'
export { mgofflineProbeSource } from './smoke-probes/mgoffline.mjs'
export { mgroupProbeSource } from './smoke-probes/mgroup.mjs'
export { mlaunchProbeSource } from './smoke-probes/mlaunch.mjs'
export { mlayoutProbeSource } from './smoke-probes/mlayout.mjs'
export { mnoselfProbeSource } from './smoke-probes/mnoself.mjs'
export { mnoticeProbeSource } from './smoke-probes/mnotice.mjs'
export { mnoticeLegacyProbeSource } from './smoke-probes/mnoticeLegacy.mjs'
export { MPANE_CHAT_MIN, MPANE_CONV_MIN, mpaneChatProbeSource, mpaneProbeSource, mpaneWidenProbeSource } from './smoke-probes/mpane.mjs'
export { permDangerProbeSource } from './smoke-probes/mpermDanger.mjs'
export { mpermreqProbeSource } from './smoke-probes/mpermreq.mjs'
export { mreleaseProbeSource } from './smoke-probes/mrelease.mjs'
export { mtabsProbeSource } from './smoke-probes/mtabs.mjs'
export { mtermComposerProbeSource, mtermviewGateProbeSource, mtermviewProbeSource } from './smoke-probes/mtermview.mjs'
export { multiPhotoProbeSource } from './smoke-probes/multiPhoto.mjs'
export { munreadProbeSource } from './smoke-probes/munread.mjs'
export { photoBackProbeSource } from './smoke-probes/photoBack.mjs'
export { photoZoomProbeSource } from './smoke-probes/photoZoom.mjs'
export { quotaProbeSource } from './smoke-probes/quota.mjs'
export { skinProbeSource } from './smoke-probes/skinCheck.mjs'
export { SET_PHONE_360, SET_SCENARIOS, SET_SKINS, SET_STATE_GAPS, SET_STATE_MATRIX, SET_STATES, setPageProbeSource } from './smoke-probes/zSetPage.mjs'
export { TASKMGR_RESUMING_SID, taskmgrProbeSource } from './smoke-probes/taskmgr.mjs'
export { UPD_DL_TOTAL, updDlProbeSource } from './smoke-probes/updDl.mjs'
export * from './smoke-fixtures.mjs'
export * from './smoke-scenarios.mjs'
export * from './smoke-inject.mjs'

const badTimeout = () => new Error('--timeout 要是不小於 1000 的毫秒數')
// --shard=i/N：i 從 1 起算、1 <= i <= N，N 是正整數；格式不對一律報錯，不當成「不分片」
export const parseShard = v => {
  const m = /^(\d+)\/(\d+)$/.exec(String(v ?? ''))
  const index = m ? Number(m[1]) : 0, count = m ? Number(m[2]) : 0
  if (!m || count < 1 || index < 1 || index > count) throw new Error(`--shard 格式不對：「${v ?? ''}」（要寫成 i/N，例如 2/4：1 <= i <= N、N >= 1）`)
  return { index, count }
}

export const parseSmokeArgs = argv => {
  const o = { only: [], timeoutMs: 15000, browser: '', verbose: false, shard: null, manifest: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--verbose') o.verbose = true
    else if (a === '--only') { const v = argv[++i]; if (!v) throw new Error('--only 後面要接情境名稱（可用逗號分隔）'); o.only.push(...v.split(',').filter(Boolean)) }
    else if (a.startsWith('--only=')) o.only.push(...a.slice(7).split(',').filter(Boolean))
    else if (a === '--timeout') { o.timeoutMs = Number(argv[++i]); if (!(o.timeoutMs >= 1000)) throw badTimeout() }
    else if (a.startsWith('--timeout=')) { o.timeoutMs = Number(a.slice(10)); if (!(o.timeoutMs >= 1000)) throw badTimeout() }
    else if (a === '--browser') { o.browser = argv[++i] ?? ''; if (!o.browser) throw new Error('--browser 後面要接瀏覽器執行檔路徑') }
    else if (a.startsWith('--browser=')) o.browser = a.slice(10)
    else if (a === '--shard') o.shard = parseShard(argv[++i])
    else if (a.startsWith('--shard=')) o.shard = parseShard(a.slice(8))
    else if (a === '--manifest') { o.manifest = argv[++i] ?? ''; if (!o.manifest) throw new Error('--manifest 後面要接清單檔路徑') }
    else if (a.startsWith('--manifest=')) { o.manifest = a.slice(11); if (!o.manifest) throw new Error('--manifest 後面要接清單檔路徑') }
    else throw new Error(`不認得的參數：${a}`)
  }
  return o
}


export const pathOf = page => '/' + page.split('?')[0]

// 掛上判斷（在頁面內執行的表達式，回 { ok, why }）：#app 有實際內容、沒有殘留樣板原文、v-cloak 已被 Vue 拿掉、特徵選擇器存在、開機畫面已移除
export const mountCheckSource = (ready, expectedPath) => `(() => {
  const app = document.querySelector('#app');
  if (location.pathname !== ${JSON.stringify(expectedPath)}) return { ok: false, why: '頁面被導到別處：' + location.pathname + location.search };
  if (!app) return { ok: false, why: '找不到 #app' };
  if (app.hasAttribute('v-cloak')) return { ok: false, why: 'Vue 還沒掛上（#app 仍有 v-cloak）' };
  if (!app.innerHTML.trim()) return { ok: false, why: '#app 是空的' };
  if (/\\{\\{/.test(app.innerHTML)) return { ok: false, why: '#app 殘留未渲染的樣板原文' };
  if (!document.querySelector(${JSON.stringify(ready)})) return { ok: false, why: '找不到特徵元素 ' + ${JSON.stringify(ready)} };
  if (document.querySelector('#splash')) return { ok: false, why: '開機畫面 #splash 還在' };
  return { ok: true, why: '' };
})()`

// #1974：冒煙「等條件成立就往下」，取代每個情境固定 sleep。
// 版面穩定＝頁面載入完成、字型載入完成、連續 SETTLE_STABLE_POLLS 次量到的高度／寬度／元素數／字數都一樣；
// 穩定後再留一小段靜默窗 SETTLE_QUIET_MS：錯誤（未捕捉例外、console.error）由偵錯協定整段持續收集，
// 所以「啟動後的非同步例外」只要在版面穩定期間或靜默窗內冒出來，仍會被記成這個情境的失敗。
export const SETTLE_POLL_MS = 50
export const SETTLE_STABLE_POLLS = 3
export const SETTLE_QUIET_MS = 300
// 取捨：多數情境靜默窗只留 300ms，晚於 300ms 才冒出的啟動例外由「代表情境」把關：
// 每個 ui 頁面挑一個代表情境，穩定後多等 SETTLE_QUIET_LATE_MS（同舊版固定睡一秒的覆蓋）。
export const SETTLE_QUIET_LATE_MS = 1000
export const LATE_QUIET_SCENARIOS = Object.freeze(['m-signed-in', 'list', 'chat', 'onboard', 'login', 'panel', 'askpass', 'toast', 'setup-progress'])
export const quietMsFor = name => (LATE_QUIET_SCENARIOS.includes(name) ? SETTLE_QUIET_LATE_MS : SETTLE_QUIET_MS)
export const SETTLE_TIMEOUT_MS = 5000
export const settleSnapshotSource = () => `(() => {
  const d = document, b = d.body, e = d.documentElement;
  return { rs: d.readyState, fonts: d.fonts ? d.fonts.status : 'loaded', h: e.scrollHeight, w: e.scrollWidth, n: d.getElementsByTagName('*').length, t: b ? b.innerText.length : 0 };
})()`
// 回傳一個函式：每次丟進一份快照，連續 need 次「已就緒且和上一份完全相同」才回 true
export const makeStableTracker = (need = SETTLE_STABLE_POLLS) => {
  let prev = '', same = 0
  return snap => {
    if (!snap || snap.rs !== 'complete' || snap.fonts === 'loading') { prev = ''; same = 0; return false }
    const cur = JSON.stringify(snap)
    same = cur === prev ? same + 1 : 1
    prev = cur
    return same >= need
  }
}
// 每 intervalMs 取一次值、isDone(值) 成立就回傳；到 timeoutMs 還不成立就丟錯，訊息寫明情境與在等什麼
export const waitUntil = async ({ scenario, what, poll, isDone, timeoutMs = SETTLE_TIMEOUT_MS, intervalMs = SETTLE_POLL_MS, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now }) => {
  const deadline = now() + timeoutMs
  let last
  for (;;) {
    last = await poll()
    if (isDone(last)) return last
    if (now() >= deadline) throw new Error(`情境 ${scenario} 等不到「${what}」（等了 ${timeoutMs} 毫秒）；最後一次量到：${JSON.stringify(last)}`)
    await sleep(intervalMs)
  }
}

// 截圖前等手機滑頁停下來（#1565）：探測一切到別的分頁就回結果的話，截圖會拍到 0.28 秒轉場的半途，每次停在不同格。
// 停下來＝pager 沒有進行中的動畫、而且已經拿掉 will-change（轉場結束才拿掉）；再等兩格畫面讓內頁重畫到整像素。沒有 pager 的頁面直接過
export const PAGER_SETTLE_WAIT_MS = 3000
export const pagerSettleSource = () => `(async () => {
  const p = document.querySelector('.m-pager');
  if (!p) return { ok: true, why: '' };
  const still = () => !p.getAnimations().length && getComputedStyle(p).willChange === 'auto';
  for (let t = 0; t < ${PAGER_SETTLE_WAIT_MS} && !still(); t += 50) await new Promise(r => setTimeout(r, 50));
  if (!still()) return { ok: false, why: '截圖前滑頁一直沒停下來：' + getComputedStyle(p).willChange + '、動畫 ' + p.getAnimations().length + ' 個' };
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { ok: true, why: '' };
})()`

export const selectScenarios = (only, all = SCENARIOS) => {
  if (!only.length) return all
  const bad = only.filter(n => !all.some(s => s.name === n))
  if (bad.length) throw new Error(`沒有這些情境：${bad.join('、')}（可用：${all.map(s => s.name).join('、')}）`)
  return all.filter(s => only.includes(s.name))
}

// 依情境順序輪流分片：第 k 個（從 0 起算）歸第 (k % N)+1 片。選輪流而不選連續區塊，是因為相鄰情境常是同一頁的同類量測，
// 連續切會讓某一片全是慢的量測型情境；輪流切每片的類型與耗時較平均。N=1 就是全部；不整除時前面幾片多一個，不漏不重。
export const shardScenarios = (all, shard) => (shard ? all.filter((_, k) => k % shard.count === shard.index - 1) : all)

// ---- 找系統已安裝的 Chrome／Edge（不下載） ----
export const browserCandidates = (platform, env) => {
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean)
    return roots.flatMap(r => [path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe')])
  }
  if (platform === 'darwin') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium']
  const dirs = (env.PATH || '').split(':').filter(Boolean)
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'].flatMap(n => dirs.map(d => path.join(d, n)))
}
export const findBrowser = ({ explicit = '', platform = process.platform, env = process.env, exists = fs.existsSync } = {}) => {
  const pick = explicit || env.ASN_SMOKE_BROWSER
  if (pick) {
    if (!exists(pick)) throw new Error(`指定的瀏覽器不存在：${pick}`)
    return pick
  }
  const found = browserCandidates(platform, env).find(p => exists(p))
  if (!found) throw new Error('找不到已安裝的 Chrome 或 Edge（冒煙測試不會下載瀏覽器）。請安裝其一，或用 --browser <路徑>／環境變數 ASN_SMOKE_BROWSER 指定。')
  return found
}
