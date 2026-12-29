// 手機版「群組對話」的純邏輯：名單分組的列、對話分頁用的假夥伴、訊息轉成對話記錄、用哪個身分發言、錯誤文字。
// 群組列表來自 Rust 的 relay_rooms（node 金鑰、限成員），訊息來自 android_room_read，發言走 android_room_post（要本人簽章）。
// node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri。給人看的文字純繁體中文，不顯示節點代號與群組代號。

export const ROOM_PREFIX = 'room:'
export const ROOM_GROUP_KEY = 'rooms'
export const ROOM_GROUP_LABEL = '群組對話'
export const ROOM_EMPTY_HINT = '還沒有群組。你可以自己建立一個，或貼上別人給你的邀請連結加入。'
export const ROOM_POLL_MS = 60_000
export const ROOM_FIRST_LOAD = 50
export const ROOM_READ_MAX = 200
export const ROOM_KEEP = 300
export const ROOM_BACK_MAX = 1000
export const ROOM_KEEP_MAX = ROOM_KEEP + ROOM_BACK_MAX
export const ROOM_BODY_MAX = 20_000

export const roomChatId = id => `${ROOM_PREFIX}${id}`
export const isRoomChat = id => typeof id === 'string' && id.startsWith(ROOM_PREFIX) && id.length > ROOM_PREFIX.length
export const roomIdOf = chatId => (isRoomChat(chatId) ? chatId.slice(ROOM_PREFIX.length) : '')

import { mentionMarks, mentionTargets } from '../chat/mention.mjs'
import { normalizeSearchQuery } from '../chat/search.mjs'
import { normalizePhotos, stripPhotoLines } from '../photo/photo.mjs'
import { vendorOfEngine } from '../partner/partner-vendor.mjs'
import { modelVendorKey } from '../roster/vendor-icons.mjs'
import { offlineNames, quotaOutNames } from '../rooms/group-offline.mjs'
import { LABEL_HIDDEN_MARKS, visibleName } from '../partner/partner-name.mjs'
import { KIND_BADGE, givenLabel, isAiMember, isGuestRoom, kindOf, memberNames, memberPartners, roomInitial, safeLabel, shownLabel, speakerAvatarSeed, speakerLabels } from '../rooms/groups.mjs'
import { cutText } from '../core/value.mjs'
import { tableRecordRow } from '../notice/notify-sinks.mjs'
import { markdownPlainText } from '../chat/markdown.mjs'
import { memberKeyNow, roomExcerpt, withoutQuote } from '../chat/reply-quote.mjs'
import { OFFLINE_TEXT, hasCjk, isOffline, isSignedOut, msgOf } from '../notice/plain-errors.mjs'
import { SUSPENDED_TEXT, isSuspended } from '../notice/suspended.mjs'

const NO_NAME = '成員'
const LAST_BODY_CUT = 120
const oneLine = (s, n) => cutText(String(s ?? '').replace(/\s+/g, ' ').trim(), n)
const systemText = s => String(s ?? '').replace(LABEL_HIDDEN_MARKS, '')
const memberList = r => (Array.isArray(r?.mine) ? r.mine : [])
export function speakerStates(members) {
  const out = {}
  for (const m of Array.isArray(members) ? members : []) {
    if (!m || typeof m.key !== 'string' || !m.key) continue
    if (!isAiMember(m)) continue
    // pi 只是執行殼：後台帶了提供者（provider）就用它對到廠商，對不到才維持 pi 的圖
    const engine = String(m.engine ?? '').trim().toLowerCase()
    const piVendor = engine === 'pi' && typeof m.provider === 'string' ? modelVendorKey(`${m.provider.trim()}/x`) : null
    out[m.key] = { vendor: piVendor ?? vendorOfEngine(engine), off: m.online === false }
  }
  return out
}
export function myRoomName(members) {
  const me = (Array.isArray(members) ? members : []).find(m => m?.mine === true && !isAiMember(m))
  return me ? shownLabel(me.display_label, speakerLabels([], members).get(me.key) ?? '') : ''
}
export const selfNameIn = (friend, me) => (friend?.room === true && friend.myName ? friend.myName : String(me?.nick ?? ''))
export const roomUnread = r => memberList(r).reduce((n, m) => n + (typeof m?.member === 'string' && m.member.startsWith('~') && Number.isInteger(m?.unread) && m.unread > 0 ? m.unread : 0), 0)

export function roomItems(rooms, { query = '', plainText = s => s } = {}) {
  const q = normalizeSearchQuery(query)
  const rows = []
  for (const r of Array.isArray(rooms) ? rooms : []) {
    if (!r || typeof r.id !== 'string') continue
    const name = visibleName(r.name) || '未命名的群組'
    if (q && !normalizeSearchQuery(plainText(name)).includes(q)) continue
    const count = Array.isArray(r.members) ? r.members.length : memberList(r).length
    rows.push({
      id: r.id, chatId: roomChatId(r.id), name, count, unread: roomUnread(r), lastSeq: Number.isInteger(r.last_seq) ? r.last_seq : 0,
      last: r.last_body ? `${r.last_from_name && r.last_from_kind !== 'system' ? `${visibleName(r.last_from_name) || NO_NAME}：` : ''}${oneLine(r.last_from_kind === 'system' ? systemText(r.last_body) : markdownPlainText(withoutQuote(r.last_body), { ai: r.last_from_kind === 'ai', cut: r.last_body.length >= LAST_BODY_CUT }), 40)}` : '',
      lastAi: r.last_from_kind === 'ai',
      at: Date.parse(r.last_at ?? r.created_at) || 0,
      external: r.external === true, host: r.is_host === true, guest: isGuestRoom(r), mentionable: mentionTargets(r.members), marks: mentionMarks(r.members), spk: speakerStates(r.members), offline: offlineNames(r.members), quotaOut: quotaOutNames(r.members), partners: memberPartners(r.members), names: memberNames(r.members), myName: myRoomName(r.members),
    })
  }
  return rows.sort((a, b) => b.at - a.at)
}

export const totalUnreadWithRooms = (friendsUnread, rooms) => (Number.isInteger(friendsUnread) ? friendsUnread : 0) + roomItems(rooms).reduce((n, r) => n + r.unread, 0)

const isPerson = key => typeof key === 'string' && key.startsWith('~u:')
const seatKeys = room => memberList(room).map(m => m?.member).filter(k => typeof k === 'string')
function nodeSeat(room, selfNode, windowName) {
  const keys = seatKeys(room)
  const own = k => k === selfNode || k.startsWith(`${selfNode}~`)
  const pick = keys.find(k => k === `${selfNode}~${windowName}`) ?? keys.find(k => k === selfNode) ?? keys.find(own) ?? ''
  if (!pick) return { key: '', agent: '' }
  return { key: pick, agent: pick === selfNode ? '' : pick.slice(selfNode.length + 1) }
}
export function memberIdentity(room, selfNode, windowName, signed = true) {
  const seated = seatKeys(room).find(isPerson)
  const listed = (Array.isArray(room?.members) ? room.members : []).find(m => m?.mine === true && isPerson(m.key))?.key
  if (seated || listed) return { key: seated ?? (signed ? '' : listed), agent: '' }
  return nodeSeat(room, selfNode, windowName)
}
export function readerIdentity(room, selfNode, windowName, signed) {
  const me = memberIdentity(room, selfNode, windowName, signed)
  if (me.key && (signed || !isPerson(me.key))) return me
  const seat = nodeSeat(room, selfNode, windowName)
  return seat.key ? { ...seat, standIn: true } : me
}
export const speakerUnknown = (room, identity, signed) => !signed && !isPerson(identity.key) && !Array.isArray(room?.members)
export const roomsUnsigned = r => r?.signed === false
export const roomsLoginLost = r => roomsUnsigned(r) && (r?.reason === 'login_expired' || r?.reason === 'not_signed_in')
export function mergePartRooms(before, part) {
  const fresh = new Map(part.map(r => [r?.id, r]))
  const known = new Set(before.map(r => r?.id))
  const joined = (old, now) => ({ ...old, ...now, is_host: old.is_host, mine: [...memberList(old).filter(m => isPerson(m?.member)), ...memberList(now).filter(m => !isPerson(m?.member))] })
  return [...before.map(r => (fresh.has(r?.id) ? joined(r, fresh.get(r.id)) : r)), ...part.filter(r => !known.has(r?.id))]
}

export function roomPseudoFriend(row) {
  return { id: row.chatId, nick: row.name, psm: `${row.count} 位成員`, status: 'online', room: true, group: true, node: '', device: '', agent: '', hue: 205, dp: roomInitial(row.name), unread: 0, external: row.external === true, host: row.host === true, guest: row.guest === true, mentionable: row.mentionable ?? [], marks: row.marks ?? {}, spk: row.spk ?? {}, offline: row.offline ?? [], quotaOut: row.quotaOut ?? [], partners: row.partners ?? {}, names: row.names ?? {}, myName: row.myName ?? '', lastSeq: Number.isInteger(row.lastSeq) ? row.lastSeq : 0 }
}

const fromLabel = m => {
  const n = safeLabel(typeof m?.from_name === 'string' ? m.from_name : '')
  if (n) return n
  const f = typeof m?.from === 'string' ? m.from : ''
  const i = f.indexOf('~')
  return i > 0 ? safeLabel(f.slice(i + 1)) || NO_NAME : NO_NAME
}
function wakeRows(info, offlineKeys) {
  if (!Array.isArray(info)) return []
  const tags = info.filter(e => e && typeof e === 'object').map(e => ({ key: e.key, label: (s => (/^x:/.test(s) ? '' : s) || NO_NAME)(givenLabel(e.label)), off: e.hold === true, offline: e.hold === true && typeof e.key === 'string' && !!offlineKeys && offlineKeys.has(e.key), rank: Number.isInteger(e.rank) ? e.rank : 0 }))
  const on = tags.filter(t => !t.off).sort((a, b) => a.rank - b.rank)
  const off = tags.filter(t => t.off)
  if (!off.length && on.length < 2) return []
  return [...on, ...off].map(({ key, label, off: o, offline }) => ({ key, tag: { label, off: o, ...(offline ? { offline: true } : {}) } }))
}
export const wakeTags = (info, offlineKeys = null) => wakeRows(info, offlineKeys).map(r => r.tag)
const wakeOf = (info, offlineKeys, partners) => {
  const rows = wakeRows(info, offlineKeys)
  return { wake: rows.map(r => r.tag), ...(rows.length ? { wakeBy: rows.map(r => sayerOf(r.key, partners)) } : {}) }
}
const sayerOf = (key, partners) => ({ fk: typeof key === 'string' ? key : '', ...(partners?.[key] ? { pid: partners[key] } : {}) })
const replyOf = (r, labels) => (r && Number.isInteger(r.seq) ? { seq: r.seq, author: shownLabel(r.from_display_label, labels.get(r.from) || r.from_display_label || r.from_label) || NO_NAME, ...roomExcerpt(r.excerpt) } : null)
const renamed = new WeakMap()
export function currentNames(log, members) {
  const room = { names: memberNames(members), partners: memberPartners(members) }
  const nameOf = (by, old) => (by?.fk && room.names[memberKeyNow(by, room)]) || old
  let changed = false
  const out = log.map(e => {
    if (e.k !== 'me' && e.k !== 'them') return e
    const now = {}
    const who = e.k === 'them' ? nameOf(e, e.who) : e.who, author = e.reply && nameOf(e.replyBy, e.reply.author)
    const key = e.k === 'them' && e.pid ? memberKeyNow(e, room) : ''
    if (who !== e.who) now.who = who
    if (key && key !== e.fk) now.fk = key
    if (e.reply && author !== e.reply.author) now.reply = { ...e.reply, author }
    if (e.wakeBy?.some((by, i) => nameOf(by, e.wake[i].label) !== e.wake[i].label)) now.wake = e.wake.map((tag, i) => ({ ...tag, label: nameOf(e.wakeBy[i], tag.label) }))
    if (!Object.keys(now).length) return e
    changed = true
    const sig = JSON.stringify(now), kept = renamed.get(e)
    if (kept?.sig === sig) return kept.row
    const row = { ...e, ...now }
    renamed.set(e, { sig, row })
    return row
  })
  return changed ? out : log
}
export function readInfo(e) {
  if (!e || !Number.isInteger(e.read_count) || !Number.isInteger(e.read_total) || e.read_total < 0) return null
  const names = a => (Array.isArray(a) ? a : []).map(givenLabel).filter(x => x && !/^x:/.test(x))
  return { n: Math.min(e.read_count, e.read_total), total: e.read_total, by: names(e.read_by), un: names(e.unread_by) }
}
export function readLabel(rd) {
  if (!rd || !(rd.n > 0)) return ''
  return rd.total > 0 && rd.n >= rd.total ? '全部已讀' : `已讀 ${rd.n}`
}
// 滑鼠移上去（電腦版）的提示：誰讀了、誰還沒；沒有名單（舊後台）回空字串
export function readTitle(rd) {
  if (!rd || (!rd.by.length && !rd.un.length)) return ''
  return [rd.by.length ? `已讀：${rd.by.join('、')}` : '', rd.un.length ? `未讀：${rd.un.join('、')}` : ''].filter(Boolean).join('\n')
}
// 把後台 reads（讀者這邊最近發的訊息的已讀狀況）套到對話記錄上；回新陣列（沒有變動回原陣列）
export function applyReads(log, reads) {
  if (!Array.isArray(log) || !Array.isArray(reads) || !reads.length) return log
  const by = new Map(reads.map(e => [e?.seq, readInfo(e)]))
  let changed = false
  const out = log.map(e => {
    const rd = e && e.k === 'me' ? by.get(e.seq) : null
    if (!rd || JSON.stringify(rd) === JSON.stringify(e.rd)) return e
    changed = true
    return { ...e, rd }
  })
  return changed ? out : log
}
export const hasPendingReads = log => (Array.isArray(log) ? log.slice(-40) : []).some(e => e?.k === 'me' && e.rd && e.rd.n < e.rd.total)
export const WAKE_WAIT_MS = 10 * 60 * 1000
export function applyWakes(log, wakes, offlineKeys = null, partners = {}) {
  if (!Array.isArray(log) || !Array.isArray(wakes) || !wakes.length) return log
  const by = new Map(wakes.filter(e => e && Array.isArray(e.wake_info)).map(e => [e.seq, e.wake_info]))
  if (!by.size) return log
  let changed = false
  const out = log.map(e => {
    const info = e && (e.k === 'me' || e.k === 'them') && e.wk !== true ? by.get(e.seq) : null
    if (!info) return e
    changed = true
    return { ...e, ...wakeOf(info, offlineKeys, partners), wk: true }
  })
  return changed ? out : log
}
export const hasPendingWakes = (log, now = Date.now()) =>
  (Array.isArray(log) ? log.slice(-40) : []).some(e => e && (e.k === 'me' || e.k === 'them') && e.wk !== true && !e.seed && e.t > 0 && now - e.t < WAKE_WAIT_MS)
export function roomLog(messages, myKeys, members, { photos = false } = {}) {
  const mine = new Set(myKeys ?? [])
  const list = (Array.isArray(messages) ? messages : []).filter(m => m && Number.isInteger(m.seq))
  const labels = speakerLabels(list, members)
  const offKeys = new Set(offlineNames(members).map(n => n.key))
  const partners = memberPartners(members)
  const out = []
  for (const m of list) {
    const pics = photos ? normalizePhotos(m.attachments) : []
    const att = photos || !Array.isArray(m.attachments) ? [] : m.attachments.map(a => String(a?.name ?? '').trim()).filter(Boolean)
    const text = [stripPhotoLines(m.body, pics.length), ...att.map(n => `（附件：${n}，請用電腦版查看）`)].filter(Boolean).join('\n')
    const t = Date.parse(m.at) || 0, id = `room-${m.seq}`
    if (m.from_kind === 'system' || m.relation === 'system') { out.push(tableRecordRow('room_system', { text: systemText(text) }, { t, id, seq: m.seq })); continue }
    const isMe = m.relation ? m.relation === 'mine' : mine.has(m.from)
    const kind = kindOf(m)
    out.push({ k: isMe ? 'me' : 'them', who: isMe ? '' : (labels.get(m.from) || fromLabel(m)), kind, badge: isMe ? '' : KIND_BADGE[kind] ?? '', av: isMe ? '' : speakerAvatarSeed(m.from), ...sayerOf(isMe ? '' : m.from, partners), reply: replyOf(m.reply_to, labels), ...(m.reply_to ? { replyBy: sayerOf(m.reply_to.from, partners) } : {}), ...wakeOf(m.wake_info, offKeys, partners), wk: Array.isArray(m.wake_info), rd: isMe && !m.is_seed ? readInfo(m) : null, text, t, id, seq: m.seq, seed: m.is_seed === true, ...(pics.length ? { photos: pics } : {}) })
  }
  return out
}
export function mergeRoomLog(oldLog, incoming, keep = Math.max(ROOM_KEEP, Math.min(oldLog?.length ?? 0, ROOM_KEEP_MAX))) {
  const bySeq = new Map()
  for (const e of [...(oldLog ?? []), ...(incoming ?? [])]) bySeq.set(e.seq, e)
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-keep)
}
export const roomTopSeq = log => (log?.length ? log[log.length - 1].seq : 0)
// 該從哪一則之後讀：已有記錄就接著讀；第一次只讀最近 ROOM_FIRST_LOAD 則
export const readSince = (log, lastSeq) => (log?.length ? roomTopSeq(log) : Math.max(0, (Number.isInteger(lastSeq) ? lastSeq : 0) - ROOM_FIRST_LOAD))
// 要不要去讀：後台的最後序號比畫面上多
export const needsRead = (log, lastSeq) => (Number.isInteger(lastSeq) ? lastSeq : 0) > roomTopSeq(log)

// 發言前的檢查；回空字串＝可以送
export function postError(text, { signedIn, identity }) {
  const t = String(text ?? '')
  if (!t.trim()) return '請先輸入內容。'
  if (t.length > ROOM_BODY_MAX) return `訊息太長，最多 ${ROOM_BODY_MAX} 字。`
  if (!signedIn) return '要先登入，才能在群組發言。'
  if (!identity?.key) return '這支手機不在這個群組裡，沒辦法發言。'
  return ''
}

export function roomErrorText(msg) {
  const s = msgOf(msg)
  if (isSignedOut(msg)) return '要先登入，才能在群組發言。'
  if (isSuspended(msg)) return `${SUSPENDED_TEXT}。`
  if (/rate_limited|HTTP 429|太頻繁/.test(s) || msg?.status === 429) return '發言太頻繁了（每小時有上限），晚點再試。'
  if (/not_member|HTTP 403|forbidden|unknown_agent/.test(s)) return '你已經不在這個群組裡，沒辦法發言。'
  if (/HTTP 404|not_found/.test(s)) return '找不到這個群組。'
  if (isOffline(s)) return `${OFFLINE_TEXT}。`
  return '群組暫時無法使用，晚點再試。'
}
export const roomAttachErrorText = e => {
  const s = msgOf(e)
  return isSignedOut(e) || isOffline(s) || !hasCjk(s) ? roomErrorText(e) : s
}
export const ROOM_EMPTY_TEXT = '目前不在任何群組。'
export const ROOMS_NEED_LOGIN_TEXT = '需要重新登入才看得到所有群組。'
export const ROOM_GONE_TEXT = '你已經不在這個群組了。'
export function reconcileRoomChat(lastChat, rooms, { loaded = false, err = false, signed = true } = {}) {
  if (!isRoomChat(lastChat) || !loaded || err || signed === false) return lastChat
  return (Array.isArray(rooms) ? rooms : []).some(r => r?.id === roomIdOf(lastChat)) ? lastChat : ''
}
export const ROOM_NO_IDENTITY_TEXT = '你不在這個群組裡，沒辦法發言。'
export const ROOM_LOAD_FAIL_TEXT = '群組暫時讀不到。'
