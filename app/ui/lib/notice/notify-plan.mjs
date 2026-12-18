export const NUDGE_VIBRATE_MS = 300
export const MSG_VIBRATE_MS = 60

const bannerOf = n => ({ id: n.friend.id, nick: n.friend.nick, line: String(n.line ?? ''), status: n.friend.status, hue: n.friend.hue })

export function notifyPlan(n, { openId = '', foreground = true, phonePrefs = null, desktopPrefs = null, status = '', desktop = true } = {}) {
  const soundKey = n?.sound === 'nudge' ? 'nudge' : (n?.hasFile ? 'file' : 'msg')
  const sound = desktop && n?.sound && status !== 'busy' && desktopPrefs?.[soundKey] ? (soundKey === 'file' ? 'file' : n.sound) : null
  const toast = desktop && Boolean(n?.toast) && desktopPrefs?.toast !== false
  const none = { banner: null, vibrate: 0, shake: false, sound, toast }
  if (n?.kind === 'context') return { ...none, banner: foreground ? { ...bannerOf(n), handover: true } : null }
  if (!n || (n.kind !== 'msg' && n.kind !== 'nudge')) return none
  const id = n.friend?.id ?? ''
  const watching = foreground && openId !== '' && openId === id
  if (n.kind === 'nudge') {
    return { banner: foreground && !watching ? bannerOf(n) : null, vibrate: phonePrefs?.vibrateNudge !== false ? NUDGE_VIBRATE_MS : 0, shake: watching, sound, toast }
  }
  return { banner: foreground && !watching ? bannerOf(n) : null, vibrate: phonePrefs?.vibrateMsg === true && !watching ? MSG_VIBRATE_MS : 0, shake: false, sound, toast }
}
