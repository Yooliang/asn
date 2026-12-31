export const INVITE_SCHEME = 'asn://invite/'
export const INVITE_PATH = '/i/'
export const INVITE_CODE_RE = /^[A-Za-z0-9_-]{16,64}$/

export function inviteCodeFromPage(path) {
  const p = String(path ?? '')
  if (p.slice(0, INVITE_PATH.length).toLowerCase() !== INVITE_PATH) return { kind: 'none', code: '' }
  const code = p.slice(INVITE_PATH.length).split(/[/?#]/)[0]
  return INVITE_CODE_RE.test(code) ? { kind: 'code', code } : { kind: 'malformed', code: '' }
}

export const appLink = code => INVITE_SCHEME + code
export const webLink = code => `https://web.myasn.app/?invite=${encodeURIComponent(code)}`

export const INVITE_HOST = 'myasn.app'
export const ANDROID_PACKAGE = 'tw.yooliang.asn'
const PLAY_URL = `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`
export const isAndroid = ua => /Android/i.test(String(ua ?? ''))
export const noAppHere = ua => /iPhone|iPad|iPod|Macintosh/i.test(String(ua ?? ''))
export const androidAppLink = code => `intent://${INVITE_HOST}${INVITE_PATH}${code}#Intent;scheme=https;package=${ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(PLAY_URL)};end`
export const openLink = (code, ua) => (isAndroid(ua) ? androidAppLink(code) : appLink(code))
