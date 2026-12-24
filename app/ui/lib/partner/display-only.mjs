// 「僅顯示」條目：本機程序掃描出來的代理（名單標 kind＝process、receivable＝false），只能看、不能收信。
// 頁首不顯示忙碌、輸入框與傳送鈕禁用、通話鈕不提供；就算舊資料或競態仍送出，後台回 409 也轉成白話。
import { t } from '../i18n/t.mjs'
import { awaitingSendError } from './awaiting.mjs'

export const DISPLAY_ONLY_TAG = '僅顯示，無法收信'
export const displayOnlyError = () => t('send_error.display_only')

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
  if (f?.awaiting === true) return awaitingSendError()   // 視窗開著、還沒進到對話的夥伴（#1635）
  return displayOnlyError()
}

// 寄信失敗的後端字串（形如「send HTTP 409 not_receivable」）→ 給人看的白話；沒對到的原樣
export function friendlySendError(msg) {
  const e = String(msg ?? '')
  if (/not_receivable/.test(e)) return displayOnlyError()
  if (/rate_limited|HTTP 429/.test(e)) return t('send_error.too_often')
  if (/body_too_long|too_long/.test(e)) return t('send_error.too_long')
  return e
}
