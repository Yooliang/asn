
export const ROSTER_FAIL_TEXT = '這台的夥伴名單暫時傳不上去，手機和別台可能看不到這台的夥伴。ASN 會繼續自動重試，也可以現在按「重試」。'
export const ROSTER_FAIL_ACTION = '重試'
export const ROSTER_FAIL_ACTION_BUSY = '重試中…'

/** 按了重試之後，最多等重傳做完幾次（每次間隔 `STEP_MS`）；超過就放開按鈕，橫幅是否還在由橋的狀態決定 */
export const RETRY_POLLS = 15
export const STEP_MS = 1000

/**
 * 橫幅的狀態與觸發。
 * status：() => Promise<橋狀態>；retry：() => Promise<橋狀態>（要求橋馬上重傳一次）；delay：(ms) => Promise（測試可換）
 * failKey／retryingKey：橋狀態裡哪兩個欄位代表「失敗中」「重試進行中」（預設是名單上傳的；系統告警橫幅〔#2440〕換成自己的兩個欄位，同一套機制不另寫一份）
 * 取不到狀態（舊版後端、橋沒在跑）就不顯示，不吵人。
 */
export function createRosterFailWatch({ status, retry, reactive = x => x, delay = ms => new Promise(r => setTimeout(r, ms)), failKey = 'roster_fail', retryingKey = 'roster_retrying' }) {
  const failOf = s => s?.[failKey] === true
  const retryingOf = s => s?.[retryingKey] === true
  const st = reactive({ show: false, retrying: false })
  const apply = s => { st.show = failOf(s) }
  async function refresh() {
    try { apply(await status()) } catch { st.show = false }
    return st.show
  }
  // 重試：進行中再按不重複（按鈕本來就灰了；這裡再擋一次）。成功的話橫幅自己收掉，仍失敗按鈕恢復可按
  async function doRetry() {
    if (st.retrying) return false
    st.retrying = true
    try {
      let s = await retry()
      for (let i = 0; i < RETRY_POLLS && retryingOf(s); i++) {
        await delay(STEP_MS)
        s = await status()
      }
      apply(s)
    } catch {
      // 要求沒送到（橋沒在跑等）：橫幅照舊留著、按鈕恢復，原文由後端出口寫進 log
    } finally {
      st.retrying = false
    }
    return st.show
  }
  return { st, refresh, retry: doRetry }
}
