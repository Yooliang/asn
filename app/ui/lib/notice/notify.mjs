import { MESSAGES, ACK_ACTION, D_THRESHOLDS, PUSH_THRESHOLD, ADJUST_MUTE, ADJUST_MAX, SECONDS_AUTO } from './message-table.mjs'
import { failHoldMs } from '../status/bar-status.mjs'

export { failHoldMs as noticeFailMs }

const TOKEN = /\{([a-zA-Z]+)\}/g

export function fillText(row, slots = {}) {
  const need = Object.keys(row.slots ?? {})
  const given = Object.keys(slots ?? {})
  const missing = need.filter(k => typeof slots?.[k] !== 'string' && typeof slots?.[k] !== 'number')
  const extra = given.filter(k => !need.includes(k))
  if (missing.length || extra.length) return { ok: false, why: `填空不對：缺 ${missing.join('、') || '無'}、多 ${extra.join('、') || '無'}` }
  const put = template => template.replace(TOKEN, (_, k) => String(slots[k]))
  return { ok: true, text: put(row.text), title: put(row.title ?? '') }
}

export function messageParts(key, slots = {}, log = (...a) => console.info(...a)) {
  const row = MESSAGES.find(r => r.key === key)
  const filled = row ? fillText(row, slots) : { ok: false, why: '訊息表裡沒有這個鍵' }
  if (filled.ok) return { title: filled.title, text: filled.text }
  log('[ASN] 通知：', String(key), filled.why)
  return { title: '', text: '' }
}

export const messageText = (key, slots, log) => messageParts(key, slots, log).text

export const cleanAdjust = v => (Number.isInteger(v) && v >= ADJUST_MUTE && v <= ADJUST_MAX ? v : 0)

export const effectivePriority = (row, adjust = () => 0) => (row.adjustable ? row.priority + cleanAdjust(adjust(row.key)) : row.priority)

export const pushLevel = (eff, pushThreshold = PUSH_THRESHOLD) => (eff < 0 ? 'off' : eff >= pushThreshold ? 'push' : 'page')

export const enterD = (row, thresholds = D_THRESHOLDS, priority = row.priority) =>
  !row.backend && row.place.some(p => p !== 'B') && priority >= thresholds[row.level]

export const noticeSeconds = (row, text) => (row.seconds === SECONDS_AUTO ? failHoldMs(text) / 1000 : row.seconds)

export const barKeyOf = (row, ctx) => (row.group ?? row.key) + (typeof ctx?.id === 'string' && ctx.id ? ':' + ctx.id : '')

export function createNotify({ table = MESSAGES, thresholds = D_THRESHOLDS, sinks = {}, adjust = () => 0, foreground = () => true, now = () => Date.now(), log = (...a) => console.info(...a) } = {}) {
  const rows = new Map(table.map(r => [r.key, r]))
  const dEntries = new Map()
  const sink = (p, ctx) => ctx?.sinks?.[p] ?? sinks[p] ?? null
  const groupOf = barKeyOf
  const seen = (p, msg, ctx) => { const s = sink(p, ctx); return !!s && (typeof s.visible !== 'function' || s.visible(msg, ctx) === true) }

  function notify(key, slots = {}, ctx = {}) {
    const row = rows.get(key)
    if (!row) { log('[ASN] 通知：訊息表裡沒有這個鍵', String(key)); return { ok: false, why: 'unknown-key' } }
    if (row.remote) { log('[ASN] 通知：這一種由後台寄，本機不寄', key); return { ok: false, why: 'remote' } }
    const filled = fillText(row, slots)
    if (!filled.ok) { log('[ASN] 通知：', key, filled.why); return { ok: false, why: 'bad-slots' } }
    const eff = effectivePriority(row, adjust)
    if (eff < 0) { log('[ASN] 通知：使用者已調低到不通知', key); return { ok: true, shown: [], wroteD: false, muted: true } }
    const friendId = typeof ctx.friendId === 'string' ? ctx.friendId : ''
    const msg = { key, group: groupOf(row, ctx), tone: row.tone ?? '', record: ctx.record !== undefined ? ctx.record : row.record, tail: typeof ctx.tail === 'string' ? ctx.tail : '', look: ctx.look, title: filled.title, text: filled.text, level: row.level, priority: eff, seconds: noticeSeconds(row, filled.text), friendId, rid: ctx.rid, action: row.action ?? '', actionBusy: row.actionBusy ?? '', busy: ctx.busy === true, onClose: ctx.onClose, onAction: ctx.onAction ?? (row.action === ACK_ACTION ? () => withdraw(key, ctx) : undefined) }
    const shown = []
    const away = !foreground()
    const stays = row.seconds === 0
    if (ctx.recordOnly !== true) {
      if (away && row.background && seen(row.background, msg, ctx)) { sink(row.background, ctx).show(msg, ctx); shown.push(row.background) }
      if (!(away && row.background) || stays) {
        const primary = row.place.find(p => seen(p, msg, ctx))
        if (primary) { sink(primary, ctx).show(msg, ctx); shown.push(primary) }
        if (row.entry && !seen(row.place[0], msg, ctx) && seen(row.entry, msg, ctx)) { sink(row.entry, ctx).show({ ...msg, entry: true }, ctx); shown.push(row.entry) }
      }
      for (const p of row.also) if (seen(p, msg, ctx)) { sink(p, ctx).show(msg, ctx); shown.push(p) }
    }
    let wroteD = false
    if (ctx.quiet !== true && enterD(row, thresholds, eff) && sink('D')?.write) {
      const dkey = [key, friendId, msg.text].join('\x00')
      const prev = dEntries.get(dkey)
      const entry = { dkey, key, group: msg.group, text: msg.text, level: row.level, priority: eff, friendId, at: now(), count: (prev?.count ?? 0) + 1, ended: false }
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
    for (const p of places) if (p !== 'D') sink(p, ctx)?.withdraw?.(groupOf(row, ctx), ctx)
    const group = groupOf(row, ctx)
    for (const [dkey, e] of dEntries) if (e.group === group && (!ctx.friendId || e.friendId === ctx.friendId)) { e.ended = true; sink('D')?.end?.(dkey) }
    return true
  }

  return { notify, withdraw, rows }
}

const registry = {}
let adjustNow = () => 0
export const setAdjust = f => { adjustNow = typeof f === 'function' ? f : () => 0 }
export const registerSink = (place, s) => { registry[place] = s; return () => { if (registry[place] === s) delete registry[place] } }
let foregroundNow = () => true
export const setForeground = f => { foregroundNow = typeof f === 'function' ? f : () => true }
const shared = createNotify({ sinks: registry, adjust: key => adjustNow(key), foreground: () => foregroundNow() })
export const notify = shared.notify
export const withdraw = shared.withdraw
export const pageResult = (text, kind = 'ok') => {
  if (kind === 'fail') return notify('page_failed', { text })
  console.info('[ASN] 完成', text)
  return { ok: true, shown: [], wroteD: false }
}
