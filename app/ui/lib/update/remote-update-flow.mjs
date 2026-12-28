import { mineFromStatus, nextPollMs } from './remote-update.mjs'
import { sinceMs } from '../core/paced-query.mjs'

const ASK_AGAIN_MS = 30_000
const markOf = u => `${u?.state ?? ''}\n${u?.detail ?? ''}`

export function createRemoteUpdateFlow({ mine, errs, api, errorText, isHidden, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id), log = (...a) => console.warn(...a) }) {
  let timer = null, requestedAt = 0, seq = 0
  const hold = new Map(), errAt = new Map()
  const dropOldErrs = (next, at) => {
    for (const node of Object.keys(errs)) {
      if (!errs[node] || at < (hold.get(node) ?? 0)) continue
      const now = markOf(next[node])
      if (!errAt.has(node)) errAt.set(node, now)
      else if (errAt.get(node) !== now) errs[node] = ''
    }
  }
  const refresh = async () => {
    const at = ++seq
    try {
      const next = mineFromStatus(await api.remoteStatus())
      for (const [node, until] of hold) if (at < until) next[node] = mine.value[node]
      for (const [node, u] of Object.entries(next)) {
        const was = mine.value[node]
        if (u?.state === 'failed' && u.detail && !(was?.state === 'failed' && was.detail === u.detail)) log('[ASN]', `別台更新沒有成功：${u.detail}`)
      }
      dropOldErrs(next, at)
      mine.value = next
    } catch { return }
  }
  const schedule = () => {
    if (timer !== null) { clearTimer(timer); timer = null }
    const ms = nextPollMs(mine.value, { hidden: isHidden(), requestedAt, now: now() })
    if (ms == null) return
    timer = setTimer(async () => { timer = null; await refresh(); schedule() }, ms)
  }
  const request = async node => {
    const state = mine.value[node]?.state
    if (state === 'pending' || state === 'taken') return
    const before = mine.value[node] ?? null
    errs[node] = ''
    errAt.delete(node)
    requestedAt = now()
    schedule()
    mine.value = { ...mine.value, [node]: { state: 'pending', detail: '' } }
    hold.set(node, Infinity)
    try { await api.remoteRequest(node) } catch (e) {
      mine.value = { ...mine.value, [node]: before }
      errs[node] = errorText(e)
    }
    hold.set(node, ++seq)
    await refresh()
    schedule()
  }
  const asked = new Map()
  const owns = async node => {
    if (!Object.hasOwn(mine.value, node) && sinceMs(asked.get(node) ?? -Infinity, now()) >= ASK_AGAIN_MS) {
      asked.set(node, now())
      await refresh()
    }
    return Object.hasOwn(mine.value, node)
  }
  return { refresh, schedule, request, owns }
}
