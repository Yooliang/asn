// 「僅顯示」條目：本機程序掃描出來的代理（名單標 kind＝process、receivable＝false），只能看、不能收信。
// 頁首不顯示忙碌、輸入框與傳送鈕禁用、通話鈕不提供；就算舊資料或競態仍送出，後台回 409 也轉成白話。
import { engineKey, engineLabel } from '../roster/tabs.mjs'
import { AWAITING_SEND_ERROR } from './awaiting.mjs'

export const DISPLAY_ONLY_TAG = '僅顯示，無法收信'
export const DISPLAY_ONLY_ERROR = '這位夥伴只能顯示，不能收信'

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
  const k = engineKey(f)
  const name = k === 'other' ? '程式' : engineLabel(k)
  return `這是這台電腦上自己開的 ${name}：ASN 只能顯示，不能傳訊息給它`
}

// 寄信失敗的後端字串（形如「send HTTP 409 not_receivable」）→ 給人看的白話；沒對到的原樣
export function friendlySendError(msg) {
  const e = String(msg ?? '')
  if (/not_receivable/.test(e)) return DISPLAY_ONLY_ERROR
  if (/rate_limited|HTTP 429/.test(e)) return '傳得太頻繁了，請稍後再試。'
  if (/body_too_long|too_long/.test(e)) return '這則訊息太長了，請分成幾則再傳。'
  return e
}
