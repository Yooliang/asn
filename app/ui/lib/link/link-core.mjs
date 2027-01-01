export const LINK_VERSION = 1
export const LINK_CLOSE_REPLACED = 4409
export const LINK_CLOSE_VERSION = 4426
export const LINK_VERSION_NOTES = {
  too_old: '這一版的即時連線太舊，後台已經不支援；先照一般方式收信，更新後會恢復',
  too_new: '後台的即時連線還沒更新到這一版；先照一般方式收信，後台更新後會恢復',
  mismatch: '即時連線的版本和後台對不上；先照一般方式收信，版本對上後會恢復',
}
export const NEWS_KIND = /^[a-z][a-z0-9_]{0,31}$/
export const LINK_NEWS_LEVEL = 1
export const LINK_DEFAULTS = { timeoutMs: 8000, pingMs: 30000, pingMisses: 2, connectFails: 3, backoffMs: 1000, backoffMaxMs: 30000, replacedMs: 600000, versionMs: 600000 }

export function createLinkCore(config = {}) {
  const cfg = { ...LINK_DEFAULTS, ...config }
  let phase = 'stopped'
  let fallback = false
  let cursor = Number.isInteger(cfg.cursor) ? cfg.cursor : 0
  let fails = 0
  let misses = 0
  let pingOutstanding = false
  let resyncing = false
  let nextPingAt = null
  let reconnectAt = null
  const pending = new Map()

  const state = () => phase === 'stopped' ? 'stopped' : phase === 'connected' ? 'connected' : fallback ? 'fallback' : 'connecting'
  const LONG_WAITS = { replaced: cfg.replacedMs, version: cfg.versionMs }
  const backoff = () => Math.min(cfg.backoffMs * 2 ** (fails - 1), cfg.backoffMaxMs)
  const sortedPending = () => [...pending.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)

  function drainPending(reason) {
    const out = sortedPending().map(([id, p]) => reason === 'closed' && p.retry
      ? { t: 'https', id, a: p.action, b: p.body }
      : { t: 'fail', id, reason })
    pending.clear()
    return out
  }

  function dropConnection(now, reason, why) {
    phase = 'waiting'
    fails += 1
    reconnectAt = now + (LONG_WAITS[reason] ?? backoff())
    nextPingAt = null
    pingOutstanding = false
    resyncing = false
    const out = []
    if (reason !== 'connect' || fails >= cfg.connectFails) {
      fallback = true
      out.push(why ? { t: 'fallback', reason, why } : { t: 'fallback', reason })
    }
    out.push({ t: 'schedule-reconnect', at: reconnectAt })
    out.push(...drainPending('closed'))
    return out
  }

  const refuseVersion = (now, why) => [{ t: 'close' }, ...dropConnection(now, 'version', Object.keys(LINK_VERSION_NOTES).includes(why) ? why : 'mismatch')]
  const sideOf = (v) => !Number.isInteger(v) ? 'mismatch' : v > LINK_VERSION ? 'too_old' : 'too_new'
  const greeting = () => cfg.hello ? [{ t: 'send', frame: { v: LINK_VERSION, t: 'hello', kind: cfg.hello.kind, ver: cfg.hello.ver, ...(Number.isInteger(cfg.hello.news) && cfg.hello.news > 0 ? { news: cfg.hello.news } : {}) } }] : []

  function onFrame(now, frame) {
    if (phase !== 'connected' || !frame || typeof frame !== 'object') return []
    if (frame.v !== undefined && frame.v !== LINK_VERSION) return refuseVersion(now, sideOf(frame.v))
    if (frame.v !== LINK_VERSION) return [{ t: 'bell' }]
    if (frame.t === 'pong') { pingOutstanding = false; misses = 0; return [] }
    if (frame.t === 'ping') return [{ t: 'send', frame: { v: LINK_VERSION, t: 'pong' } }]
    if (frame.t === 'hello') return [{ t: 'agreed', v: frame.v }]
    if (frame.t === 'fallback' && frame.reason === 'version') return refuseVersion(now, frame.why)
    if (frame.t === 'fallback') return [{ t: 'close' }, ...dropConnection(now, 'server')]
    if (frame.t === 'replaced') return [{ t: 'close' }, ...dropConnection(now, 'replaced')]
    if (frame.t === 'res') {
      if (!pending.has(frame.id)) return []
      pending.delete(frame.id)
      const out = { t: 'resolve', id: frame.id, ok: frame.ok === true }
      if ('b' in frame) out.b = frame.b
      if ('err' in frame) out.err = frame.err
      return [out]
    }
    if (frame.t === 'doing') return [{ t: 'doing', frame }]
    if (frame.t === 'bell') return [typeof frame.kind === 'string' && NEWS_KIND.test(frame.kind) ? { t: 'bell', kind: frame.kind } : { t: 'bell' }]
    if (frame.t === 'msg' || frame.t === 'cmd') {
      if (!Number.isInteger(frame.seq) || frame.seq < 1) return [{ t: 'bell' }]
      if (frame.seq <= cursor) return []
      if (frame.seq > cursor + 1) {
        if (resyncing) return []
        resyncing = true
        return [{ t: 'send', frame: { v: LINK_VERSION, t: 'resume', cursor } }, { t: 'resync', cursor }]
      }
      cursor = frame.seq
      resyncing = false
      return [{ t: 'deliver', seq: frame.seq, frame }]
    }
    return [{ t: 'bell' }]
  }

  function onTick(now) {
    if (phase === 'waiting' && reconnectAt !== null && now >= reconnectAt) {
      phase = 'connecting'
      reconnectAt = null
      return [{ t: 'connect' }]
    }
    if (phase !== 'connected') return []
    const out = []
    for (const [id, p] of sortedPending()) {
      if (now < p.deadline) continue
      if (p.retry && !p.retried) {
        p.retried = true
        p.deadline = now + cfg.timeoutMs
        out.push({ t: 'send', frame: { v: LINK_VERSION, t: 'req', id, a: p.action, b: p.body } })
      } else {
        pending.delete(id)
        out.push(p.retry ? { t: 'https', id, a: p.action, b: p.body } : { t: 'fail', id, reason: 'timeout' })
      }
    }
    if (nextPingAt !== null && now >= nextPingAt) {
      if (pingOutstanding) misses += 1
      if (misses >= cfg.pingMisses) return [...out, { t: 'close' }, ...dropConnection(now, 'heartbeat')]
      pingOutstanding = true
      nextPingAt = now + cfg.pingMs
      out.push({ t: 'send', frame: { v: LINK_VERSION, t: 'ping' } })
    }
    return out
  }

  function handle(event) {
    const now = event.now
    if (event.t === 'start') {
      if (phase !== 'stopped') return []
      phase = 'connecting'
      fallback = false
      fails = 0
      misses = 0
      return [{ t: 'connect' }]
    }
    if (event.t === 'stop') {
      if (phase === 'stopped') return []
      phase = 'stopped'
      fallback = false
      reconnectAt = null
      nextPingAt = null
      pingOutstanding = false
      resyncing = false
      return [{ t: 'close' }, ...drainPending('stopped')]
    }
    if (event.t === 'opened') {
      if (phase !== 'connecting') return []
      phase = 'connected'
      fallback = false
      fails = 0
      misses = 0
      pingOutstanding = false
      resyncing = false
      nextPingAt = now + cfg.pingMs
      return [...greeting(), { t: 'send', frame: { v: LINK_VERSION, t: 'resume', cursor } }]
    }
    if (event.t === 'closed') {
      if (phase === 'stopped' || phase === 'waiting') return []
      if (event.code === LINK_CLOSE_VERSION) return dropConnection(now, 'version', 'mismatch')
      return dropConnection(now, event.code === LINK_CLOSE_REPLACED ? 'replaced' : 'connect')
    }
    if (event.t === 'request') {
      if (phase === 'stopped') return [{ t: 'fail', id: event.id, reason: 'stopped' }]
      if (phase !== 'connected') return [{ t: 'https', id: event.id, a: event.action, b: event.body ?? null }]
      if (pending.has(event.id)) return [{ t: 'fail', id: event.id, reason: 'duplicate' }]
      pending.set(event.id, { action: event.action, body: event.body ?? null, retry: event.retry === true, retried: false, deadline: now + cfg.timeoutMs })
      return [{ t: 'send', frame: { v: LINK_VERSION, t: 'req', id: event.id, a: event.action, b: event.body ?? null } }]
    }
    if (event.t === 'resynced') {
      if (Number.isInteger(event.cursor) && event.cursor > cursor) cursor = event.cursor
      resyncing = false
      return []
    }
    if (event.t === 'deliver-failed') {
      if (event.seq === cursor && event.seq >= 1) cursor = event.seq - 1
      if (resyncing) return []
      resyncing = true
      return [{ t: 'send', frame: { v: LINK_VERSION, t: 'resume', cursor } }, { t: 'resync', cursor }]
    }
    if (event.t === 'frame') return onFrame(now, event.frame)
    if (event.t === 'tick') return onTick(now)
    return []
  }

  function snapshot() {
    const wakes = []
    if (phase === 'waiting' && reconnectAt !== null) wakes.push(reconnectAt)
    if (phase === 'connected' && nextPingAt !== null) wakes.push(nextPingAt)
    for (const p of pending.values()) wakes.push(p.deadline)
    return { state: state(), cursor, resyncing, pending: [...pending.keys()].sort(), fails, misses, wakeAt: wakes.length ? Math.min(...wakes) : null }
  }

  return { handle, snapshot, state }
}

export function makeLink({ transport, sink, store, clock, fallback, onFallback, hello, note = () => {} }) {
  const core = createLinkCore({ cursor: store.load(), hello })
  const waiting = new Map()
  let timer = null
  let seq = 0

  function arm() {
    if (timer !== null) clock.cancel(timer)
    timer = null
    const wakeAt = core.snapshot().wakeAt
    if (wakeAt === null) return
    timer = clock.after(Math.max(0, wakeAt - clock.now()), () => dispatch({ t: 'tick', now: clock.now() }))
  }

  function settle(id, fn, value) {
    const entry = waiting.get(id)
    if (!entry) return
    waiting.delete(id)
    fn(entry, value)
  }

  function run(actions) {
    const failed = []
    for (const action of actions) {
      if (action.t === 'connect') transport.open()
      else if (action.t === 'close') transport.close()
      else if (action.t === 'send') transport.send(action.frame)
      else if (action.t === 'deliver') { try { sink(action.frame); store.save(action.seq) } catch (err) { failed.push({ seq: action.seq, err }) } }
      else if (action.t === 'doing') sink(action.frame)
      else if (action.t === 'bell') sink(action.kind ? { t: 'bell', kind: action.kind } : { t: 'bell' })
      else if (action.t === 'fallback') { note(action); onFallback?.(action.reason) }
      else if (action.t === 'agreed') note(action)
      else if (action.t === 'resync') sink({ t: 'resync', cursor: action.cursor })
      else if (action.t === 'resolve') settle(action.id, (e) => action.ok ? e.resolve(action.b ?? null) : e.reject(Object.assign(new Error(String(action.err ?? 'link request failed')), { code: action.err })))
      else if (action.t === 'fail') settle(action.id, (e) => e.reject(Object.assign(new Error(action.reason), { code: action.reason })))
      else if (action.t === 'https') {
        if (!fallback) settle(action.id, (e) => e.reject(Object.assign(new Error('fallback'), { code: 'fallback' })))
        else Promise.resolve().then(() => fallback(action.a, action.b)).then(
          (value) => settle(action.id, (e) => e.resolve(value)),
          (err) => settle(action.id, (e) => e.reject(err)))
      }
    }
    return failed
  }

  function dispatch(event) {
    try {
      const failed = run(core.handle(event))
      for (const f of failed) run(core.handle({ t: 'deliver-failed', now: clock.now(), seq: f.seq }))
      if (failed.length) throw failed[0].err
    } finally {
      arm()
    }
  }

  transport.onopen = () => dispatch({ t: 'opened', now: clock.now() })
  transport.onclose = (code) => dispatch({ t: 'closed', now: clock.now(), code })
  transport.onmessage = (frame) => dispatch({ t: 'frame', now: clock.now(), frame })

  return {
    start: () => dispatch({ t: 'start', now: clock.now() }),
    stop: () => dispatch({ t: 'stop', now: clock.now() }),
    state: () => core.state(),
    resynced: (cursor) => { if (Number.isInteger(cursor) && cursor > core.snapshot().cursor) store.save(cursor); dispatch({ t: 'resynced', now: clock.now(), cursor }) },
    request(action, body = null, opts = {}) {
      const id = opts.id ?? `r${++seq}`
      if (waiting.has(id)) return Promise.reject(Object.assign(new Error('duplicate'), { code: 'duplicate' }))
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject })
        dispatch({ t: 'request', now: clock.now(), id, action, body, retry: opts.retry === true })
      })
    },
  }
}
