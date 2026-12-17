import { CONTEXT_BANNER_MS, DEFAULT_PREFS, MSG_VIBRATE_MS, NUDGE_VIBRATE_MS } from '../mobile/mobile.mjs'

const bannerOf = n => ({ id: n.friend.id, nick: n.friend.nick, line: String(n.line ?? ''), status: n.friend.status, hue: n.friend.hue })

function systemPart(n, notify, status) {
  const key = n?.sound === 'nudge' ? 'nudge' : (n?.hasFile ? 'file' : 'msg')
  const sound = n?.sound && status !== 'busy' && notify?.[key] ? (key === 'file' ? 'file' : n.sound) : null
  return { sound, toast: Boolean(n?.toast) && notify?.toast !== false }
}

function pagePart(n, watching, foreground) {
  if (n?.kind === 'context') return { banner: foreground ? { ...bannerOf(n), handover: true, ms: CONTEXT_BANNER_MS } : null, shake: false }
  if (n?.kind !== 'msg' && n?.kind !== 'nudge') return { banner: null, shake: false }
  return { banner: foreground && !watching ? bannerOf(n) : null, shake: n.kind === 'nudge' && watching }
}

function vibrateMs(n, phone, watching) {
  if (n?.kind === 'nudge') return phone.vibrateNudge ? NUDGE_VIBRATE_MS : 0
  if (n?.kind === 'msg') return phone.vibrateMsg && !watching ? MSG_VIBRATE_MS : 0
  return 0
}

export function notifyPlan(n, { caps = {}, notify = null, phone = DEFAULT_PREFS, status = 'online', openId = '', foreground = true } = {}) {
  const watching = foreground && openId !== '' && openId === (n?.friend?.id ?? '')
  const system = caps.desktopToast === true
  return {
    ...(system ? systemPart(n, notify, status) : { sound: null, toast: false }),
    ...(system ? { banner: null, shake: false } : pagePart(n, watching, foreground)),
    vibrate: caps.vibrate === true ? vibrateMs(n, phone, watching) : 0,
  }
}
