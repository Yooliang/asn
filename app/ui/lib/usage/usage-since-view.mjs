// 用量列「重新起算」的畫面資料（#2731）：把名單來的起算資料與這支畫面的操作狀態，整理成條、明細、按鈕要畫的樣子。純函式，usageView 呼叫。
// friend.usage 的起算欄位（roster.mjs 的 usageOf 轉進來）：firstAt（有用量記錄的第一天，毫秒或 null）、sinceAt（最後一次按重新起算，毫秒或 null）、sinceTotal（起算後的量，數字或 null）。
// 三種夥伴：按過（sinceAt 與 sinceTotal 都有）→ 條上數字寫起算後的量，明細第一行「自 … 起」帶旗子、再接「全部（含起算前）」；
//           從沒按過但有第一天 → 條上數字是全部，明細第一行「自 11/20 起」不帶旗子、不放「全部」；
//           後台舊版（欄位都沒有）→ 條與明細維持原樣，不寫「自…起」。
// 擁有者 12/5 晚間：條一律單列，起算日期與鈕都不放條上，按下去的明細裡才看得到、按得到；條上沒按過與按過長得一樣（只有數字不同）。
import { USAGE_SINCE_TEXT as TEXT } from '../notice/plain-errors.mjs'
import { dayText, fmtCount, stampFull } from './usage-format.mjs'

const msOf = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
const countOf = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null)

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

/** 條上累積那格的數字：按過＝起算後的量，沒按過＝全部。只有數字，不加任何字（日期在明細裡） */
export const sinceBar = (pt, total) => ({ text: fmtCount(pt.set ? pt.sinceTotal : total) })

/** 明細（浮層、抽屜）的列。labels：{ total, here, before } 三個既有的字；here、before 是「全部」的視窗分法，不是起算後的 */
export function sinceRows(t, pt, now, labels) {
  const sub = [
    ...(countOf(t.here) !== null ? [{ key: 'here', label: labels.here, value: fmtCount(t.here), sub: true }] : []),
    ...(countOf(t.before) !== null ? [{ key: 'before', label: labels.before, value: fmtCount(t.before), sub: true }] : []),
  ]
  if (pt.set) return [{ key: 'since', label: sinceHead(pt, now), value: fmtCount(pt.sinceTotal), main: true, flag: true }, { key: 'all', label: TEXT.all, value: fmtCount(Math.max(t.total, pt.sinceTotal)) }, ...sub]
  if (pt.firstAt !== null) return [{ key: 'since', label: sinceHead(pt, now), value: fmtCount(t.total), main: true, flag: false }, ...sub]
  return [{ key: 'total', label: labels.total, value: fmtCount(t.total), main: true, flag: false }, ...sub]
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
