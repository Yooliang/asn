// 電腦版夥伴頁最上面的「未讀」（#3003 第②項）：規則和手機同一份（recent.mjs 的 unreadChatRows、showUnreadGroup），
// 這裡只換成電腦名單列的形狀、放在所有分組之上；有「待處理」組時它排第一、未讀接在後面（#3293）。獨立一檔：recent.mjs 引入 mobile-rooms 會繞成循環載入
import { UNREAD_GROUP_KEY, UNREAD_GROUP_LABEL, showUnreadGroup, unreadChatRows } from './recent.mjs'
import { roomPseudoFriend } from '../mobile/mobile-rooms.mjs'
import { PENDING_GROUP_KEYS } from './activity.mjs'

export const roomListRow = (room, at) => ({ ...roomPseudoFriend(room), unread: room.unread, psm: room.last ?? '', lastAt: at, roomRow: room })

// rows＝chatListRows 的結果；lastOf(id)＝那位最後一句。群組列帶 roomRow（大頭像、人數與右鍵選單用）
export function withUnreadGroup(groups, rows, q, lastOf = () => '') {
  const at = groups.findIndex(g => PENDING_GROUP_KEYS.includes(g.key))
  const pending = at < 0 ? [] : [groups[at]]
  const rest = at < 0 ? groups : groups.filter((_, i) => i !== at)
  const unread = unreadChatRows(rows)
  if (!showUnreadGroup(unread, q)) return at < 1 ? groups : [...pending, ...rest]
  const items = unread.map(x => (x.kind === 'room'
    ? roomListRow(x.room, x.at)
    : { ...x.friend, psm: lastOf(x.id), lastAt: x.at || x.friend.lastAt }))
  return [...pending, { key: UNREAD_GROUP_KEY, kind: UNREAD_GROUP_KEY, label: UNREAD_GROUP_LABEL, items }, ...rest]
}

const lastLineRow = (item, lastOf) => {
  const lastLine = item.roomRow ? '' : lastOf(item.id)
  return lastLine ? { ...item, lastLine } : item
}

export const withLastLines = (groups, lastOf) => groups.map(g => (g.key === UNREAD_GROUP_KEY ? g : { ...g, items: g.items.map(item => lastLineRow(item, lastOf)) }))
