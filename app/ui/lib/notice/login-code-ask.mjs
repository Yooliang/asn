import { TEXT as SECRET_TEXT, loginLinkHost, makeErrorText } from './secret-ask.mjs'
import { clean } from '../term/term-ask.mjs'
import { CATALOG } from '../i18n/catalog.mjs'
import { DEFAULT_LANG } from '../i18n/lang.mjs'
import { t } from '../i18n/t.mjs'

export const LOGIN_KIND = 'login_code'
export const CODE_MAX = 512
const CODE_RE = /^[A-Za-z0-9\-_#.~+/=]+$/

export const LOGIN_CODE_TEXT = Object.freeze({
  title: name => `${name}要你登入`,
  lead: '請在瀏覽器登入，再把畫面給的授權碼貼回這裡。',
  hostLabel: SECRET_TEXT.linkLabel,
  openLink: SECRET_TEXT.openLink,
  openFail: SECRET_TEXT.openFail,
  codeLabel: '授權碼',
  placeholder: '請貼上整串授權碼',
  masked: n => `已貼上 ${n} 個字`,
  send: '送出',
  needCode: '先貼上授權碼才能送出',
  waiting: '正在送進終端…',
  sent: '已送進終端，等夥伴確認登入',
  formatBad: '授權碼的格式不對，沒有送出',
  ended: '這筆登入請求已經結束（過期或已處理），沒有送出',
  already: '這筆登入請求已經有人回覆過了',
  sealFail: '加密沒有成功，沒有送出',
  noReply: '那台電腦沒有回應，授權碼沒有送出',
})

const ERR = [
  ['already_answered', LOGIN_CODE_TEXT.already],
  ['hash_mismatch', LOGIN_CODE_TEXT.ended],
  ['not_found', LOGIN_CODE_TEXT.ended],
  ['bad_cipher', LOGIN_CODE_TEXT.sealFail],
  ['forbidden', '只有你本人登入的設備能回覆'],
  ['unauthorized', '請先登入再回覆'],
  [LOGIN_CODE_TEXT.formatBad, LOGIN_CODE_TEXT.formatBad],
  [LOGIN_CODE_TEXT.ended, LOGIN_CODE_TEXT.ended],
  [LOGIN_CODE_TEXT.sealFail, LOGIN_CODE_TEXT.sealFail],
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

const UNSENT = ['changed', 'box_used', 'not_typed', 'not_sent', 'prompt_changed', 'other_window', 'not_running']
const UNSENT_OVER = ['no_prompt', 'prompt_over', 'partner_ended', 'partner_missing']
const PASTE_AGAIN = ['format_bad', 'cancelled', 'unsure', 'aborted']
const KNOWN = [...UNSENT, ...UNSENT_OVER, ...PASTE_AGAIN]
const said = why => t(`err.login_code.${why}`)
const fromComputer = why => CATALOG[`err.login_code.${why}`][DEFAULT_LANG]

function failText(detail, blank) {
  const text = clean(detail, 200).trim()
  const tail = `；${fromComputer('left')}`
  const left = text.endsWith(tail)
  const reason = left ? text.slice(0, -tail.length) : text
  const why = reason ? KNOWN.find(k => fromComputer(k) === reason) : blank
  if (!why) return text
  const line = left ? `${said(why)}；${said('left')}` : said(why)
  const full = left || PASTE_AGAIN.includes(why) ? line : t('login_code.unsent', { why: line })
  return UNSENT_OVER.includes(why) ? full : t('login_code.again', { why: full })
}

export function loginResultOf(raw, id) {
  const r = Array.isArray(raw?.recent) ? raw.recent.find(x => x?.id === id) : null
  if (!r) return null
  if (r.status === 'done') return { ok: true, text: LOGIN_CODE_TEXT.sent }
  if (r.status === 'failed') return { ok: false, text: failText(r.detail, 'aborted') }
  if (r.status === 'cancelled') return { ok: false, text: failText(r.detail, 'cancelled') }
  if (r.status === 'expired') return { ok: false, text: LOGIN_CODE_TEXT.noReply }
  return null
}
