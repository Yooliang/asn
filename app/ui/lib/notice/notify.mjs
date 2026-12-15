import { MESSAGES, D_THRESHOLDS, SECONDS_AUTO } from './message-table.mjs'
import { toastDuration } from '../core/ui-kit.mjs'

const TOKEN = /\{([a-zA-Z]+)\}/g

export function fillText(row, slots = {}) {
  const need = Object.keys(row.slots ?? {})
  const given = Object.keys(slots ?? {})
  const missing = need.filter(k => typeof slots?.[k] !== 'string' && typeof slots?.[k] !== 'number')
  const extra = given.filter(k => !need.includes(k))
  if (missing.length || extra.length) return { ok: false, why: `填空不對：缺 ${missing.join('、') || '無'}、多 ${extra.join('、') || '無'}` }
  return { ok: true, text: row.text.replace(TOKEN, (_, k) => String(slots[k])) }
}

export const enterD = (row, thresholds = D_THRESHOLDS) =>
  !row.backend && row.place.some(p => p !== 'B') && row.priority >= thresholds[row.level]

export const noticeSeconds = (row, text) => (row.seconds === SECONDS_AUTO ? toastDuration('fail', text) / 1000 : row.seconds)

export function createNotify({ table = MESSAGES, thresholds = D_THRESHOLDS, sinks = {}, foreground = () => true, now = () => Date.now(), log = (...a) => console.info(...a) } = {}) {
  const rows = new Map(table.map(r => [r.key, r]))
  const dEntries = new Map()
  const sink = p => sinks[p] ?? null
  const seen = (p, msg, ctx) => { const s = sink(p); return !!s && (typeof s.visible !== 'function' || s.visible(msg, ctx) === true) }

  function notify(key, slots = {}, ctx = {}) {
    const row = rows.get(key)
    if (!row) { log('[ASN] 通知：訊息表裡沒有這個鍵', String(key)); return { ok: false, why: 'unknown-key' } }
    const filled = fillText(row, slots)
    if (!filled.ok) { log('[ASN] 通知：', key, filled.why); return { ok: false, why: 'bad-slots' } }
    const friendId = typeof ctx.friendId === 'string' ? ctx.friendId : ''
    const msg = { key, text: filled.text, level: row.level, priority: row.priority, seconds: noticeSeconds(row, filled.text), friendId, rid: ctx.rid, action: row.action ?? '', onAction: ctx.onAction }
    const shown = []
    const away = !foreground()
    if (away && row.background) {
      if (seen(row.background, msg, ctx)) { sink(row.background).show(msg, ctx); shown.push(row.background) }
    } else {
      const primary = row.place.find(p => seen(p, msg, ctx))
      if (primary) { sink(primary).show(msg, ctx); shown.push(primary) }
      if (row.entry && !seen(row.place[0], msg, ctx) && seen(row.entry, msg, ctx)) { sink(row.entry).show({ ...msg, entry: true }, ctx); shown.push(row.entry) }
    }
    for (const p of row.also) if (seen(p, msg, ctx)) { sink(p).show(msg, ctx); shown.push(p) }
    let wroteD = false
    if (enterD(row, thresholds) && sink('D')?.write) {
      const dkey = [key, friendId, msg.text].join('\x00')
      const prev = dEntries.get(dkey)
      const entry = { dkey, key, text: msg.text, level: row.level, priority: row.priority, friendId, at: now(), count: (prev?.count ?? 0) + 1, ended: false }
      dEntries.set(dkey, entry)
      sink('D').write({ ...entry })
      wroteD = true
    }
    if (!shown.length && !wroteD) log('[ASN] 通知：這則沒有任何位置看得到，也沒進通知分頁', key)
    return { ok: true, shown, wroteD }
  }

  function withdraw(key, ctx = {}) {
    const row = rows.get(key)
    if (!row) { log('[ASN] 通知：撤回的鍵不在訊息表裡', String(key)); return false }
    const places = new Set([...row.place, ...row.also, row.entry, row.background].filter(Boolean))
    for (const p of places) if (p !== 'D') sink(p)?.withdraw?.(key, ctx)
    for (const [dkey, e] of dEntries) if (e.key === key && (!ctx.friendId || e.friendId === ctx.friendId)) { e.ended = true; sink('D')?.end?.(dkey) }
    return true
  }

  return { notify, withdraw, rows }
}

const registry = {}
export const registerSink = (place, s) => { registry[place] = s; return () => { if (registry[place] === s) delete registry[place] } }
let foregroundNow = () => true
export const setForeground = f => { foregroundNow = typeof f === 'function' ? f : () => true }
const shared = createNotify({ sinks: registry, foreground: () => foregroundNow() })
export const notify = shared.notify
export const withdraw = shared.withdraw
