// 電腦版夥伴頁最上面的「未讀」（#3003 第②項）：規則和手機同一份（recent.mjs 的 unreadChatRows、showUnreadGroup），
// 這裡只換成電腦名單列的形狀、放在所有分組之上；有「待處理」組時它排第一、未讀接在後面（#3293）。獨立一檔：recent.mjs 引入 mobile-rooms 會繞成循環載入
import { UNREAD_GROUP_KEY, UNREAD_GROUP_LABEL, showUnreadGroup, unreadChatRows } from './recent.mjs'
import { roomPseudoFriend } from '../mobile/mobile-rooms.mjs'
import { PENDING_GROUP_KEYS } from './activity.mjs'

export const roomListRow = (room, at) => ({ ...roomPseudoFriend(room), unread: room.unread, psm: room.last ?? '', lastAi: room.lastAi === true, lastAt: at, roomRow: room })

export function withUnreadGroup(groups, rows, q, lastOf = () => '', groupDim = 'status') {
  const at = groups.findIndex(g => PENDING_GROUP_KEYS.includes(g.key))
  const pending = at < 0 ? [] : [groups[at]]
  const rest = at < 0 ? groups : groups.filter((_, i) => i !== at)
  const unread = unreadChatRows(rows)
  if (groupDim !== 'status' || !showUnreadGroup(unread, q)) return at < 1 ? groups : [...pending, ...rest]
  const items = unread.map(x => (x.kind === 'room'
    ? roomListRow(x.room, x.at)
    : { ...x.friend, psm: lastOf(x.id), lastAi: true, lastAt: x.at || x.friend.lastAt }))
  return [...pending, { key: UNREAD_GROUP_KEY, kind: UNREAD_GROUP_KEY, label: UNREAD_GROUP_LABEL, items }, ...rest]
}

export const withRowLines = (groups, lineOf) => groups.map(g => ({
  ...g,
  items: g.items.map(item => (item.roomRow || item.pending || item.isNotice ? item : { ...item, psm: '', line: lineOf(item) })),
}))

export const withPartnerLines = (groups, lineOf) => groups.map(g => (g.key === UNREAD_GROUP_KEY ? g : {
  ...g,
  items: g.items.map(item => {
    const line = item.roomRow ? null : lineOf(item)
    return line ? { ...item, line } : item
  }),
}))
