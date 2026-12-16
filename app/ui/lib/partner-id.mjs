// 夥伴代號與對話鍵：畫面端唯一組對話鍵的地方，也是唯一把使用者打的名字換成代號的地方（守門的名字入口，登記在 test/name-key-baseline/entries.json）。
// 認人一律拿代號（p_ 加 20 個小寫十六進位字元）：好友、往來記錄、釘選、最後聊天對象、已讀位置都以「節點/代號」為鍵，改名不換鍵。
// 名字只當顯示；使用者打字（開新夥伴、改名撞名）才經這裡的 resolveTyped／nameTakenTyped 換成代號。純函式，瀏覽器與 node 都能跑。

export const PARTNER_ID_RE = /^p_[0-9a-f]{20}$/
export const isPartnerId = v => typeof v === 'string' && PARTNER_ID_RE.test(v)

const NODE_RE = /^[A-Za-z0-9_-]{1,32}$/
const MAX_KEY_LEN = 200

/** 夥伴的對話鍵「節點/代號」；節點或代號格式不對回空字串（呼叫端要處理：沒有代號就沒有對話） */
export const friendId = (node, partnerId) => (NODE_RE.test(String(node ?? '')) && isPartnerId(partnerId) ? `${node}/${partnerId}` : '')

/** 本機程式掃描出來的條目（沒有夥伴代號、只顯示不收信）的鍵「節點/proc:程序編號」；程序編號不對回空字串 */
export const procFriendId = (node, pid) => (NODE_RE.test(String(node ?? '')) && Number.isInteger(pid) && pid > 0 ? `${node}/proc:${pid}` : '')

/** 名單條目的名字裡的程序編號（「pi #30784（前景）」→ 30784）；沒有回 0 */
export const procPidOf = name => Number(/#(\d+)/.exec(String(name ?? ''))?.[1] ?? 0) || 0

const FRIEND_KEY_RE = /^[A-Za-z0-9_-]{1,32}\/(?:p_[0-9a-f]{20}|proc:\d{1,10})$/
const ROOM_KEY_RE = /^room:[A-Za-z0-9_-]{1,64}$/
const NOTICE_KEY_RE = /^notice:[A-Za-z0-9_-]{1,32}$/

/** 這個鍵是不是新格式的對話鍵（夥伴「節點/代號」、群組、通知）。舊格式「節點/名字」的存檔鍵一律不是 */
export const isChatKey = key => typeof key === 'string' && key.length > 0 && key.length <= MAX_KEY_LEN && (FRIEND_KEY_RE.test(key) || ROOM_KEY_RE.test(key) || NOTICE_KEY_RE.test(key))

/** 一筆本機存檔的好友是不是新格式（鍵與它自己的節點、代號對得上）；舊格式（鍵是節點/名字）回 false，讀檔時整筆丟掉 */
export const isCurrentSavedFriend = f => Boolean(f) && typeof f.id === 'string' && (f.isNotice === true ? NOTICE_KEY_RE.test(f.id) : isPartnerId(f.partnerId) && f.id === friendId(f.node, f.partnerId))

// ---------- 讀回本機存檔：舊格式搬成新格式（#2729） ----------

/**
 * 舊格式存檔的一筆好友（鍵是「節點/名字」）：帶有效夥伴代號就搬成新格式（鍵＝節點/代號），回搬好的那一筆；搬不動回 null。
 * 通知對話與已併進別處的舊列（mergedInto）不搬：前者本來就有自己的鍵，後者是被併走的殘影，搬了會讓它重新冒出來。
 */
export const upgradedSavedFriend = f => {
  if (!f || typeof f !== 'object' || f.isNotice === true || (typeof f.mergedInto === 'string' && f.mergedInto !== '')) return null
  const id = friendId(f.node, f.partnerId)
  return id ? { ...f, id } : null
}

// 兩份往來記錄合成一份：依訊息編號去重（沒有編號的照留）、依時間排
const mergeLogs = (a, b) => {
  const seen = new Set()
  return [...a, ...b]
    .filter(m => { const id = typeof m?.id === 'string' ? m.id : ''; if (!id) return true; if (seen.has(id)) return false; seen.add(id); return true })
    .sort((x, y) => (Number(x?.t) || 0) - (Number(y?.t) || 0))
}

/**
 * 讀回本機存檔 { friends, logs }：新格式照收；舊格式（鍵是「節點/名字」）的好友帶有效夥伴代號就搬成「節點/代號」，往來記錄一併改鍵；
 * 沒有代號的才丟（沒有代號沒辦法對話）。同一位夥伴改過名、存檔裡留下新舊兩列時，搬完是同一個鍵：留最近有往來的那一列（一樣新就留新格式的），
 * 往來記錄合併。回 { friends, logs（Map：對話鍵 → 記錄）, moved（搬成新格式的好友數）, dropped（丟掉的好友數）, droppedLogs（丟掉的往來記錄數） }。
 */
export function readSavedArchive(saved) {
  const byId = new Map(), renamed = new Map()   // renamed：舊鍵 → 新鍵
  let moved = 0, dropped = 0
  const keep = (f, fromOld) => {   // 同一個鍵有兩列：留 lastAt 大的；一樣大就留新格式那一列
    const had = byId.get(f.id), at = Number(f.lastAt) || 0
    if (!had || at > had.at || (at === had.at && had.fromOld && !fromOld)) byId.set(f.id, { f, at, fromOld })
  }
  for (const f of Array.isArray(saved?.friends) ? saved.friends : []) {
    if (isCurrentSavedFriend(f)) { keep(f, false); continue }
    const up = upgradedSavedFriend(f)
    if (!up) { dropped++; continue }
    moved++
    if (typeof f.id === 'string' && f.id) renamed.set(f.id, up.id)
    keep(up, true)
  }
  const logs = new Map()
  let droppedLogs = 0
  for (const [key, l] of Object.entries(saved?.logs && typeof saved.logs === 'object' ? saved.logs : {})) {
    if (!Array.isArray(l)) continue
    const k = isChatKey(key) ? key : renamed.get(key)
    if (!k) { droppedLogs++; continue }
    logs.set(k, logs.has(k) ? mergeLogs(logs.get(k), l) : l)
  }
  return { friends: [...byId.values()].map(x => x.f), logs, moved, dropped, droppedLogs }
}

// ---------- 使用者打字的入口：名字 → 代號 ----------

const sameTyped = (a, b) => typeof a === 'string' && typeof b === 'string' && a.trim() !== '' && a.trim() === b.trim()

// 已封存而且視窗關了的不算（名單上看不到它）：算進去的話，新開的同名夥伴會被當成「已經出現」、提示指到舊的那位（#2852）
const archivedAway = f => f.archived === true && f.status === 'offline'

/**
 * 使用者打的名字（開新夥伴、等剛開的夥伴出現在名單）→ 同一台電腦上名字相符、有代號的好友。
 * 只看名單上有代號、不是程式條目的好友；名字相同的不只一位時回 null（分不出是哪一位，不猜）。
 * opts.live＝只算在線的（預設 false）。
 */
export function resolveTyped(friends, node, typed, { live = false } = {}) {
  const hits = (Array.isArray(friends) ? friends : []).filter(f => f && f.node === node && isPartnerId(f.partnerId) && f.pending !== true && !archivedAway(f) && (!live || f.status !== 'offline') && (sameTyped(f.agent, typed) || sameTyped(f.nick, typed)))
  return hits.length === 1 ? hits[0] : null
}

export function resolveNewTyped(friends, node, typed, beforeIds = []) {
  const before = new Set(beforeIds)
  return resolveTyped((Array.isArray(friends) ? friends : []).filter(f => f && !before.has(f.id)), node, typed, { live: true })
}

export const hasTyped = (friends, node, typed) =>
  (Array.isArray(friends) ? friends : []).some(f => f && f.node === node && isPartnerId(f.partnerId) && f.pending !== true && !archivedAway(f) && (sameTyped(f.agent, typed) || sameTyped(f.nick, typed)))

/** 名字在這台電腦上有沒有人用了（改名、開新夥伴時擋撞名）；exceptPartnerId＝改名的那一位自己不算 */
export const nameTakenTyped = (friends, node, typed, exceptPartnerId = '') =>
  (Array.isArray(friends) ? friends : []).some(f => f && f.node === node && f.partnerId !== exceptPartnerId && f.pending !== true && sameTyped(f.agent, typed))

/** 名字和這位現在的名字一樣嗎（改名前先擋「新名字和現在一樣」） */
export const sameAsCurrentName = (friend, typed) => sameTyped(friend?.agent, typed)

/** 這台電腦上已被好友用掉的名字（改名、開新夥伴時給畫面擋撞名用） */
export const takenNamesOf = (friends, node) => (Array.isArray(friends) ? friends : []).filter(f => f && f.node === node && f.agent).map(f => String(f.agent))
