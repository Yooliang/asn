import { STUCK_SCREENS } from './stuck-screens.mjs'

export const GAVE_UP_MARK = '已停止等待，視窗仍開著'
export const FIRST_NOT_SENT_MARK = '第一句話還沒送出'
export const NO_VIEW_CODES = Object.freeze(['no_window'])

export const STUCK_TEXT = Object.freeze({
  gaveUp: '已停止等待，那扇視窗還開著。',
  firstNotSent: '第一句話沒有送出，看完畫面後請自己再送。',
  viewAction: '看畫面',
  subView: '要你處理才會繼續。按「看畫面」就能在這裡回答。',
  subLook: '要你處理才會繼續。按「看畫面」可以看它停在哪。',
  subAway: '要你處理才會繼續，請到那台設備上按。',
})

export const fillName = (text, name) => text.replaceAll('{name}', () => name)
export const trimAsk = text => text.replace(/，請[^。]*。$/, '。')

const UNKNOWN = STUCK_SCREENS.find(s => s.code === 'unknown')
export const stuckEntryOf = code => STUCK_SCREENS.find(s => s.code === code) ?? UNKNOWN
export const stuckShortOf = code => stuckEntryOf(code).label
export const stuckViewable = code => Boolean(code) && !NO_VIEW_CODES.includes(stuckEntryOf(code).code)

export function stuckLineOf(code, name) {
  const e = stuckEntryOf(code)
  if (e.notice) return fillName(trimAsk(e.notice.body), name)
  return e.label.endsWith('。') ? e.label : `「${name}」${e.label}。`
}

export const stuckHintOf = (code, name) => stuckEntryOf(code).hint ?? stuckLineOf(code, name)
export const stuckAskOf = (code, name) => {
  const hint = stuckEntryOf(code).hint
  return hint ? hint.split('：')[0] + '。' : stuckLineOf(code, name)
}
export const stuckSubOf = (code, canView) => (!canView ? STUCK_TEXT.subAway : code === 'unknown' ? STUCK_TEXT.subLook : STUCK_TEXT.subView)

export function stuckFromRow(row) {
  if (row?.status !== 'unconfirmed') return null
  const code = typeof row.stuck_code === 'string' ? row.stuck_code.trim() : ''
  const detail = String(row.detail ?? '')
  const gaveUp = detail.startsWith(GAVE_UP_MARK)
  if (!code && !gaveUp) return null
  return { code, gaveUp, firstNotSent: gaveUp && detail.includes(FIRST_NOT_SENT_MARK) }
}

export function stuckTextOf(s, name) {
  if (!s) return ''
  const head = s.code ? stuckLineOf(s.code, name) : ''
  const tail = s.gaveUp ? [STUCK_TEXT.gaveUp, s.firstNotSent ? STUCK_TEXT.firstNotSent : ''].filter(Boolean).join('') : ''
  return head ? head + tail : `「${name}」${tail}`
}
