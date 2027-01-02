import { t } from '../i18n/t.mjs'
import { isValidModelId } from '../launch/model-id.mjs'
import { isPartnerId } from '../partner-id.mjs'
import { NOTE_MAX, OPS, OP_TEXT, REASON } from '../partner/partner-ops.mjs'
import { CODE_TEXT, FIRST_MAX, NAME_RE, NAME_RULE_ERR } from '../mobile/mobile-launch.mjs'
import { NODE_ID, UUID, bad } from './web-requests.mjs'

export const LAUNCH_PROFILE_MAX = 40
export const LAUNCH_CWD_MAX = 260
export const LAUNCHERS_IDS_MAX = 20

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const chars = s => [...s].length
const textOf = (o, k) => (typeof o[k] === 'string' ? o[k] : '')
const clientId = o => (typeof o.client_id === 'string' && UUID.test(o.client_id) ? { client_id: o.client_id } : {})
const isRecord = v => typeof v === 'object' && v !== null && Array.isArray(v) === false
const absent = v => v === undefined || v === null

function modelField(o, key, badText) {
  const v = o[key]
  if (absent(v)) return null
  if (typeof v === 'string' && isValidModelId(v)) return v
  throw bad(badText)
}

function piFields(o) {
  const text = 'pi 的型號格式不對'
  const provider = modelField(o, 'pi_provider', text)
  const model = modelField(o, 'pi_model', text)
  if ((provider === null) !== (model === null)) throw bad(text)
  return provider === null ? null : { provider, model }
}

export function launchBody({ body }) {
  if (!isRecord(body)) throw bad('開視窗的內容格式不對')
  const node = textOf(body, 'node')
  if (!NODE_ID.test(node)) throw bad(`電腦代號格式不對：${node}`)
  const profile = textOf(body, 'profile')
  if (!profile || chars(profile) > LAUNCH_PROFILE_MAX || CONTROL.test(profile)) throw bad('模型選項不對')
  const name = textOf(body, 'name')
  if (!NAME_RE.test(name)) throw bad(NAME_RULE_ERR)
  const cwd = textOf(body, 'cwd')
  if (!cwd || chars(cwd) > LAUNCH_CWD_MAX || CONTROL.test(cwd)) throw bad('工作資料夾不對')
  let first = null
  if (!absent(body.first_message)) {
    if (typeof body.first_message !== 'string') throw bad('第一句話格式不對')
    first = body.first_message.trim() || null
  }
  if (first !== null && chars(first) > FIRST_MAX) throw bad(CODE_TEXT.bad_first_message)
  const out = { node, profile, name, cwd, first_message: first, ...clientId(body) }
  const pi = piFields(body)
  if (pi) Object.assign(out, { pi_provider: pi.provider, pi_model: pi.model })
  const model = modelField(body, 'model', '型號格式不對')
  if (model !== null) {
    if (pi) throw bad('指定型號和 pi 的提供者、模型不能一起送')
    out.model = model
  }
  return out
}

export function launchersBody({ ids } = {}) {
  if (absent(ids)) return {}
  if (Array.isArray(ids) && ids.length <= LAUNCHERS_IDS_MAX && ids.every(i => typeof i === 'string' && UUID.test(i))) return { ids }
  throw bad('要查的開窗紀錄格式不對')
}

export function launchCancelBody({ id }) {
  if (typeof id === 'string' && UUID.test(id)) return { id }
  throw bad('這次開窗的紀錄格式不對')
}

export const phoneLikeError = action => e => {
  if (e?.status !== 429) return null
  throw Object.assign(new Error(`${action} HTTP 429 ${e.backendCode || 'rate_limited'}`), { status: 429, backendCode: e.backendCode })
}

export const PARTNER_NAME_CHARS = 80
export const OPS_IDS_MAX = 20
const nodeField = o => { const node = textOf(o, 'node'); if (!NODE_ID.test(node)) throw bad(`電腦代號格式不對：${node}`); return node }
const okName = n => typeof n === 'string' && n !== '' && chars(n) <= PARTNER_NAME_CHARS && !CONTROL.test(n)

function partnerIdField(o) {
  const v = o.partner_id
  if (absent(v) || v === '') return null
  if (isPartnerId(v)) return v
  throw bad('夥伴代號格式不對')
}

function needPartnerId(o) {
  const pid = partnerIdField(o)
  if (pid === null) throw bad('夥伴代號格式不對')
  return pid
}

export const partnerNoteQuery = ({ partnerId } = {}) => ({ partner: needPartnerId({ partner_id: partnerId }) })

function who(pid, name) {
  if (pid === null && name === null) throw bad('視窗名字不對')
  return { ...(pid ? { partner_id: pid } : {}), ...(name ? { name } : {}) }
}

export function partnerOpBody({ body }) {
  if (!isRecord(body)) throw bad('管理視窗的內容格式不對')
  const node = nodeField(body)
  const pid = partnerIdField(body)
  const n = body.name
  if (!absent(n) && n !== '' && !okName(n)) throw bad('視窗名字不對')
  const ids = who(pid, okName(n) ? n : null)
  const op = textOf(body, 'op')
  if (!OPS.includes(op)) throw bad(OP_TEXT.unknownOp)
  if (op === 'rename') throw bad(REASON.webRename)
  const out = { node, op, ...ids, ...clientId(body) }
  if (op === 'model') {
    const m = textOf(body, 'model')
    if (!isValidModelId(m)) throw bad('模型名稱不對')
    out.model = m
  }
  if (op === 'handover' && !absent(body.note)) {
    if (typeof body.note !== 'string') throw bad('補充的話格式不對')
    const t = body.note.trim()
    if (chars(t) > NOTE_MAX) throw bad(OP_TEXT.noteTooLong)
    if (t) out.note = t
  }
  if (op === 'handover' && body.with_handoff === true) out.with_handoff = true
  return out
}

export function partnerOpsBody({ ids }) {
  if (Array.isArray(ids) && ids.length >= 1 && ids.length <= OPS_IDS_MAX && ids.every(i => typeof i === 'string' && UUID.test(i))) return { ids }
  throw bad('要查的操作紀錄格式不對')
}

export function partnerArchiveBody({ body }) {
  if (!isRecord(body)) throw bad('封存的內容格式不對')
  const node = nodeField(body)
  if (typeof body.archived !== 'boolean') throw bad('要說明是封存還是取消封存')
  return { node, archived: body.archived, ...who(partnerIdField(body), okName(body.name) ? body.name : null) }
}

export function partnerUsageSinceBody({ body }) {
  if (!isRecord(body)) throw bad('重新起算的內容格式不對')
  const node = nodeField(body)
  return { node, partner_id: needPartnerId(body) }
}

export const ACCT_EMAIL_MIN = 3
export const ACCT_EMAIL_MAX = 120
const EMAIL_BAD_CHAR = /[\s\u0000-\u001f\u007f-\u009f/\\:*?"<>|]/u
const acctNode = node => { if (typeof node !== 'string' || !NODE_ID.test(node)) throw bad(t('accounts.device_bad')); return node }

export function acctEmail(raw) {
  if (typeof raw !== 'string') return null
  const t = raw.trim().toLowerCase()
  const at = t.indexOf('@')
  if (at < 0) return null
  const user = t.slice(0, at), host = t.slice(at + 1)
  const n = chars(t)
  return n >= ACCT_EMAIL_MIN && n <= ACCT_EMAIL_MAX && user && host && !host.includes('@') && !EMAIL_BAD_CHAR.test(t) ? t : null
}

export const acctListBody = ({ node, ask }) => ({ node: acctNode(node), ...(ask === true ? { ask: true } : {}) })

const ACCT_SWITCH_VENDORS = new Set(['claude', 'grok', 'codex', 'minimax'])

export function acctSwitchBody({ node, email, vendor, clientId: again }) {
  const n = acctNode(node)
  const v = vendor ?? 'claude'
  if (!ACCT_SWITCH_VENDORS.has(v)) throw bad(t('accounts.switch_vendor_bad'))
  const e = acctEmail(email)
  if (e === null) throw bad(t('accounts.email_bad'))
  return { node: n, vendor: v, email: e, ...clientId({ client_id: again }) }
}

export function acctStatusBody({ ids }) {
  if (Array.isArray(ids) && ids.length >= 1 && ids.length <= OPS_IDS_MAX && ids.every(i => typeof i === 'string' && UUID.test(i))) return { ids }
  throw bad(t('accounts.switch_list_bad'))
}

export function acctCancelBody({ id }) {
  if (typeof id === 'string' && UUID.test(id)) return { id }
  throw bad(t('accounts.switch_bad'))
}
