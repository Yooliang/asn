// #2744：冒煙等頁面掛上等到逾時時，把「當場看到什麼」說成白話（給看報表的人）；原始欄位另外留給主控台（卡住現場那一行）。
// 起因：發版流程上一次 15 秒逾時只留下一句「#app 仍有 v-cloak」，頁面是沒載完、還是程式出錯、還是測試行程自己停住，一個字都看不出來。
// 這支只放「不會自己動作」的函式：不碰瀏覽器、不 import smoke-lib（見 cdp-lib.mjs 開頭的說明）。

// 在頁面裡量當場狀況的表達式：載入階段、#app 是否還帶 v-cloak（沒有 #app 回 null）、頁面已向假後台要過幾次資料、已載入的資源數
export const mountStallSnapshotSource = () => `(() => {
  const app = document.querySelector('#app');
  return {
    readyState: document.readyState,
    cloak: app ? app.hasAttribute('v-cloak') : null,
    calls: (globalThis.__smokeCalls || []).length,
    res: performance.getEntriesByType('resource').length,
  };
})()`

const STATE_NAME = { loading: '載入中', interactive: '解析完成', complete: '載入完成' }
// 這兩種失敗原因才是「等不到掛上」；其他（找不到特徵元素、被導到別處…）原文本來就講得清楚，不套卡住的說法
const WAITING_WHY = /v-cloak|頁面還沒就緒/
// 測試行程自己停頓超過這麼久，訊息才多交代一句（跟停頓量測的門檻同一個數字，低於它量測本來就不算）
const STALL_NOTE_MIN_MS = 500

const pathOfUrl = url => { try { return new URL(url).pathname.replace(/^\//, '') } catch { return String(url) } }
const pathsText = urls => (urls.length > 1 ? `${pathOfUrl(urls[0])} 等` : pathOfUrl(urls[0]))
const stallNote = stalledMs => (stalledMs >= STALL_NOTE_MIN_MS ? `測試程式自己中途停了約 ${(stalledMs / 1000).toFixed(1)} 秒（這段時間不計入等待）；` : '')

// 依現場挑一句最有用的：抓不到現場 → 頁面已經開始執行（有向後台要資料）→ 開頭有檔案沒載完 → 都不是
const sentenceFor = ({ snap, pending, stalledMs, waitedMs }) => {
  if (!snap) return '頁面已經沒有回應，抓不到現場（可能是分頁被關掉或瀏覽器當掉）'
  const files = pending.length
  if (snap.calls > 0) {
    const started = `頁面程式已經開始執行（已向後台要了 ${snap.calls} 次資料），但畫面一直沒有掛上，請看上面的主控台訊息`
    return files ? `${started}；另外還有 ${files} 個檔案沒載完（${pathsText(pending)}）` : started
  }
  if (files) return `頁面開頭有 ${files} 個檔案一直沒載完（${pathsText(pending)}），頁面程式還沒開始執行；多半是這台機器或本機連線暫時卡住，不是頁面程式出錯`
  const seconds = Math.round(Math.max(0, waitedMs - stalledMs) / 1000)
  return `頁面載入後 ${seconds} 秒內沒有掛上，也找不到沒載完的檔案（頁面狀態：${STATE_NAME[snap.readyState] ?? '未知'}）`
}

// 給 debug 的人看的原文（欄位名留英文，印在主控台，不上報表）
const detailOf = ({ snap, pending, failed, stalledMs, waitedMs }) => [
  `readyState=${snap?.readyState ?? '?'}`, `cloak=${snap?.cloak ?? '?'}`, `__smokeCalls=${snap?.calls ?? '?'}`, `resources=${snap?.res ?? '?'}`,
  `pending=[${pending.join(',')}]`, `failed=[${failed.join(',')}]`, `loopStalledMs=${Math.round(stalledMs)}`, `waitedMs=${Math.round(waitedMs)}`,
].join(' ')

// why：最後一次量到的失敗原因；snap：mountStallSnapshotSource 的結果（量不到＝null）；pending／failed：還沒回來／失敗的請求網址；
// stalledMs：等的期間測試行程自己停掉的毫秒；waitedMs：實際等了多久。回 { text（白話，上報表）, detail（原文，印主控台）}
export const describeMountStall = ({ why, snap, pending = [], failed = [], stalledMs = 0, waitedMs = 0 }) => {
  const detail = detailOf({ snap, pending, failed, stalledMs, waitedMs })
  if (!WAITING_WHY.test(why)) return { text: why, detail }
  return { text: stallNote(stalledMs) + sentenceFor({ snap, pending, stalledMs, waitedMs }), detail }
}
