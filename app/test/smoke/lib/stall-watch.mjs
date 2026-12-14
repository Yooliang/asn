// #2744：等頁面掛上的時候，旁邊記兩件事，逾時時才分得出「頁面真的沒載完」還是「測試行程自己停住了」。
//   makeLoopLagMeter      測試行程事件迴圈的停頓累計（靜態伺服器與偵錯驅動共用同一個行程，行程停住頁面就載不動，這段不該算在頁面頭上）
//   trackPendingRequests  這一頁還沒回來的請求（頁面開頭載不完的檔案是哪幾個）
//   watchStall            兩個合起來，等頁面前先開好
// 不 import smoke-lib（見 cdp-lib.mjs 開頭的說明）。

// 每 intervalMs 看一次時鐘，多出來的延遲（實際間隔 − intervalMs）只有單次超過 minStallMs 才計入；累計最多 maxCreditMs，免得整個行程凍結時額度無限拉長。
// 回 { stalledMs（函式：目前累計毫秒）, stop }；計時器 unref，不會拖住行程結束。now／setTimer／clearTimer 可注入（測試用假時鐘）
export const makeLoopLagMeter = ({ now = Date.now, setTimer = setInterval, clearTimer = clearInterval, intervalMs = 50, minStallMs = 500, maxCreditMs = 60000 } = {}) => {
  let last = now(), credited = 0, stopped = false
  const timer = setTimer(() => {
    const t = now(), late = t - last - intervalMs
    last = t
    if (!stopped && late > minStallMs) credited = Math.min(maxCreditMs, credited + late)
  }, intervalMs)
  timer?.unref?.()
  return { stalledMs: () => credited, stop: () => { stopped = true; clearTimer(timer) } }
}

// 訂閱偵錯協定的網路事件（要先對這一頁送過 Network.enable）：只收 sessionId 這一頁；回 { pending（函式：還沒回來的網址）, failed（函式：失敗的「網址 原因」）, stop }
export const trackPendingRequests = (cdp, sessionId) => {
  const open = new Map(), failed = []
  const off = cdp.on(msg => {
    if (msg.sessionId !== sessionId) return
    const p = msg.params ?? {}
    if (msg.method === 'Network.requestWillBeSent') open.set(p.requestId, p.request?.url ?? '')
    else if (msg.method === 'Network.loadingFinished') open.delete(p.requestId)
    else if (msg.method === 'Network.loadingFailed') { failed.push(`${open.get(p.requestId) ?? p.requestId} ${p.errorText ?? ''}`.trim()); open.delete(p.requestId) }
  })
  return { pending: () => [...open.values()], failed: () => [...failed], stop: off }
}

// 對這一頁開網路事件、開始量測。回 { stalledMs, pending, failed, stop }；一定要在導頁之前呼叫，用完（掛上或逾時後）呼叫 stop。
// opts.meter 是 makeLoopLagMeter 的選項（測試注入假計時器用）
export const watchStall = async (cdp, sessionId, S, { meter = {} } = {}) => {
  await S('Network.enable')
  const lag = makeLoopLagMeter(meter)
  const requests = trackPendingRequests(cdp, sessionId)
  return { stalledMs: lag.stalledMs, pending: requests.pending, failed: requests.failed, stop: () => { lag.stop(); requests.stop() } }
}
