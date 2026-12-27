import { AWAITING_SEND_ERROR } from './awaiting.mjs'
import { plainFailText } from '../notice/plain-errors.mjs'

export const DISPLAY_ONLY_TAG = '僅顯示，無法收信'
export const DISPLAY_ONLY_ERROR = '這位夥伴只能顯示，不能收信'
export const SEND_GONE_TEXT = '找不到這位夥伴，可能已經移除或換了電腦。'
export const SEND_AGAIN_TEXT = 'ASN 沒有收下這一則，請再傳一次。'

export const isDisplayOnly = f => Boolean(f) && (f.receivable === false || f.entryKind === 'process')

/**
 * 看別台電腦的終端時，打字與按鍵列能不能用。「僅顯示」條目照舊不行；
 * 只有「視窗開著、在等你按確認」的夥伴例外（#1638）：它不能收信，但本人要能在手機或別台電腦上看畫面、自己按鍵。
 * 只是放行「本人按的鍵」，不代按；寄信（receivable＝false）仍然擋著。
 */
export const remoteInputAllowed = f => !isDisplayOnly(f) || f?.awaiting === true

/** 輸入框要不要直接打進別台的終端：能遠端打字、這位夥伴放行（群組照舊），而且不在「已結束、可重新開始」狀態 */
export const remoteComposeOn = ({ canInput, isRoom, friend, restartable }) => Boolean(canInput) && (Boolean(isRoom) || remoteInputAllowed(friend)) && !restartable

export function displayOnlyHint(f) {
  if (f?.awaiting === true) return AWAITING_SEND_ERROR   // 視窗開著、還沒進到對話的夥伴（#1635）
  return DISPLAY_ONLY_ERROR
}

// 寄信失敗的後端字串（形如「send HTTP 409 not_receivable」）→ 給人看的白話；沒對到的原樣
export function friendlySendError(msg) {
  const e = String(msg ?? '')
  if (/not_receivable/.test(e)) return DISPLAY_ONLY_ERROR
  if (/rate_limited|HTTP 429/.test(e)) return '傳得太頻繁了，請稍後再試。'
  if (/body_too_long|too_long/.test(e)) return '這則訊息太長了，請分成幾則再傳。'
  if (/unknown_to_node|HTTP 404|not_found/.test(e)) return SEND_GONE_TEXT
  return plainFailText(e, SEND_AGAIN_TEXT)
}
