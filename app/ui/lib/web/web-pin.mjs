import { t } from '../i18n/t.mjs'

export const PIN_CODE = 'web:pin'
export const PIN_DIGITS = 6
export const PIN_TEXT = Object.freeze({
  needed: '要先輸入 PIN',
  weak: '這組太好猜，換一組，不要六個一樣或照順序',
  mismatch: '兩次輸入的不一樣，再輸入一次',
  free: '用 LINE 登入的帳號不用設 PIN',
  again: '重新登入後，就能設一組新的 PIN',
  get exists() { return t('web.pin_exists') },
  stale: '登入後隔太久了，再按一次「忘記 PIN」重新登入',
})

const KINDS = Object.freeze(['create', 'enter', 'wait'])

export function pinState(v) {
  if (!KINDS.includes(v?.pin)) return null
  return { kind: v.pin, seconds: Number.isFinite(v.seconds) && v.seconds > 0 ? Math.ceil(v.seconds) : 0 }
}

export const pinField = (css = globalThis.CSS) => (css?.supports?.('-webkit-text-security', 'disc') ? { type: 'text', class: 'pin-mask' } : { type: 'password' })
export const pinDigits = text => String(text ?? '').normalize('NFKC').replace(/[^0-9]/g, '').slice(0, PIN_DIGITS)

export const waitText = seconds => `錯太多次了，${Math.max(1, Math.ceil(seconds / 60))} 分鐘後再試`

export function pinAnswer(e) {
  if (e?.backendCode === 'pin_wrong') return { text: e.data?.left > 0 ? `PIN 不對，還可以試 ${e.data.left} 次` : 'PIN 不對' }
  if (e?.backendCode === 'pin_wait') return { kind: 'wait', seconds: Number(e.data?.seconds) || 60 }
  if (e?.backendCode === 'pin_weak') return { text: PIN_TEXT.weak }
  if (e?.backendCode === 'pin_free') return { text: PIN_TEXT.free }
  if (e?.backendCode === 'pin_stale') return { kind: 'enter', text: PIN_TEXT.stale }
  if (e?.backendCode === 'no_pin') return { kind: 'create' }
  if (e?.backendCode === 'pin_exists') return { kind: 'enter', text: PIN_TEXT.exists }
  return null
}
