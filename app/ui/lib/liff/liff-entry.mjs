import { canRetry, LIFF_CONSENT_REASON, LIFF_TEXT } from './liff-login.mjs'
import { STATUS_TEXT } from '../core/ui-kit.mjs'

export const LIFF_PHASES = Object.freeze(['loading', 'ready', 'consent', 'unusable'])

export function startLiff({ login, view, log = console.warn }) {
  let phase = ''
  const show = (next, reason = '') => {
    if (phase === 'unusable') return phase
    phase = next
    view.show({ phase: next, text: next === 'unusable' ? (LIFF_TEXT[reason] ?? LIFF_TEXT.unusable) : next === 'loading' ? STATUS_TEXT.loading : '', ...(next === 'unusable' && canRetry(reason) ? { retry: true } : {}) })
    return phase
  }
  show('loading')
  const done = login.boot().then(out => {
    if (out.ok) show('ready')
    else if (out.reason === LIFF_CONSENT_REASON) show('consent')
    else if (out.reason !== 'redirecting') show('unusable', out.reason)
    return phase
  }).catch(e => {
    log('[ASN]', `LINE 入口開機失敗：${String(e?.message ?? e)}`)
    return show('unusable')
  })
  return { done, unusable: reason => show('unusable', reason) }
}
