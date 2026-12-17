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
