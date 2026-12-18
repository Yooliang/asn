export const MSG_VIBRATE_MS = 60
export const NUDGE_VIBRATE_MS = 300
export const DEFAULT_VIBRATE_PREFS = Object.freeze({ vibrateMsg: false, vibrateNudge: true })

const QUIET = Object.freeze({ sound: null, toast: false, banner: null, shake: false, vibrate: 0 })

const bannerOf = n => ({ id: n.friend.id, nick: n.friend.nick, line: String(n.line ?? ''), status: n.friend.status, hue: n.friend.hue })

function systemPart(n, notifyPrefs, status) {
  const key = n?.sound === 'nudge' ? 'nudge' : (n?.hasFile ? 'file' : 'msg')
  const sound = n?.sound && status !== 'busy' && notifyPrefs?.[key] ? (key === 'file' ? 'file' : n.sound) : null
  return { sound, toast: Boolean(n?.toast) && notifyPrefs?.toast !== false }
}

function pagePart(n, watching, foreground) {
  if (!n?.friend) return { banner: null, shake: false }
  if (n.kind === 'context') return { banner: foreground ? { ...bannerOf(n), handover: true } : null, shake: false }
  if (n.kind !== 'msg' && n.kind !== 'nudge') return { banner: null, shake: false }
  return { banner: foreground && !watching ? bannerOf(n) : null, shake: n.kind === 'nudge' && watching }
}

function vibrateMs(n, phonePrefs, watching) {
  if (n?.kind === 'nudge') return phonePrefs.vibrateNudge ? NUDGE_VIBRATE_MS : 0
  if (n?.kind === 'msg') return phonePrefs.vibrateMsg && !watching ? MSG_VIBRATE_MS : 0
  return 0
}

export function notifyPlan(n, { caps, notifyPrefs = null, phonePrefs = DEFAULT_VIBRATE_PREFS, status = 'online', openId = '', foreground = true, log = m => console.warn('[ASN]', m) } = {}) {
  if (typeof caps?.desktopToast !== 'boolean' || typeof caps?.vibrate !== 'boolean') {
    log(`來信提醒沒拿到能力表，這則不提醒（kind=${String(n?.kind)}）`)
    return { ...QUIET }
  }
  const watching = foreground && openId !== '' && openId === (n?.friend?.id ?? '')
  const hasSystemToast = caps.desktopToast
  return {
    ...(hasSystemToast ? systemPart(n, notifyPrefs, status) : { sound: null, toast: false }),
    ...(hasSystemToast ? { banner: null, shake: false } : pagePart(n, watching, foreground)),
    vibrate: caps.vibrate ? vibrateMs(n, phonePrefs, watching) : 0,
  }
}
