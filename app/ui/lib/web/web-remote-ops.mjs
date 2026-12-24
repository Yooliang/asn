import { isValidModelId } from '../launch/model-id.mjs'
import { NAME_RE, NAME_RULE_ERR } from '../mobile/mobile-launch.mjs'
import { NODE_ID, UUID, bad } from './web-requests.mjs'

export const LAUNCH_PROFILE_MAX = 40
export const LAUNCH_CWD_MAX = 260
export const LAUNCH_FIRST_MAX = 4000
export const LAUNCHERS_IDS_MAX = 20

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const chars = s => [...s].length
const textOf = (o, k) => (typeof o[k] === 'string' ? o[k] : '')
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
  if (first !== null && chars(first) > LAUNCH_FIRST_MAX) throw bad(`第一句話最多 ${LAUNCH_FIRST_MAX} 字`)
  const out = { node, profile, name, cwd, first_message: first }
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
  throw bad('查詢的編號格式不對')
}

export function launchCancelBody({ id }) {
  if (typeof id === 'string' && UUID.test(id)) return { id }
  throw bad('這次開窗的編號格式不對')
}

export const phoneLikeError = action => e => {
  if (e?.status !== 429) return null
  throw Object.assign(new Error(`${action} HTTP 429 ${e.backendCode || 'rate_limited'}`), { status: 429, backendCode: e.backendCode })
}
