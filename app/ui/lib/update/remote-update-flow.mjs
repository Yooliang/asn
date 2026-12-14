// 遠端更新的送出與輪詢：電腦的名單視窗在用，其他畫面要放「更新」鈕時沿用這一份。不碰 DOM 與 Tauri：指令、時鐘、計時器都從外面傳入。
// mine＝{ value }（本人帳號下的設備與請求狀態）、errs＝節點 → 送出失敗的白話；isHidden()＝現在沒人在看（沒有進行中的更新就不排下一次）
import { mineFromStatus, nextPollMs } from './remote-update.mjs'

export function createRemoteUpdateFlow({ mine, errs, api, errorText, isHidden, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id) }) {
  let timer = null, requestedAt = 0, seq = 0
  const hold = new Map()   // 節點 → 序號比它小的查詢（送出中、或送完之前發的）改不了那一台，免得蓋掉「已送出」（#3009）
  const refresh = async () => {
    const at = ++seq
    try {
      const next = mineFromStatus(await api.remoteStatus())
      for (const [node, until] of hold) if (at < until) next[node] = mine.value[node]
      mine.value = next
    } catch { /* 沒登入、後台還沒部署或連不上：保持上一次的狀態（原文由指令出口寫進記錄） */ }
  }
  // setTimeout 迴圈，間隔由 nextPollMs 決定（#2161 F1）；一個 timer 不疊加
  const schedule = () => {
    if (timer !== null) { clearTimer(timer); timer = null }
    const ms = nextPollMs(mine.value, { hidden: isHidden(), requestedAt, now: now() })
    if (ms == null) return
    timer = setTimer(async () => { timer = null; await refresh(); schedule() }, ms)
  }
  const request = async node => {
    const state = mine.value[node]?.state
    if (state === 'pending' || state === 'taken') return
    errs[node] = ''
    requestedAt = now()
    schedule()   // 馬上用 15 秒重排（舊 timer 先清掉）
    mine.value = { ...mine.value, [node]: { state: 'pending', detail: '' } }   // 先顯示「已送出」，失敗再還原
    hold.set(node, Infinity)
    try { await api.remoteRequest(node) } catch (e) {
      mine.value = { ...mine.value, [node]: null }
      errs[node] = errorText(e)
    }
    hold.set(node, ++seq)
    await refresh()
    schedule()
  }
  return { refresh, schedule, request }
}
