import { LIFF_TEXT } from './liff-login.mjs'
import { STATUS_TEXT } from '../core/ui-kit.mjs'

export const LIFF_PHASES = Object.freeze(['loading', 'ready', 'unusable'])

export function startLiff({ login, view }) {
  let phase = ''
  const show = (next, reason = '') => {
    if (phase === 'unusable') return phase
    phase = next
    view.show({ phase: next, text: next === 'unusable' ? (LIFF_TEXT[reason] ?? LIFF_TEXT.unusable) : next === 'loading' ? STATUS_TEXT.loading : '' })
    return phase
  }
  show('loading')
  const done = login.boot().then(out => {
    if (out.ok) show('ready')
    else if (out.reason !== 'redirecting') show('unusable', out.reason)
    return phase
  })
  return { done, unusable: reason => show('unusable', reason) }
}
