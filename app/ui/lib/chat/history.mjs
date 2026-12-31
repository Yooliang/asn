import { normalizePhotos, stripPhotoLines } from '../photo/photo.mjs'
import { tableRecordRow } from '../notice/notify-sinks.mjs'
import { chatNoteEntry, isChatNote } from './chat-note.mjs'
import { hasNudge, plain, stripNudge, stripReplyHead, unwrapShell } from './text.mjs'
import { cutText, textOrNull as str } from '../core/value.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// 整理後台一則（外部資料，格式不對回 null）：{ id, fanoutId, ids, dir, body, t, deliveredAt, ackedAt, photos, replyTo, fromNode, fromName }
// fanoutId＝扇出回信的群組 id（同一個 fanout_id 只算一則）；fromNode／fromName＝真實寄出的節點與設備名（自己寄的信用來標「從 Oppo 手機」）
export function cleanRow(r) {
  if (!r || typeof r !== 'object' || !UUID.test(String(r.id ?? ''))) return null
  if (r.dir !== 'me' && r.dir !== 'them') return null
  if (typeof r.body !== 'string') return null
  const t = Date.parse(r.created_at)
  if (!Number.isFinite(t)) return null
  const fanoutId = UUID.test(String(r.fanout_id ?? '')) ? r.fanout_id : null
  const ids = [r.id, ...(fanoutId ? [fanoutId] : []), ...(Array.isArray(r.ids) ? r.ids : [])].filter(i => UUID.test(String(i)))
  const name = typeof r.from_node_name === 'string' ? cutText(r.from_node_name.replace(/\s+/g, ' ').trim(), 40) : ''
  return { id: r.id, fanoutId, fromNode: str(r.from_node), fromName: name, ids: [...new Set(ids)], dir: r.dir, body: r.body, t, deliveredAt: str(r.delivered_at), ackedAt: str(r.acked_at), photos: normalizePhotos(r.attachments), replyTo: str(r.reply_to), kind: str(r.kind) }
}

// 後台一則 → 本機對話記錄的一列（或兩列：震動只留系統提示）。friendNick＝對方暱稱（震動提示用）
// from＝自己寄的信、寄出設備不是目前這台時的設備名（畫面標「從 …」）；目前這台寄的、或對方寄來的不標
export function entriesOf(row, friendNick = '', from = '') {
  if (row.dir === 'them' && isChatNote(row)) return [chatNoteEntry({ kind: row.kind, body: row.body, nick: friendNick, rid: row.fanoutId ?? row.id, t: row.t })]
  const body = row.dir === 'them' ? stripReplyHead(unwrapShell(row.body)) : row.body
  const nudge = hasNudge(body)
  const text = stripPhotoLines(nudge ? stripNudge(body) : body, row.photos.length)
  const out = []
  const rid = row.fanoutId ?? row.id
  if (text || row.photos.length) {
    const e = { k: row.dir, text, t: row.t, id: rid }   // 記錄用的 id 與收信一致（扇出回信＝群組 id）
    if (row.photos.length) e.photos = row.photos
    if (row.dir === 'me') {
      if (row.deliveredAt) e.deliveredAt = row.deliveredAt
      if (row.ackedAt) e.ackedAt = row.ackedAt
      if (from) e.from = from
    } else if (row.replyTo) {
      e.re = row.replyTo
    }
    out.push(e)
  }
  if (nudge) out.push(row.dir === 'me' ? tableRecordRow('nudge_out', {}, { nudge: true, mine: true, rid, t: row.t }) : tableRecordRow('nudge_in', { peer: plain(friendNick) }, { nudge: true, rid, t: row.t }))
  return out
}

// 這則自己寄的信要標的設備名：寄出節點不是這台（selfNode）才有；名字優先用名單的（deviceOf），沒有再用後台帶的，都沒有就籠統說「另一台設備」
export function fromDeviceOf(row, selfNode, deviceOf) {
  if (row.dir !== 'me' || !row.fromNode || !selfNode || row.fromNode === selfNode) return ''
  return (typeof deviceOf === 'function' ? String(deviceOf(row.fromNode) ?? '').trim() : '') || row.fromName || '另一台設備'
}

export function mergeHistory(log, rows, friendNick = '', { selfNode = '', deviceOf = null } = {}) {
  const have = new Set()
  for (const m of log) { if (m?.id) have.add(m.id); if (m?.rid) have.add(m.rid) }
  const fresh = [], sentAt = new Map()
  for (const raw of Array.isArray(rows) ? rows : []) {
    const row = cleanRow(raw)
    if (!row) continue
    if (row.ids.some(i => have.has(i))) {
      if (row.dir === 'me') row.ids.forEach(i => sentAt.set(i, row.t))
      continue
    }
    row.ids.forEach(i => have.add(i))
    fresh.push(...entriesOf(row, friendNick, fromDeviceOf(row, selfNode, deviceOf)))
  }
  const { log: timed, moved } = useServerTime(log, sentAt)
  if (!fresh.length && !moved) return { log, added: 0, moved }
  const merged = [...timed, ...fresh]
  merged.sort((a, b) => (a.t ?? 0) - (b.t ?? 0))
  return { log: merged, added: fresh.length, moved }
}

function useServerTime(log, sentAt) {
  let moved = false
  const out = log.map(m => {
    const t = sentAt.get(m?.id) ?? sentAt.get(m?.rid)
    if (t === undefined || t === m.t) return m
    moved = true
    return { ...m, t }
  })
  return { log: moved ? out : log, moved }
}

export function mergeMine(log, entry) {
  const mid = entry.id ?? entry.rid
  const at = mid ? log.findIndex(x => x.id === mid || x.rid === mid) : -1
  if (at < 0) return [...log, entry]
  const merged = { ...log[at] }
  if (entry.voice && !merged.voice) merged.voice = true
  if (entry.photos?.length) {
    merged.photos = merged.photos?.length
      ? merged.photos.map(p => { const mine = entry.photos.find(q => q.id === p.id); return mine?.thumb && !p.thumb ? { ...p, thumb: mine.thumb } : p })
      : entry.photos
  }
  return log.map((x, i) => i === at ? merged : x)
}

const CATCH_UP_ROWS = 200
const CATCH_UP_PAGES = 10

function rowTimes(rows) {
  const times = rows.map(r => r.t).filter(Number.isFinite)
  return times.length ? { oldest: Math.min(...times), newest: Math.max(...times) } : { oldest: null, newest: null }
}

function rowSpan(rows) {
  return rowTimes((Array.isArray(rows) ? rows : []).map(cleanRow).filter(Boolean))
}

const talks = log => (log ?? []).filter(m => m?.k === 'me' || m?.k === 'them')
export const lastTalkAt = log => talks(log).at(-1)?.t
export const firstTalkAt = log => rowTimes(talks(log)).oldest

export async function historySince(ask, seen, onFail) {
  let rows = (await ask())?.messages ?? []
  const to = rowSpan(rows).newest
  for (let i = 0; i < CATCH_UP_PAGES; i++) {
    const { oldest } = rowSpan(rows)
    if (!Number.isFinite(seen) || oldest === null || oldest <= seen) break
    let more
    try { more = (await ask(olderBeforeIso(oldest), CATCH_UP_ROWS))?.messages } catch (e) {
      onFail(e)
      return { rows, to: null, from: oldest }
    }
    const got = rowSpan(more).oldest
    if (got === null || got >= oldest) break
    rows = [...more, ...rows]
  }
  return { rows, to, from: rowSpan(rows).oldest }
}

export const OLDER_PAGE = 50
export const hiddenStep = (held, shown) => Math.min(OLDER_PAGE, Math.max(0, held - shown))

export function olderCursor(log) {
  let min = null
  for (const m of Array.isArray(log) ? log : []) {
    if ((m?.k === 'me' || m?.k === 'them' || m?.rid) && Number.isFinite(m.t) && (min === null || m.t < min)) min = m.t
  }
  return min
}

// 要給後台的 before：比最早那則晚 1 毫秒（後台時間有微秒，用剛好的毫秒會漏掉同一毫秒內更早的信；重疊的由去重處理）
export const olderBeforeIso = cursorMs => new Date(cursorMs + 1).toISOString()

// 判斷後台這次回來的一批：
//  supported＝false：回來的信一則都不早於目前最早那則（舊後台忽略 before，回的是最新那批）→ 停止，不要拿來合併
//  more＝是否可能還有更多（回來的列數不到一頁＝沒有了）
// 回來完全沒有信：supported 視為 true、more＝false（真的沒有更早的了）
export function judgeOlder(rows, cursorMs, page = OLDER_PAGE) {
  const list = Array.isArray(rows) ? rows : []
  const times = list.map(r => cleanRow(r)).filter(Boolean).map(r => r.t)
  if (!list.length) return { supported: true, more: false }
  if (!times.some(t => t < cursorMs)) return { supported: false, more: false }
  return { supported: true, more: list.length >= page }
}

export const historyUnsupported = msg => /HTTP (404|400)\b/.test(String(msg ?? ''))

export async function untilIdle(busy) {
  for (let i = 0; i < 100 && busy(); i++) await new Promise(r => setTimeout(r, 100))
}

export async function firstHistory({ busy, empty, asked, sync }) {
  await untilIdle(busy)
  if (asked()) return { more: !empty(), added: 0 }
  const added = await sync()
  return asked() ? { more: added > 0, added } : { more: true, added: 0, error: true }
}
