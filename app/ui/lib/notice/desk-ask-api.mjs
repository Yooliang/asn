import { isAwayTempRow, pendingAskRow, waitsYou } from './ask-box.mjs'
import { normalizeList, resultOf } from './perm-ask.mjs'
import { sinceMs } from '../core/paced-query.mjs'

export const REMOTE_WAIT_MS = 60_000
export const REDRAW_MS = 4_000
export const SENT_MS = 6_000
const LOCAL_TTL_MS = 600_000
const KEPT_RESULTS = 5

export const isOwnPartner = (f, selfNode) => !!f && !f.room && !!f.partnerId && !!selfNode && f.node === selfNode

// 本機的框沒有後台編號：用夥伴代號＋內容雜湊組一個同格式的，兩位內容一樣也不會撞
const localId = (partnerId, hash) => {
  const h = hash.slice(0, 20) + partnerId.slice(2, 14)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** 本機讀到的框轉成清單列（形狀同後台清單），詢問框與名單大手（desk-hands.mjs）共用。expiresAt：到期的毫秒時間 */
export const localRow = (offer, f, expiresAt) => ({
  ...offer, id: localId(f.partnerId, offer.hash), node: f.node, partner_id: f.partnerId, body_hash: offer.hash, expires_at: new Date(expiresAt).toISOString(),
})

export function createDeskAskApi({ friend, selfNode, local, remote, now = Date.now }) {
  const ownIds = new Map()
  let shown = null
  let sent = null
  let results = []
  let waiting = new Map()
  let remoteShown = ''

  async function ownRows(f) {
    const offer = await local.offer(f.partnerId)
    const t = now()
    if (!offer) return shown?.row.partner_id === f.partnerId && sinceMs(shown.seenAt, t) < REDRAW_MS ? [shown.row] : []
    const row = localRow(offer, f, t + LOCAL_TTL_MS)
    if (sent?.id === row.id && t < sent.until) return []
    ownIds.set(row.id, f.partnerId)
    shown = { row, seenAt: t }
    return [row]
  }

  async function permReqList() {
    const f = friend()
    const mine = isOwnPartner(f, selfNode())
    const temp = isAwayTempRow(f, selfNode())
    const other = temp || (!!f && !f.room && !!f.partnerId && !mine)
    const theirs = x => r => r?.node === x.node && (temp ? r.launch_id === x.launchId : r.partner_id === x.partnerId)
    waiting = new Map([...waiting].filter(([, until]) => until > now()))
    let requests = [], recent = results
    if (waiting.size || (other && (temp || waitsYou(f) || remoteShown === f.id))) {
      const raw = await remote.permReqList()
      waiting = new Map([...waiting].filter(([id]) => !resultOf(raw, id)))
      recent = [...results, ...(Array.isArray(raw?.recent) ? raw.recent : [])]
      if (other) {
        const g = friend()
        const at = temp && isAwayTempRow(g, selfNode()) ? g : f
        requests = (Array.isArray(raw?.requests) ? raw.requests : []).filter(theirs(at))
        remoteShown = requests.length ? at.id : ''
      }
    }
    if (mine) requests = await ownRows(f)
    return { requests, recent }
  }

  async function permReqDecide(args) {
    const partnerId = ownIds.get(args.id)
    if (!partnerId) {
      await remote.permReqDecide(args)
      waiting = new Map(waiting).set(args.id, now() + REMOTE_WAIT_MS)
      return
    }
    let result
    try {
      const noted = await local.choose(partnerId, args.hash, args.choiceN)
      result = { id: args.id, status: 'done', ...(noted === true ? { detail: 'noted' } : {}) }   // 和別台的結果同一個欄位
      sent = { id: args.id, until: now() + SENT_MS }
    } catch (e) {
      result = { id: args.id, status: 'failed', detail: String(e?.message ?? e) }   // 沒送成要寫在框裡和對話裡
    }
    shown = null
    results = [...results.filter(r => r.id !== args.id), result].slice(-KEPT_RESULTS)
  }

  async function permReqReply(args) {
    await remote.permReqReply(args)
    waiting = new Map(waiting).set(args.id, now() + REMOTE_WAIT_MS)
  }

  return { permReqList, permReqDecide, permReqReply }
}

export function rowAskPicker({ rows, selfNode, viewingId, boxOn, remote }) {
  let list = []
  const friend = () => pendingAskRow(rows(), selfNode(), viewingId(), list, boxOn())
  async function permReqList() {
    const raw = await remote.permReqList()
    list = normalizeList(raw)
    return raw
  }
  return { friend, remote: { permReqList, permReqDecide: args => remote.permReqDecide(args), permReqReply: args => remote.permReqReply(args) } }
}
