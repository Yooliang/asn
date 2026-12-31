import { nudgeBody } from '../chat/text.mjs'
import { newClientId } from '../core/client-id.mjs'
import { t } from '../i18n/t.mjs'
import { isPartnerId } from '../partner-id.mjs'
import { webUnsupported } from './web-errors.mjs'
import { WEB_WINDOW_NAME } from './web-presence.mjs'

export const NODE_ID = /^[A-Za-z0-9_-]{1,32}$/
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const ISO_BEFORE = /^[0-9T:.+\-Z]{17,40}$/
export const WEB_BODY_MAX = 20_000
export const ACK_MAX = 100
export const STATUS_MAX = 50
export const READ_SYNC_MAX = 100

export const WEB_GROUP_ACTIONS = Object.freeze(['group_create', 'group_rename', 'group_leave', 'group_invite_accept', 'group_invite_revoke', 'group_ai_remove', 'group_invite_preview', 'group_confirm_list', 'group_confirm_decide', 'group_ai_add', 'group_allow_others', 'group_invite_create', 'group_note_list', 'group_card_grant', 'group_card_default_set', 'group_card_empty_list', 'group_card_find', 'group_card_submit'])

const NUDGE_NO_REPLY = '震動不等回信（expects_reply 要是 false）'
export const bodyTooLong = () => `內文太長，上限 ${WEB_BODY_MAX} 字`
export const bad = text => Object.assign(new Error(text), { code: 'web:bad_request' })
export const object = (v, what) => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`${what}格式不對`); return v }
export const nodeOf = v => { if (typeof v !== 'string' || !NODE_ID.test(v)) throw bad(`節點格式不對：${v}`); return v }
export const BAD_IDS_TEXT = '信件 id 格式不對'
export const idList = (ids, max, tooMany = BAD_IDS_TEXT) => {
  if (!Array.isArray(ids) || ids.length > max) throw bad(tooMany)
  if (!ids.every(i => typeof i === 'string' && UUID.test(i))) throw bad(BAD_IDS_TEXT)
  return ids
}
const clean = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''))

export const clientIdOf = (v, newId = newClientId) => (typeof v === 'string' && UUID.test(v) ? v : newId())

export function sendBody({ payload }, newId = newClientId) {
  const o = object(payload, '寄信內容')
  const toNode = nodeOf(o.to_node)
  const nudge = o.nudge === true
  const body = nudge ? nudgeBody(WEB_WINDOW_NAME) : typeof o.body === 'string' ? o.body.trimEnd() : ''
  if (!body) throw bad('內文是空的')
  if ([...body].length > WEB_BODY_MAX) throw bad(bodyTooLong())
  if (typeof o.expects_reply !== 'boolean') throw bad('expects_reply 一定要明說（true 或 false）')
  if (nudge && o.expects_reply) throw bad(NUDGE_NO_REPLY)
  return clean({
    to_node: toNode,
    to_agent: typeof o.to_agent === 'string' ? o.to_agent : undefined,
    body,
    reply_to: typeof o.reply_to === 'string' && UUID.test(o.reply_to) ? o.reply_to : undefined,
    expects_reply: o.expects_reply,
    as_person: o.person === true ? true : undefined,
    voice: !nudge && o.voice === true ? true : undefined,
    client_id: clientIdOf(o.client_id, newId),
  })
}

export const historyBody = ({ node, agent, partnerId, before, limit, held }) => clean({
  node: nodeOf(node),
  agent: typeof agent === 'string' && [...agent].length <= 100 ? agent : undefined,
  limit: Number.isFinite(limit) && limit > 0 ? Math.min(200, Math.max(1, Math.trunc(limit))) : undefined,
  partner_id: isPartnerId(partnerId) ? partnerId : undefined,
  before: typeof before === 'string' && ISO_BEFORE.test(before) ? before : undefined,
  held: held?.to > 0 ? { room: held.room, from: held.from, to: held.to } : undefined,
})

export function readSyncBody({ body }) {
  const marks = object(body, '已讀記錄').marks ?? []
  if (!Array.isArray(marks)) throw bad('已讀記錄的格式不對')
  if (marks.length > READ_SYNC_MAX) throw bad(`一次最多同步 ${READ_SYNC_MAX} 筆已讀`)
  return { marks: marks.filter(m => m && typeof m === 'object' && typeof m.key === 'string' && m.key.length >= 3 && m.key.length <= 140 && Number.isInteger(m.at) && m.at > 0).map(m => ({ key: m.key, at: m.at })) }
}

export const roomReadQuery = ({ room, agent, since, limit, mark, held_to }) => clean({
  room: nodeOf(room),
  since: Math.min(999_999_999, Math.max(0, Math.trunc(Number(since) || 0))),
  limit: Math.min(200, Math.max(1, Math.trunc(Number(limit) || 50))),
  as_agent: typeof agent === 'string' && agent && [...agent].length <= 60 && !agent.includes('~') ? agent : undefined,
  mark: mark === true ? 1 : undefined,
  held_to: Number.isSafeInteger(held_to) && held_to > 0 ? held_to : undefined,
})

export function roomPostBody({ body }, newId = newClientId) {
  const o = object(body, '發言的內容')
  const text = typeof o.body === 'string' ? o.body : ''
  if (!text.trim() || [...text].length > WEB_BODY_MAX) throw bad(`訊息要 1 到 ${WEB_BODY_MAX} 字`)
  return clean({
    room: nodeOf(o.room),
    body: text,
    from_agent: typeof o.from_agent === 'string' && [...o.from_agent].length <= 60 && !o.from_agent.includes('~') ? o.from_agent : undefined,
    reply_to: Number.isInteger(o.reply_to) && o.reply_to >= 1 ? o.reply_to : undefined,
    client_id: clientIdOf(o.client_id, newId),
  })
}

export const WEB_PAIR_ACTIONS = Object.freeze(['pair_open', 'room_read', 'room_post', 'room_delivered', 'room_ack'])

export function pairRequest({ action, body }) {
  if (!WEB_PAIR_ACTIONS.includes(action)) throw bad(t('web.pair_unknown_action'))
  const { nudge, ...rest } = object(body ?? {}, t('web.pair_body'))
  if (action !== 'room_post' || nudge !== true) return { action, body: rest }
  if (rest.expects_reply === true) throw bad(NUDGE_NO_REPLY)
  return { action, body: { ...rest, body: nudgeBody(WEB_WINDOW_NAME) } }
}

export function groupRequest({ action, body }) {
  if (!WEB_GROUP_ACTIONS.includes(action)) throw webUnsupported()
  return { action, body: object(body ?? {}, '群組動作的內容') }
}
