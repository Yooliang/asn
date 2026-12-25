// 手機版「群組對話」的純邏輯：名單分組的列、對話分頁用的假夥伴、訊息轉成對話記錄、用哪個身分發言、錯誤文字。
// 群組列表來自 Rust 的 relay_rooms（node 金鑰、限成員），訊息來自 android_room_read，發言走 android_room_post（要本人簽章）。
// node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri。給人看的文字純繁體中文，不顯示節點代號與群組代號。

export const ROOM_PREFIX = 'room:'
export const ROOM_GROUP_KEY = 'rooms'
export const ROOM_GROUP_LABEL = '群組對話'
export const ROOM_EMPTY_HINT = '還沒有群組。你可以自己建立一個，或貼上別人給你的邀請連結加入。'
export const ROOM_POLL_MS = 60_000
export const ROOM_FIRST_LOAD = 50        // 第一次打開一個群組，讀最近幾則
export const ROOM_KEEP = 300             // 畫面上最多留幾則
export const ROOM_BACK_MAX = 1000        // 點群組訊息編號（#1530）時最多往前補載幾則；更舊的就說載不到
export const ROOM_KEEP_MAX = ROOM_KEEP + ROOM_BACK_MAX   // 往前補載過之後，畫面上最多留幾則（重開群組才回到 ROOM_KEEP）
export const ROOM_BODY_MAX = 20_000

// 對話分頁記的「最後使用」可以是夥伴 id，也可以是 room:<群組代號>
export const roomChatId = id => `${ROOM_PREFIX}${id}`
export const isRoomChat = id => typeof id === 'string' && id.startsWith(ROOM_PREFIX) && id.length > ROOM_PREFIX.length
export const roomIdOf = chatId => (isRoomChat(chatId) ? chatId.slice(ROOM_PREFIX.length) : '')

import { mentionTargets } from '../chat/mention.mjs'
import { normalizePhotos, stripPhotoLines } from '../photo/photo.mjs'
import { modelVendorKey } from '../roster/vendor-icons.mjs'
import { offlineNames, quotaOutNames } from '../rooms/group-offline.mjs'
import { LABEL_HIDDEN_MARKS } from '../partner/partner-name.mjs'
import { KIND_BADGE, isAiMember, isGuestRoom, kindOf, memberPartners, safeLabel, speakerAvatarSeed, speakerLabels } from '../rooms/groups.mjs'
import { tableRecordRow } from '../notice/notify-sinks.mjs'
import { OFFLINE_TEXT, hasCjk, isOffline, isSignedOut, msgOf } from '../notice/plain-errors.mjs'

const oneLine = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const systemText = s => String(s ?? '').replace(LABEL_HIDDEN_MARKS, '')
const memberList = r => (Array.isArray(r?.mine) ? r.mine : [])
// 這個群組裡「我」的未讀（我的各個成員身分加總）
// 只算「我本人」的未讀（成員鍵以 ~ 開頭＝真人身分：~u:<帳號>、~owner）。我名下 AI 視窗各自的未讀要等它們的橋去讀才會清，不能算進我的徽章，否則數字會一直卡住
// 每位 AI 成員的狀態（畫面用）：{ [成員鍵]: { vendor: 引擎名（小寫，沒有＝空字串）, off: 離線 } }。
// 後台沒給 online 欄位（舊後台）就當在線；真人沒有狀態、不放進來
export function speakerStates(members) {
  const out = {}
  for (const m of Array.isArray(members) ? members : []) {
    if (!m || typeof m.key !== 'string' || !m.key) continue
    if (!isAiMember(m)) continue
    // pi 只是執行殼：後台帶了提供者（provider）就用它對到廠商，對不到才維持 pi 的圖
    const engine = String(m.engine ?? '').trim().toLowerCase()
    const piVendor = engine === 'pi' && typeof m.provider === 'string' ? modelVendorKey(`${m.provider.trim()}/x`) : null
    out[m.key] = { vendor: piVendor ?? engine, off: m.online === false }
  }
  return out
}
export function myRoomName(members) {
  const me = (Array.isArray(members) ? members : []).find(m => m?.mine === true && !isAiMember(m))
  return me ? safeLabel(speakerLabels([], members).get(me.key) ?? '') : ''
}
export const selfNameIn = (friend, me) => (friend?.room === true && friend.myName ? friend.myName : String(me?.nick ?? ''))
export const roomUnread = r => memberList(r).reduce((n, m) => n + (typeof m?.member === 'string' && m.member.startsWith('~') && Number.isInteger(m?.unread) && m.unread > 0 ? m.unread : 0), 0)

export function roomItems(rooms, { query = '', plainText = s => s } = {}) {
  const q = String(query ?? '').trim().toLowerCase()
  const rows = []
  for (const r of Array.isArray(rooms) ? rooms : []) {
    if (!r || typeof r.id !== 'string') continue
    const name = String(r.name || '未命名的群組')
    if (q && !plainText(name).toLowerCase().includes(q)) continue
    const count = Array.isArray(r.members) ? r.members.length : memberList(r).length
    rows.push({
      id: r.id, chatId: roomChatId(r.id), name, count, unread: roomUnread(r), lastSeq: Number.isInteger(r.last_seq) ? r.last_seq : 0,
      last: r.last_body ? `${r.last_from_name && r.last_from_kind !== 'system' ? `${r.last_from_name}：` : ''}${oneLine(r.last_from_kind === 'system' ? systemText(r.last_body) : r.last_body, 40)}` : '',
      lastAi: r.last_from_kind === 'ai',
      at: Date.parse(r.last_at ?? r.created_at) || 0,
      external: r.external === true, host: r.is_host === true, guest: isGuestRoom(r), mentionable: mentionTargets(r.members), spk: speakerStates(r.members), offline: offlineNames(r.members), quotaOut: quotaOutNames(r.members), partners: memberPartners(r.members), myName: myRoomName(r.members),
    })
  }
  return rows.sort((a, b) => b.at - a.at)
}

// 總未讀 ＝ 夥伴未讀 ＋ 群組未讀
export const totalUnreadWithRooms = (friendsUnread, rooms) => (Number.isInteger(friendsUnread) ? friendsUnread : 0) + roomItems(rooms).reduce((n, r) => n + r.unread, 0)

// 用哪個成員身分發言／讀取：本人在群組裡有真人身分（~u:<帳號>）就用它（簽章讀寫、不帶視窗名）；
// 舊群組才找「本機節點~這支手機的視窗名」，其次整個節點，再其次這個節點底下任一身分。
// 回 { key, agent }：agent 空字串＝以節點本身（或本人）發言
export function memberIdentity(room, selfNode, windowName) {
  const keys = memberList(room).map(m => m?.member).filter(k => typeof k === 'string')
  const human = keys.find(k => k.startsWith('~u:'))
  if (human) return { key: human, agent: '' }
  const own = k => k === selfNode || k.startsWith(`${selfNode}~`)
  const pick = keys.find(k => k === `${selfNode}~${windowName}`) ?? keys.find(k => k === selfNode) ?? keys.find(own) ?? ''
  if (!pick) return { key: '', agent: '' }
  return { key: pick, agent: pick === selfNode ? '' : pick.slice(selfNode.length + 1) }
}

export function roomPseudoFriend(row) {
  return { id: row.chatId, nick: row.name, psm: `${row.count} 位成員`, status: 'online', room: true, group: true, node: '', device: '', agent: '', hue: 205, dp: row.name.slice(0, 1), unread: 0, external: row.external === true, host: row.host === true, guest: row.guest === true, mentionable: row.mentionable ?? [], spk: row.spk ?? {}, offline: row.offline ?? [], quotaOut: row.quotaOut ?? [], partners: row.partners ?? {}, myName: row.myName ?? '', lastSeq: Number.isInteger(row.lastSeq) ? row.lastSeq : 0 }
}

const fromLabel = m => {
  const n = safeLabel(typeof m?.from_name === 'string' ? m.from_name : '')
  if (n) return n
  const f = typeof m?.from === 'string' ? m.from : ''
  const i = f.indexOf('~')
  return i > 0 ? safeLabel(f.slice(i + 1)) || '成員' : '成員'
}
// 後台的訊息 → 對話記錄。誰是「我」：後台標 relation＝mine（我本人）；舊後台沒有 relation 就看發言者鍵是不是我的成員身分。
// 我的 AI（mine_ai）和別人一樣顯示發言者行與徽章。系統訊息（某某加入了群組、待主持人確認…）是置中的小字。
// members（選填）是群組成員清單：拿來讓同名的發言者分得開（第二位起加「（2）」）
// 後台算好的引用（被回覆的那則的作者與摘要）→ 畫面用的 { seq, author, excerpt }；沒有、或原訊息讀者看不到就是 null。作者用同一套標示（同名加「（2）」）
// 後台存在訊息上的叫醒順序（#231）→ 訊息下方的標籤 [{ label, off }]（依順序，被略過的 off 排最後）。
// 只有 0～1 位被叫醒且沒人被略過時不顯示（回空陣列）；標示一律過 safeLabel，不會出現節點代號或 x: 代號
// offlineKeys：目前離線的成員鍵（group-offline.mjs 的 offlineNames）；被略過、而且那時離線的那位多標 offline（#1656：後台排順位時不排離線的人，畫面灰色加「離線」）
export function wakeTags(info, offlineKeys = null) {
  if (!Array.isArray(info)) return []
  const tags = info.filter(e => e && typeof e === 'object').map(e => ({ label: (s => (/^x:/.test(s) ? '' : s) || '成員')(safeLabel(typeof e.label === 'string' ? e.label : '')), off: e.hold === true, offline: e.hold === true && typeof e.key === 'string' && !!offlineKeys && offlineKeys.has(e.key), rank: Number.isInteger(e.rank) ? e.rank : 0 }))
  const on = tags.filter(t => !t.off).sort((a, b) => a.rank - b.rank)
  const off = tags.filter(t => t.off)
  if (!off.length && on.length < 2) return []
  return [...on, ...off].map(({ label, off: o, offline }) => ({ label, off: o, ...(offline ? { offline: true } : {}) }))
}
const replyOf = (r, labels) => (r && Number.isInteger(r.seq) ? { seq: r.seq, author: safeLabel(labels.get(r.from) || r.from_display_label || r.from_label || '') || '成員', excerpt: oneLine(r.excerpt, 80) } : null)
// 後台的已讀狀況 → 畫面用的 { n, total, by, un }；沒有（舊後台、系統訊息）或格式不對回 null。名單過 safeLabel，不會出現節點代號或 x: 代號
export function readInfo(e) {
  if (!e || !Number.isInteger(e.read_count) || !Number.isInteger(e.read_total) || e.read_total < 0) return null
  const names = a => (Array.isArray(a) ? a : []).map(x => safeLabel(typeof x === 'string' ? x : '')).filter(x => x && !/^x:/.test(x))
  return { n: Math.min(e.read_count, e.read_total), total: e.read_total, by: names(e.read_by), un: names(e.unread_by) }
}
// 訊息下方小字：N＝0 不顯示；全部都讀了顯示「全部已讀」；否則「已讀 N」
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
// 還有人沒讀的自己的訊息（最近 40 則內）：有的話值得在沒有新訊息時也問一次後台
export const hasPendingReads = log => (Array.isArray(log) ? log.slice(-40) : []).some(e => e?.k === 'me' && e.rd && e.rd.n < e.rd.total)
// 叫醒順序是第一位 AI 讀者讀到時才算並存回（要打排序模型，數秒到一分鐘）：發言者的畫面可能比它先讀到，之後要補上。
// 只對最近 WAKE_WAIT_MS 內發出、還沒有順序的訊息補問；過了這段時間就當作永遠不會有（沒人被叫醒）
export const WAKE_WAIT_MS = 10 * 60 * 1000
// 把後台 wakes（最近 40 則中已存下叫醒順序的訊息）套到對話記錄上：只補還沒有順序的（先到先得）；回新陣列（沒有變動回原陣列）
export function applyWakes(log, wakes, offlineKeys = null) {
  if (!Array.isArray(log) || !Array.isArray(wakes) || !wakes.length) return log
  const by = new Map(wakes.filter(e => e && Array.isArray(e.wake_info)).map(e => [e.seq, e.wake_info]))
  if (!by.size) return log
  let changed = false
  const out = log.map(e => {
    const info = e && (e.k === 'me' || e.k === 'them') && e.wk !== true ? by.get(e.seq) : null
    if (!info) return e
    changed = true
    return { ...e, wake: wakeTags(info, offlineKeys), wk: true }
  })
  return changed ? out : log
}
// 最近 40 則內，WAKE_WAIT_MS 以內發出、還沒有叫醒順序的訊息（系統訊息與開頭紀錄除外）：有的話值得在沒有新訊息時也問一次後台
export const hasPendingWakes = (log, now = Date.now()) =>
  (Array.isArray(log) ? log.slice(-40) : []).some(e => e && (e.k === 'me' || e.k === 'them') && e.wk !== true && !e.seed && e.t > 0 && now - e.t < WAKE_WAIT_MS)
// photos：電腦版傳 true，附件放進 photos 由對話框直接顯示（點開放大、另存）；手機版還不能看附件，留一行「請用電腦版查看」
export function roomLog(messages, myKeys, members, { photos = false } = {}) {
  const mine = new Set(myKeys ?? [])
  const list = (Array.isArray(messages) ? messages : []).filter(m => m && Number.isInteger(m.seq))
  const labels = speakerLabels(list, members)
  const offKeys = new Set(offlineNames(members).map(n => n.key))   // 訊息自帶的 wake_info 也要標離線（#1656）
  const out = []
  for (const m of list) {
    const pics = photos ? normalizePhotos(m.attachments) : []
    const att = photos || !Array.isArray(m.attachments) ? [] : m.attachments.map(a => String(a?.name ?? '').trim()).filter(Boolean)
    const text = [stripPhotoLines(m.body, pics.length), ...att.map(n => `（附件：${n}，請用電腦版查看）`)].filter(Boolean).join('\n')
    const t = Date.parse(m.at) || 0, id = `room-${m.seq}`
    if (m.from_kind === 'system' || m.relation === 'system') { out.push(tableRecordRow('room_system', { text: systemText(text) }, { t, id, seq: m.seq })); continue }
    const isMe = m.relation ? m.relation === 'mine' : mine.has(m.from)
    const kind = kindOf(m)
    out.push({ k: isMe ? 'me' : 'them', who: isMe ? '' : (labels.get(m.from) || fromLabel(m)), kind, badge: isMe ? '' : KIND_BADGE[kind] ?? '', av: isMe ? '' : speakerAvatarSeed(m.from), fk: isMe || typeof m.from !== 'string' ? '' : m.from, reply: replyOf(m.reply_to, labels), wake: wakeTags(m.wake_info, offKeys), wk: Array.isArray(m.wake_info), rd: isMe && !m.is_seed ? readInfo(m) : null, text, t, id, seq: m.seq, seed: m.is_seed === true, ...(pics.length ? { photos: pics } : {}) })
  }
  return out
}
// 合併新讀到的與已有的（依序號去重、排序、只留最近 ROOM_KEEP 則）
// 往前補載過的（已經超過 ROOM_KEEP 則）不在這裡被剪掉，免得正在看的那則被新訊息擠掉；上限 ROOM_KEEP_MAX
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
  if (/rate_limited|HTTP 429/.test(s) || msg?.status === 429) return '發言太頻繁了（每小時有上限），晚點再試。'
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
export const ROOM_GONE_TEXT = '你已經不在這個群組了。'
export function reconcileRoomChat(lastChat, rooms, { loaded = false, err = false, signed = true } = {}) {
  if (!isRoomChat(lastChat) || !loaded || err || signed === false) return lastChat
  return (Array.isArray(rooms) ? rooms : []).some(r => r?.id === roomIdOf(lastChat)) ? lastChat : ''
}
export const ROOM_NO_IDENTITY_TEXT = '你不在這個群組裡，沒辦法發言。'
export const ROOM_LOAD_FAIL_TEXT = '群組暫時讀不到。'
