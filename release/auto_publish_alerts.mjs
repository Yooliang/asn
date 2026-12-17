import path from 'node:path'
import { STALE_MS } from './auto_publish_core.mjs'

export function atomicWrite(deps, p, text) {
  const tmp = `${p}.tmp-${deps.pid}`
  deps.writeFile(tmp, text)
  deps.rename(tmp, p)
}

export function parseLock(text) {
  const [a = '', b = ''] = String(text ?? '').trim().split(/\s+/)
  return { pid: Number.parseInt(a, 10), ts: Number.parseInt(b, 10) }
}

export function acquireLock(lockPath, deps) {
  let written = null
  const tryCreate = () => {
    const c = `${deps.pid}\n${deps.now()}`
    try { deps.createLock(lockPath, c); written = c; return true } catch (e) { if (e.code === 'EEXIST') return false; throw e }
  }
  if (tryCreate()) return { got: true, content: written }
  let text
  try { text = deps.readFile(lockPath) } catch { return { got: false, why: '鎖檔剛好消失或讀不到，這一輪放棄' } }
  const { pid, ts } = parseLock(text)
  if (!Number.isFinite(pid) || !Number.isFinite(ts)) return { got: false, pid: null, why: '鎖檔內容是空的或讀不懂（另一個實例可能剛建立），這一輪放棄' }
  const expired = deps.now() - ts > STALE_MS
  if (!expired && deps.pidAlive(pid)) return { got: false, pid }
  const mine = `${lockPath}.stale-${deps.pid}`
  try { deps.rename(lockPath, mine) } catch { return { got: false, pid, why: '殘留鎖被別人先搶走了，這一輪放棄' } }
  let again = null
  try { again = parseLock(deps.readFile(mine)) } catch { }
  if (!again || again.pid !== pid || again.ts !== ts) {
    try { deps.rename(mine, lockPath) } catch (e) { deps.log(`搬到的不是殘留鎖而是別人剛建的鎖，且還原失敗（${mine}）：${e.message}`) }
    return { got: false, pid: null, why: '接手時發現鎖已被別人換成新的，已還回原名，這一輪放棄' }
  }
  try { deps.unlink(mine) } catch { }
  if (!tryCreate()) return { got: false, pid: null, why: '接手後建鎖失敗，這一輪放棄' }
  return { got: true, stale: pid, expired, content: written }
}

export function releaseLock(lockPath, deps, content) {
  let cur
  try { cur = parseLock(deps.readFile(lockPath)) } catch (e) { deps.log(`還鎖時讀不到鎖檔，不刪：${e.message}`); return }
  const mine = parseLock(content)
  if (cur.pid !== mine.pid || cur.ts !== mine.ts) { deps.log(`鎖已被換成別人的（pid ${cur.pid}），不刪`); return }
  try { deps.unlink(lockPath) } catch (e) { deps.log(`還鎖失敗：${e.message}`) }
}

export const ALERT_FILE = 'alert.json'
export const alertPathOf = (opts) => path.join(path.dirname(opts.state), ALERT_FILE)

const refsOfAlert = (a) => (Array.isArray(a?.refs) ? a.refs : (a ? [null] : []))
const baseRef = (r) => (typeof r === 'string' ? r.split('（')[0] : null)

export function makeAlerts(opts, deps) {
  const p = alertPathOf(opts)
  const load = () => { try { const a = JSON.parse(deps.readFile(p)); return a && typeof a === 'object' && a.alerts && typeof a.alerts === 'object' ? a : { alerts: {} } } catch { return { alerts: {} } } }
  const save = (alerts) => {
    try { atomicWrite(deps, p, JSON.stringify({ updatedAt: new Date(deps.now()).toISOString(), alerts }, null, 2)) } catch (e) { deps.log(`寫告警檔失敗（不影響發版）：${e.message}`) }
  }
  const withLock = (fn, fallback) => {
    if (typeof deps.createLock !== 'function') return fn()
    const lockPath = `${p}.lock`
    let lock
    for (let attempt = 0; ; attempt++) {
      try { lock = acquireLock(lockPath, deps) } catch (e) { deps.log(`寫告警檔失敗（不影響發版）：取告警鎖失敗：${e.message}`); return fallback }
      if (lock.got || lock.pid === deps.pid) break
      if (attempt >= 9) { deps.log(`告警檔正被 pid ${lock.pid ?? '未知'} 寫，重試後仍拿不到鎖，這次不寫（不影響發版）`); return fallback }
      deps.waitMs?.(20)
    }
    try { return fn() } finally { if (lock.got) releaseLock(lockPath, deps, lock.content) }
  }
  const api = {
    raise(cause, reason, message, ref = null) {
      try {
        const now = new Date(deps.now()).toISOString()
        const cur = load().alerts
        const old = cur[cause]
        const next = old && old.status === 'active' && old.reason === reason
          ? { ...old, message, ref: ref ?? old.ref, refs: [...new Set([...refsOfAlert(old), ref ?? null])], lastAt: now, count: (old.count ?? 1) + 1 }
          : { cause, reason, message, ref, refs: [ref ?? null], firstAt: now, lastAt: now, count: 1, status: 'active' }
        save({ ...cur, [cause]: next })
      } catch (e) { deps.log(`寫告警檔失敗（不影響發版）：${e.message}`) }
    },
    raiseAppend(cause, reason, line, ref = null) {
      try {
        const cur = load().alerts
        const old = cur[cause]
        if (old && old.status === 'active' && old.reason === reason) {
          const legacy = String(old.message).split('\n').some((l) => l !== line)
          if (legacy) this.raise(cause, reason, line, ref)
          else if (!refsOfAlert(old).includes(ref ?? null) || (ref && ref !== old.ref)) this.raise(cause, reason, old.message, ref)
          return
        }
        this.raise(cause, reason, line, ref)
      } catch (e) { deps.log(`寫告警檔失敗（不影響發版）：${e.message}`) }
    },
    raiseLine(cause, reason, line, ref = null) {
      try {
        const old = load().alerts[cause]
        if (old && old.status === 'active' && old.reason === reason) {
          const lines = String(old.message).split('\n')
          this.raise(cause, reason, lines.includes(line) ? old.message : [...lines, line].join('\n'), ref)
          return
        }
        this.raise(cause, reason, line, ref)
      } catch (e) { deps.log(`寫告警檔失敗（不影響發版）：${e.message}`) }
    },
    resolve(cause) {
      try {
        const cur = load().alerts
        if (cur[cause]?.status !== 'active') return
        save({ ...cur, [cause]: { ...cur[cause], status: 'resolved', resolvedAt: new Date(deps.now()).toISOString() } })
      } catch (e) { deps.log(`寫告警檔失敗（不影響發版）：${e.message}`) }
    },
    dropRefs(cause, covered) {
      try {
        const cur = load().alerts
        if (cur[cause]?.status !== 'active') return 0
        const refs = refsOfAlert(cur[cause]).filter((r) => r === null || !covered.includes(baseRef(r)))
        save({ ...cur, [cause]: { ...cur[cause], refs } })
        return refs.length
      } catch (e) { deps.log(`寫告警檔失敗（不影響發版）：${e.message}`); return 1 }
    },
    resolveIfDrained(cause, covered, queueEmpty) {
      try {
        const cur = load().alerts
        if (cur[cause]?.status !== 'active') return { remain: 0, resolved: false }
        const refs = refsOfAlert(cur[cause]).filter((r) => r === null || !covered.includes(baseRef(r)))
        const resolved = refs.length === 0 && queueEmpty() === true
        save({ ...cur, [cause]: resolved ? { ...cur[cause], refs, status: 'resolved', resolvedAt: new Date(deps.now()).toISOString() } : { ...cur[cause], refs } })
        return { remain: refs.length, resolved }
      } catch (e) { deps.log(`寫告警檔失敗（不影響發版）：${e.message}`); return { remain: 1, resolved: false } }
    },
    resolveByRef(key) {
      try {
        const cur = load().alerts
        const srcOf = (a) => [...new Set([...(Array.isArray(a.refs) ? a.refs : [a.ref ?? null]), ...(typeof a.ref === 'string' ? [a.ref] : [])])]
        const hit = Object.keys(cur).filter((c) => cur[c]?.status === 'active' && srcOf(cur[c]).some((r) => baseRef(r) === key))
        if (!hit.length) return 0
        const at = new Date(deps.now()).toISOString(); let done = 0
        const next = Object.fromEntries(hit.map((c) => { const refs = srcOf(cur[c]).filter((r) => baseRef(r) !== key); if (!refs.length) done++; return [c, refs.length ? { ...cur[c], refs, ref: [...refs].reverse().find((r) => typeof r === 'string') ?? null } : { ...cur[c], refs, status: 'resolved', resolvedAt: at }] }))
        save({ ...cur, ...next }); return done
      } catch (e) { deps.log(`寫告警檔失敗（不影響發版）：${e.message}`); return 0 }
    },
  }
  return {
    raise: (...a) => withLock(() => api.raise(...a)),
    raiseAppend: (...a) => withLock(() => api.raiseAppend(...a)),
    raiseLine: (...a) => withLock(() => api.raiseLine(...a)),
    resolve: (cause) => withLock(() => api.resolve(cause)),
    dropRefs: (cause, covered) => withLock(() => api.dropRefs(cause, covered), 1),
    resolveIfDrained: (cause, covered, queueEmpty) => withLock(() => api.resolveIfDrained(cause, covered, queueEmpty), { remain: 1, resolved: false }),
    resolveByRef: (key) => withLock(() => api.resolveByRef(key), 0),
  }
}
