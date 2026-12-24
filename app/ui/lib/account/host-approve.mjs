import { t } from '../i18n/t.mjs'
import { msgOf } from '../notice/plain-errors.mjs'
export const ALPHABET_RE = /^[A-HJ-NP-Z2-9]{8}$/
export const PEEK_KINDS = new Set(['cloud', 'host', 'bind'])
const hasControl = s => /[\u0000-\u001f\u007f-\u009f]/.test(s)

const STALE_CODES = new Set(['cloud:invalid_code', 'cloud:host_code_wrong'])
export const isStaleCode = e => STALE_CODES.has(e?.code) || /已經用過|已經過期/.test(msgOf(e))
export const UNKNOWN_KIND_TEXT = '這組碼無法辨認，請重新取得'
export const BIND_TEXT = Object.freeze({
  get review() { return t('host_approve.review') },
  get confirm() { return t('host_approve.confirm') },
  get replaces() { return t('host_approve.replaces') },
  get button() { return t('mobile_known.confirm_button') },
})
export const hostConfirmText = () => t('host_approve.headless_confirm')
export const CLAIM_PLATFORM = Object.freeze({ claude: 'Claude', codex: 'Codex', grok: 'Grok', muse: 'Muse' })
export const CLAIMED_TEXT = Object.freeze({
  get note() { return t('host_approve.claim_note') },
  existing: go => t('host_approve.claim_existing', { action: go }),
  fresh: go => t('host_approve.claim_fresh', { action: go }),
  existingUnbound: go => t('host_approve.claim_existing_unpaired', { action: go }),
  freshUnbound: go => t('host_approve.claim_fresh_unpaired', { action: go }),
  get mismatch() { return t('host_approve.claim_mismatch') },
  none: go => t('host_approve.claim_none', { action: go }),
})
export function cleanClaimed(v) {
  const vendor = typeof v?.vendor === 'string' ? v.vendor.trim().toLowerCase() : ''
  const account = typeof v?.email === 'string' ? v.email.trim().toLowerCase() : typeof v?.account === 'string' ? v.account.trim().toLowerCase() : ''
  const ok = /^[a-z]{2,20}$/.test(vendor) && account.length >= 3 && account.length <= 120 && account.split('@').length === 2 && !account.startsWith('@') && !account.endsWith('@') && !/[\s\u0000-\u001f\u007f-\u009f]/.test(account)
  return ok ? { vendor, account } : null
}
export const claimedOf = body => {
  const claimed = cleanClaimed(body?.claimed)
  return claimed ? { claimed, accountState: body?.account_state === 'existing' ? 'existing' : 'new' } : {}
}
const approveWord = () => t('host_approve.approve')
export const claimedLine = (peek, go = approveWord(), binds = false) => (peek?.claimed
  ? t('common.two_sentences', { first: t('host_approve.claimed', { platform: CLAIM_PLATFORM[peek.claimed.vendor] ?? peek.claimed.vendor, account: peek.claimed.account, note: CLAIMED_TEXT.note }), second: peek.accountState === 'existing' ? (binds ? CLAIMED_TEXT.existing(go) : CLAIMED_TEXT.existingUnbound(go)) : (binds ? CLAIMED_TEXT.fresh(go) : CLAIMED_TEXT.freshUnbound(go)) })
  : '')
export const NEED_NAME_TEXT = '請輸入這台主機的名字（1 到 40 個字）'

const RAW_KIND = /^[a-z_]{1,20}$/

export function logUnknownKind(body) {
  const v = body?.kind === 'unknown' ? body.raw : body?.kind
  console.info('[ASN] 設備碼預覽認不出類型', typeof v === 'string' && RAW_KIND.test(v) ? v : 'other')
}

export function readPeekBody(body) {
  const kind = body?.kind
  if (body && PEEK_KINDS.has(kind)) {
    const name = typeof body.name === 'string' && body.name.trim() && !hasControl(body.name) ? [...body.name.trim()].slice(0, 40).join('') : null
    const minutes = Number.isFinite(body.age_s) && body.age_s >= 0 ? Math.floor(body.age_s / 60) : null
    const bind = kind === 'bind' ? { bind: true, replacesKey: body.replaces_key === true } : {}
    return { ok: true, cloud: kind === 'cloud', name, minutes, ...bind, ...(kind === 'cloud' ? claimedOf(body) : {}) }
  }
  logUnknownKind(body)
  return { ok: false, code: 'unknown_kind', text: UNKNOWN_KIND_TEXT }
}

const clock = t => `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`

export function describeRequest(peek, now = Date.now(), go = approveWord(), binds = false) {
  if (!peek?.ok) return ''
  if (peek.bind) {
    const device = peek.name ? t('host_approve.your_named', { name: peek.name }) : t('host_approve.your_device')
    const when = peek.minutes === null ? '' : peek.minutes < 1 ? t('host_approve.shown_now')
      : t('host_approve.shown_ago', { count: peek.minutes, time: clock(new Date(now - peek.minutes * 60000)) })
    return t('host_approve.code_from', { device, when })
  }
  const when = peek.minutes === null ? '' : peek.minutes < 1 ? t('host_approve.asked_now') : t('host_approve.asked_ago', { count: peek.minutes })
  const who = peek.cloud ? (peek.name ? t('host_approve.agent_named', { name: peek.name }) : t('host_approve.agent')) : t('host_approve.headless')
  const check = peek.cloud
    ? t('host_approve.check_agent', { action: go })
    : t('host_approve.check_headless', { action: go })
  const claimed = claimedLine(peek, go, binds)
  const first = t('host_approve.request', { who, when })
  return t('common.two_sentences', { first, second: claimed ? `${claimed} ${check}` : check })
}

export const confirmLine = peek => (peek?.ok && !peek.cloud ? (peek.bind ? BIND_TEXT.confirm : hostConfirmText()) : '')
export const replaceWarning = peek => (peek?.ok && peek.bind && peek.replacesKey ? BIND_TEXT.replaces : '')
export const approveLabel = peek => (peek?.ok && peek.bind ? BIND_TEXT.button : '')

export function doneText({ cloud, bind, name, id, list = t('host_approve.agent_list') }) {
  if (bind) return t('host_approve.done_bind', { name, id })
  if (cloud) return t('host_approve.done_agent', { name, id, list })
  return t('host_approve.done_headless', { name, id })
}
