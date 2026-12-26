import { mineFromStatus, nextPollMs } from './remote-update.mjs'

const ASK_AGAIN_MS = 30_000

export function createRemoteUpdateFlow({ mine, errs, api, errorText, isHidden, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id), log = (...a) => console.warn(...a) }) {
  let timer = null, requestedAt = 0, seq = 0
  const hold = new Map()
  const refresh = async () => {
    const at = ++seq
    try {
      const next = mineFromStatus(await api.remoteStatus())
      for (const [node, until] of hold) if (at < until) next[node] = mine.value[node]
      for (const [node, u] of Object.entries(next)) {
        const was = mine.value[node]
        if (u?.state === 'failed' && u.detail && !(was?.state === 'failed' && was.detail === u.detail)) log('[ASN]', `別台更新沒有成功：${u.detail}`)
      }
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
  const asked = new Map()
  const owns = async node => {
    if (!Object.hasOwn(mine.value, node) && now() - (asked.get(node) ?? -Infinity) >= ASK_AGAIN_MS) {
      asked.set(node, now())
      await refresh()
    }
    return Object.hasOwn(mine.value, node)
  }
  return { refresh, schedule, request, owns }
}
