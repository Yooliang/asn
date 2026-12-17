import { normalizePrefs, vibratePhone } from '../../lib/mobile/mobile.mjs'
import { notifyPlan } from '../../lib/notice/notify-plan.mjs'
import { patchWithFallback } from '../../lib/settings/settings-save.mjs'

const KEYS = Object.freeze(['vibrateMsg', 'vibrateNudge'])

export const phonePrefsSaver = ({ store, base, resave, warn = console.warn }) => mobilePrefs => {
  let rewrote = false
  const whole = () => { rewrote = true; return { ...base, mobilePrefs } }
  return patchWithFallback(store, { mobilePrefs }, whole)
    .then(ok => { if (ok && rewrote) resave(); return ok })
    .catch(e => warn('手機偏好沒存起來', e))
}

export function createPhoneVibrate({ caps, prefs, save, bridge, doc = globalThis.document, nav = globalThis.navigator }) {
  const current = () => normalizePrefs(prefs.value)
  return {
    values: () => { const { vibrateMsg, vibrateNudge } = current(); return { vibrateMsg, vibrateNudge } },
    set: (key, on) => {
      if (!KEYS.includes(key)) return false
      prefs.value = { ...prefs.value, [key]: on === true }
      save(prefs.value)
      return true
    },
    onNotice: (n, openId) => vibratePhone(bridge, notifyPlan(n, { caps, openId, foreground: doc.visibilityState === 'visible', phonePrefs: current() }).vibrate, nav),
  }
}
