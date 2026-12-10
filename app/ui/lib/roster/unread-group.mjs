// 電腦版夥伴頁最上面的「未讀」（#3003 第②項）：規則和手機同一份（recent.mjs 的 unreadChatRows、showUnreadGroup），
// 這裡只換成電腦名單列的形狀、放在所有分組之上。獨立一檔：recent.mjs 引入 mobile-rooms 會繞成循環載入
import { UNREAD_GROUP_KEY, UNREAD_GROUP_LABEL, showUnreadGroup, unreadChatRows } from './recent.mjs'
import { roomPseudoFriend } from '../mobile/mobile-rooms.mjs'

export const roomListRow = (room, at) => ({ ...roomPseudoFriend(room), unread: room.unread, psm: room.last ?? '', lastAt: at, roomRow: room })

// rows＝chatListRows 的結果；lastOf(id)＝那位最後一句。群組列帶 roomRow（大頭像、人數與右鍵選單用）
export function withUnreadGroup(groups, rows, q, lastOf = () => '') {
  const unread = unreadChatRows(rows)
  if (!showUnreadGroup(unread, q)) return groups
  const items = unread.map(x => (x.kind === 'room'
    ? roomListRow(x.room, x.at)
    : { ...x.friend, psm: lastOf(x.id), lastAt: x.at || x.friend.lastAt }))
  return [{ key: UNREAD_GROUP_KEY, kind: UNREAD_GROUP_KEY, label: UNREAD_GROUP_LABEL, items }, ...groups]
}
