import { t } from '../i18n/t.mjs'
import { backendCode, errorSentence, hasCjk, isOffline, msgOf, uncodedText } from '../notice/plain-errors.mjs'

const say = name => errorSentence('acct', name)
const BY_STATUS = { 404: 'not_supported', 401: 'unauthorized' }

export function acctErrorText(e) {
  const raw = msgOf(e)
  const status = /HTTP (\d{3})/.exec(raw)?.[1]
  if (status) return say(backendCode(e)) || say(BY_STATUS[status] ?? 'failed')
  if (isOffline(raw)) return t('common.offline_sentence')
  return hasCjk(raw) ? uncodedText(raw, say('failed')) : say('failed')
}

export const isForbidden = e => /HTTP 403/.test(msgOf(e))
