import { USAGE_SINCE_TEXT as TEXT } from '../notice/plain-errors.mjs'
import { countOf, dayText, stampFull } from './usage-format.mjs'
import { formatCount } from '../i18n/format.mjs'
import { isPositive } from '../core/value.mjs'

const msOf = v => (isPositive(v) ? v : null)

/** 起算資料整理：set＝按過（起算時間與起算後的量兩個都要有，缺一個就當沒按過） */
export function sincePoint(u) {
  const sinceAt = msOf(u?.sinceAt), sinceTotal = countOf(u?.sinceTotal)
  const set = sinceAt !== null && sinceTotal !== null
  return { set, sinceAt: set ? sinceAt : null, sinceTotal: set ? sinceTotal : null, firstAt: msOf(u?.firstAt) }
}

/** 明細第一行的「自 … 起」：按過寫完整起算時間，沒按過寫有記錄的第一天，兩個都沒有（舊後台）回空字串 */
export function sinceHead(pt, now) {
  if (pt.set) return TEXT.since(stampFull(pt.sinceAt, now))
  return pt.firstAt !== null ? TEXT.since(dayText(pt.firstAt, now)) : ''
}

export const sinceBar = (pt, total) => ({ text: formatCount(pt.set ? pt.sinceTotal : total) })

export function sinceRows(t, pt, now, labels) {
  const sub = [
    ...(countOf(t.here) !== null ? [{ key: 'here', label: labels.here, value: formatCount(t.here), sub: true }] : []),
    ...(countOf(t.here) !== null && countOf(t.sub) > 0 ? [{ key: 'sub', label: labels.sub, value: formatCount(t.sub), sub: true }] : []),
    ...(countOf(t.before) !== null ? [{ key: 'before', label: labels.before, value: formatCount(t.before), sub: true }] : []),
  ]
  if (pt.set) return [{ key: 'since', label: sinceHead(pt, now), value: formatCount(pt.sinceTotal), main: true, flag: true }, { key: 'all', label: TEXT.all, value: formatCount(Math.max(t.total, pt.sinceTotal)) }, ...sub]
  if (pt.firstAt !== null) return [{ key: 'since', label: sinceHead(pt, now), value: formatCount(t.total), main: true, flag: false }, ...sub]
  return [{ key: 'total', label: labels.total, value: formatCount(t.total), main: true, flag: false }, ...sub]
}

const BTN_BASE = { label: TEXT.label, disabled: false, busy: false, confirming: false, offline: false, hint: null, ask: '', offlineText: '' }
/**
 * 「重新起算」鈕（在明細裡，電腦與手機同一套字）：閒著、確認中（琥珀色、字變「再按一次確認」，鈕下面一行 ask 說明，兩種）、
 * 起算中（字改「起算中…」、變灰，旗子不轉）、連不上（灰；鈕上面一行 offlineText 說原因）。按了變灰的鈕要說的那一句放 hint（走結果提示）
 */
export function sinceButton(pt, state, now) {
  if (state.phase === 'busy') return { ...BTN_BASE, state: 'busy', label: TEXT.busy, disabled: true, busy: true, hint: { kind: 'ok', text: TEXT.busy } }
  if (state.phase === 'confirming') {
    const again = pt.set ? TEXT.confirmAgain(stampFull(pt.sinceAt, now)) : ''   // 已經按過、再按：說目前的起算點會被取代
    return { ...BTN_BASE, state: 'confirming', label: TEXT.confirm, confirming: true, ask: again || TEXT.confirmFirst }
  }
  if (state.offline) return { ...BTN_BASE, state: 'offline', disabled: true, offline: true, offlineText: TEXT.offline, hint: { kind: 'ok', text: TEXT.offline } }
  return { ...BTN_BASE, state: 'idle' }
}

/** 一位有用量資料的夥伴的「重新起算」整份畫面資料。state：{ phase: 'idle'|'confirming'|'busy', offline, failText }（這支畫面自己的操作狀態） */
export function sinceViewOf(pt, state, now) {
  const s = { phase: state?.phase ?? 'idle', offline: state?.offline === true, failText: typeof state?.failText === 'string' ? state.failText : '' }
  return { set: pt.set, head: sinceHead(pt, now), btn: sinceButton(pt, s, now), failText: s.failText }
}
