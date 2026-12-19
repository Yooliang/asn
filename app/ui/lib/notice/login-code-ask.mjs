import { TEXT as SECRET_TEXT, loginLinkHost, makeErrorText } from './secret-ask.mjs'
import { clean } from '../term/term-ask.mjs'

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
  failed: '沒有送進終端',
  retry: '若終端還停在這一頁，框會再出現，可再貼一次',
  cancelled: '沒有拿到可用的授權碼，已取消，沒有送進終端',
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

export function loginResultOf(raw, id) {
  const r = Array.isArray(raw?.recent) ? raw.recent.find(x => x?.id === id) : null
  if (!r) return null
  if (r.status === 'done') return { ok: true, text: LOGIN_CODE_TEXT.sent }
  if (r.status === 'failed') return { ok: false, text: `${LOGIN_CODE_TEXT.failed}${r.detail ? `：${clean(r.detail, 200)}` : ''}。${LOGIN_CODE_TEXT.retry}` }
  if (r.status === 'cancelled') return { ok: false, text: `${r.detail ? clean(r.detail, 200) : LOGIN_CODE_TEXT.cancelled}。${LOGIN_CODE_TEXT.retry}` }
  if (r.status === 'expired') return { ok: false, text: LOGIN_CODE_TEXT.noReply }
  return null
}
