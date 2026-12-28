import { IDLE_POLL_MS, mineFromStatus, nextPollMs } from './remote-update.mjs'
import { sinceMs } from '../core/paced-query.mjs'

const ASK_AGAIN_MS = 30_000
const markOf = u => `${u?.state ?? ''}\n${u?.detail ?? ''}`

export function createRemoteUpdateFlow({ mine, errs, unread = { value: false }, api, errorText, isHidden, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id), log = (...a) => console.warn(...a) }) {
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
      if (at === seq) unread.value = false
      for (const [node, until] of hold) if (at < until) next[node] = mine.value[node]
      for (const [node, u] of Object.entries(next)) {
        const was = mine.value[node]
        if (u?.state === 'failed' && u.detail && !(was?.state === 'failed' && was.detail === u.detail)) log('[ASN]', `別台更新沒有成功：${u.detail}`)
      }
      dropOldErrs(next, at)
      mine.value = next
    } catch (e) {
      if (at === seq) unread.value = true
      log('[ASN]', `remote update status unreadable: ${e?.message ?? e}`)
    }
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
  const state = () => ({ mine: mine.value, errs, unread: unread.value })
  const look = () => refresh().then(schedule)
  return { refresh, schedule, request, owns, state, look, idle: schedule }
}

export function remoteUpdatesFrom({ state, send, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id) }) {
  let timer = null
  const idle = () => { if (timer !== null) { clearTimer(timer); timer = null } }
  const look = () => {
    idle()
    send({ op: 'remote-update-look' })
    timer = setTimer(look, IDLE_POLL_MS)
  }
  return { state: () => state() ?? { mine: {}, errs: {}, unread: false }, look, idle, request: node => send({ op: 'remote-update', node }) }
}
