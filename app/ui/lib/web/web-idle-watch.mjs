import { getLocal, setLocal } from '../settings/local-prefs.mjs'

export const WEB_USED_KEY = 'asnWebUsedAt'
const DEFAULT_MINUTES = 240
export const IDLE_CHECK_MS = 60_000
const MARK_MS = 30_000
const LIMIT_MS = 60 * 60_000
const USE_EVENTS = Object.freeze(['pointerdown', 'keydown', 'wheel', 'touchstart'])
const BACK_EVENTS = Object.freeze(['focus', 'pageshow', 'visibilitychange'])

export function createIdleWatch({ session, storage = undefined, win = globalThis, now = () => Date.now(), timers = globalThis, log = console.info }) {
  let limitAt = -Infinity, locking = false, readMinutes = null, lock = null
  const read = () => {
    try {
      const v = JSON.parse(getLocal(WEB_USED_KEY, storage) ?? 'null')
      if (Number.isFinite(v?.at)) return { at: v.at, minutes: Number.isInteger(v.minutes) && v.minutes > 0 ? v.minutes : DEFAULT_MINUTES }
    } catch (e) { log('[ASN] 上次使用網頁的時間讀不懂，從現在重算', String(e?.message ?? e)) }
    return null
  }
  const write = v => setLocal(WEB_USED_KEY, JSON.stringify(v), storage)
  const minutesNow = () => read()?.minutes ?? DEFAULT_MINUTES
  const over = seenAt => { const v = read() ?? (Number.isFinite(seenAt) ? { at: seenAt, minutes: DEFAULT_MINUTES } : null); return v !== null && now() - v.at >= v.minutes * 60_000 }
  const seal = () => write({ at: 0, minutes: minutesNow() })
  const begin = () => write({ at: now(), minutes: minutesNow() })
  const mark = () => { const v = read(); if (v === null || Math.abs(now() - v.at) >= MARK_MS) begin() }
  const learn = async () => {
    if (now() - limitAt < LIMIT_MS) return
    try {
      const got = await readMinutes()
      if (!Number.isInteger(got) || got <= 0) return
      limitAt = now()
      const v = read()
      if (v && v.minutes !== got) write({ ...v, minutes: got })
    } catch (e) { log('[ASN] 讀不到網頁多久沒用要鎖住，先照上次的時間', String(e?.message ?? e)) }
  }
  const check = async () => {
    if (lock === null || locking || !session.signedIn() || !over()) return
    locking = true
    seal()
    try { await lock() } finally { locking = false }
  }
  const tick = async () => {
    await check()
    if (!session.signedIn() || locking) return
    await learn()
    await check()
  }
  const used = () => { if (over()) void check(); else if (session.signedIn()) mark() }
  return {
    over, begin, check, seal,
    sealed: () => read()?.at === 0,
    start(deps) {
      ({ readMinutes, lock } = deps)
      for (const evt of USE_EVENTS) win.addEventListener(evt, used, { capture: true, passive: true })
      for (const evt of BACK_EVENTS) win.addEventListener(evt, () => { void check() }, true)
      win.addEventListener('storage', e => { if (e.key === WEB_USED_KEY) void check() })
      timers.setInterval(() => { void tick() }, IDLE_CHECK_MS)?.unref?.()
      session.onChange(signedIn => { if (signedIn) { if (read() === null) begin(); void tick() } })
    },
  }
}
