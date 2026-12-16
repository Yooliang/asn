import { STUCK_SCREENS } from './stuck-screens.mjs'

export const GAVE_UP_MARK = '已停止等待，視窗仍開著'
export const FIRST_NOT_SENT_MARK = '第一句話還沒送出'
export const FIRST_LATER_MARK = '第一句話還沒送出，按確認、視窗開好後會自動補送'
export const NO_VIEW_CODES = Object.freeze(['no_window'])

export const STUCK_TEXT = Object.freeze({
  gaveUp: '已停止等待，那扇視窗還開著。',
  firstNotSent: '第一句話沒有送出，看完畫面後請自己再送。',
  stopped: '已停止等待。',
  firstNotSentGone: '第一句話沒有送出。',
  firstLater: '第一句話還沒送出，按確認後會自動補送。',
  viewAction: '看畫面',
  subView: '要你處理才會繼續。按「看畫面」就能在這裡回答。',
  subLook: '要你處理才會繼續。按「看畫面」可以看它停在哪。',
  subAway: '要你處理才會繼續，請到那台設備上按。',
  subBlank: '可能還在啟動，再等一下看看。',
  subReadFailed: '暫時讀不到它的畫面，再等一下；一直沒變就到名單看它還在不在。',
  subNoWindow: '這個視窗可能已經結束了。到名單看它還在不在。',
  subUsageLimit: '等額度恢復後才能繼續。',
  subHeld: '要你處理才會繼續。請用跳出的提示框，或到那台設備上處理。',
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
export function stuckSubOf(code, canView) {
  switch (stuckEntryOf(code).code) {
    case 'blank': return STUCK_TEXT.subBlank
    case 'read_failed': return STUCK_TEXT.subReadFailed
    case 'no_window': return STUCK_TEXT.subNoWindow
    case 'usage_limit': return STUCK_TEXT.subUsageLimit
    case 'held_message': return STUCK_TEXT.subHeld
    case 'unknown': return canView ? STUCK_TEXT.subLook : STUCK_TEXT.subAway
    default: return canView ? STUCK_TEXT.subView : STUCK_TEXT.subAway
  }
}

export function stuckFromRow(row) {
  if (row?.status !== 'unconfirmed') return null
  const code = typeof row.stuck_code === 'string' ? row.stuck_code.trim() : ''
  const detail = String(row.detail ?? '')
  const gaveUp = detail.startsWith(GAVE_UP_MARK)
  if (!code && !gaveUp) return null
  return { code, gaveUp, firstNotSent: gaveUp && detail.includes(FIRST_NOT_SENT_MARK), firstLater: gaveUp && detail.includes(FIRST_LATER_MARK) }
}

export function stuckTailOf({ code, stuck = code, gaveUp, firstNotSent, firstLater }) {
  if (!gaveUp) return ''
  const gone = NO_VIEW_CODES.includes(stuck)
  const stopped = gone ? STUCK_TEXT.stopped : STUCK_TEXT.gaveUp
  if (!firstNotSent) return stopped
  if (firstLater) return stopped + STUCK_TEXT.firstLater
  return stopped + (gone ? STUCK_TEXT.firstNotSentGone : STUCK_TEXT.firstNotSent)
}

export function stuckTextOf(s, name) {
  if (!s) return ''
  const head = s.code ? stuckLineOf(s.code, name) : ''
  const tail = stuckTailOf(s)
  return head ? head + tail : `「${name}」${tail}`
}
