import { t } from '../i18n/t.mjs'
import { CATALOG } from '../i18n/catalog.mjs'
import { DEFAULT_LANG } from '../i18n/lang.mjs'
import { TEXT as SECRET_TEXT, loginLinkHost, makeErrorText } from './secret-ask.mjs'
import { clean } from '../term/term-ask.mjs'

export const LOGIN_KIND = 'login_code'
export const CODE_MAX = 512
const CODE_RE = /^[A-Za-z0-9\-_#.~+/=]+$/

export const LOGIN_CODE_TEXT = Object.freeze({
  title: name => t('login_code.title', { name }),
  get lead() { return t('login_code.lead') },
  get hostLabel() { return SECRET_TEXT.linkLabel },
  get openLink() { return SECRET_TEXT.openLink },
  get openFail() { return SECRET_TEXT.openFail },
  get codeLabel() { return t('secret_ask.code_label') },
  get placeholder() { return t('login_code.placeholder') },
  masked: n => t('login_code.masked', { count: n }),
  get send() { return t('common.send') },
  get needCode() { return t('login_code.need_code') },
  get waiting() { return t('login_code.waiting') },
  get sent() { return t('login_code.sent') },
  get failed() { return t('login_code.failed') },
  failedBecause: reason => t('login_code.failed_because', { reason }),
  withRetry: result => t('login_code.with_retry', { result }),
  get retry() { return t('login_code.retry') },
  get cancelled() { return t('login_code.cancelled') },
  get formatBad() { return t('login_code.format_bad') },
  get ended() { return t('login_code.ended') },
  get already() { return t('login_code.already') },
  get sealFail() { return t('login_code.seal_fail') },
  get noReply() { return t('login_code.no_reply') },
})

const inDefault = key => CATALOG[key][DEFAULT_LANG]

const ERR = [
  ['already_answered', () => LOGIN_CODE_TEXT.already],
  ['hash_mismatch', () => LOGIN_CODE_TEXT.ended],
  ['not_found', () => LOGIN_CODE_TEXT.ended],
  ['bad_cipher', () => LOGIN_CODE_TEXT.sealFail],
  ['forbidden', () => t('login_code.forbidden')],
  ['unauthorized', () => t('login_code.unauthorized')],
  [inDefault('login_code.format_bad'), () => LOGIN_CODE_TEXT.formatBad],
  [inDefault('login_code.ended'), () => LOGIN_CODE_TEXT.ended],
  [inDefault('login_code.seal_fail'), () => LOGIN_CODE_TEXT.sealFail],
]
export const pasteErrorText = makeErrorText(ERR)

export const isLoginRow = r => r?.ask_kind === LOGIN_KIND

export function loginOf(r) {
  if (!isLoginRow(r)) return null
  const host = loginLinkHost(r.login_url)
  return host ? { url: r.login_url, host } : null
}

export const codeOk = code => typeof code === 'string' && code.length > 0 && code.length <= CODE_MAX && CODE_RE.test(code)

export function replyArgs(cur, code) {
  if (!cur?.login || !codeOk(code)) return null
  return { id: cur.id, code }
}

export function loginResultOf(raw, id) {
  const r = Array.isArray(raw?.recent) ? raw.recent.find(x => x?.id === id) : null
  if (!r) return null
  if (r.status === 'done') return { ok: true, text: LOGIN_CODE_TEXT.sent }
  if (r.status === 'failed') return { ok: false, text: LOGIN_CODE_TEXT.withRetry(r.detail ? LOGIN_CODE_TEXT.failedBecause(clean(r.detail, 200)) : LOGIN_CODE_TEXT.failed) }
  if (r.status === 'cancelled') return { ok: false, text: LOGIN_CODE_TEXT.withRetry(r.detail ? clean(r.detail, 200) : LOGIN_CODE_TEXT.cancelled) }
  if (r.status === 'expired') return { ok: false, text: LOGIN_CODE_TEXT.noReply }
  return null
}
